import { createHash } from 'node:crypto';
import { database, prepare, indexSources, readOriginals, family } from './archives.js';
import * as nba from './nba.js';
import * as baseball from './baseball.js';
import * as soccer from './soccer.js';
import * as nhl from './nhl.js';

const adapter = l => l === 'NBA' ? nba : family(l) === 'soccer' ? soccer : l === 'NHL' ? nhl : baseball;
const iso = ms => new Date(ms).toISOString();
const text = s => typeof s === 'string' ? s.slice(0,180) : null;
const gap = reason => [{ market:'原盤',status:'UNVERIFIED',reason,pick:null,line:null,water:null,net:null }];

// Whitelist display fields. No Reader payload, device, URL, token or ledger is returned.
export function directions(row, result) {
  if (!row) return gap('SOURCE_RECORD_UNAVAILABLE');
  try {
    const items = adapter(row.league).grade(row,result);
    if (!items.length) return gap('NOT_CAPTURED');
    return items.map(d => ({
      market:text(d.market),pick:text(d.pick),side:text(d.side),
      line:Number.isFinite(d.line)?d.line:text(d.line),water:Number.isFinite(d.water)?d.water:null,
      status:d.status,outcome:d.status==='REVIEWED'?text(d.outcome):null,
      net:d.status==='REVIEWED' && Number.isFinite(d.net)?d.net:null,
      score:text(d.score),reason:text(d.reason),note:text(d.note),
    }));
  } catch { return gap('QUOTE_VERIFICATION_FAILED'); }
}

// Evidence is immutable once complete. Incomplete periods are revisited
// without erasing the earlier verified score on a transient source failure.
function nextCheck(result,now,day) {
  const old = now - Date.parse(day+'T00:00:00+08:00') > 7*86400000;
  if (result.status === 'FINAL' && !result.partial &&
      !(['EPL','UCL'].includes(result.league) && !result.half)) return 'infinity';
  if (old) return iso(now+86400000);
  if (result.status === 'PENDING') return iso(Math.max(now+270000,Date.parse(result.startTime)||0));
  return iso(now+1800000);
}

async function settleGames(sql,ctx,deadline) {
  const {now} = ctx;
  const jobs = await sql`WITH due AS (
    SELECT g.*,row_number() OVER (PARTITION BY league ORDER BY
      (board_day BETWEEN (now() AT TIME ZONE 'Asia/Taipei')::date - 1 AND (now() AT TIME ZONE 'Asia/Taipei')::date) DESC,
      due, board_day DESC, id) AS priority FROM market_review_results_v1 g
    WHERE due<=${iso(now)} AND game_key<>'UNASSIGNED'
  ) SELECT d.id::text AS gid,d.league,d.board_day::text AS day,d.game_key,d.revision,d.evidence,x.rid
    FROM due d JOIN LATERAL (SELECT id::text AS rid FROM market_review_refs_v1 r
      WHERE r.league=d.league AND r.board_day=d.board_day AND r.game_key=d.game_key
      ORDER BY observed,id LIMIT 1) x ON true ORDER BY d.priority,d.id LIMIT 40`;
  const originals = await readOriginals(sql,jobs,now);
  const counts={checked:0,final:0,unverified:0,pending:0};
  const queue=jobs.slice();
  async function processJob() {
    while(queue.length && Date.now()<deadline) {
      const j=queue.shift(), row=originals.get(j.rid);
      let result;
      try {
        if(row) result=await adapter(j.league).resolve(row,ctx);
      } catch { /* A single upstream failure must not suppress other leagues. */ }
      if (!result || result.league!==j.league || result.boardDate!==j.day || result.gameKey!==j.game_key)
        result={league:j.league,boardDate:j.day,gameKey:j.game_key,status:'UNVERIFIED',
          reason:row?'RESULT_UNAVAILABLE':'SOURCE_RECORD_UNAVAILABLE'};
      const final = j.evidence?.status==='FINAL';
      const preserve = final && (result.status!=='FINAL' || !result.half ||
        JSON.stringify(result.full)!==JSON.stringify(j.evidence.full) || result.gameId!==j.evidence.gameId);
      const evidence = preserve ? j.evidence : result;
      const due = nextCheck(evidence,now,j.day);
      const changed = await sql`UPDATE market_review_results_v1 SET
        label=coalesce(${text(evidence.label || row?.gameLabel)},label),checked=${iso(now)},
        due=${due},evidence=${JSON.stringify(evidence)}::jsonb,revision=revision+${preserve?0:1}
        WHERE id=${j.gid} AND revision=${j.revision} AND (checked IS NULL OR checked<${iso(now)})
        RETURNING id`;
      if(changed.length) { counts.checked++; counts[result.status.toLowerCase()]++; }
    }
  }
  await Promise.all(Array.from({length:4},processJob));
  return counts;
}

// Store each distinct set of outcomes once, binding every observation time
// separately. Older workers cannot overwrite a more recent score revision.
async function gradeBatch(sql,now) {
  const jobs=await sql`SELECT r.id::text AS rid,r.league,g.evidence,g.revision
    FROM market_review_refs_v1 r JOIN market_review_results_v1 g USING(league,board_day,game_key)
    WHERE g.evidence->>'status'='FINAL' AND r.revision IS DISTINCT FROM g.revision
    ORDER BY r.board_day DESC,r.observed DESC,r.id LIMIT 180`;
  if(!jobs.length) return 0;
  const originals=await readOriginals(sql,jobs,now), records=new Map(), links=[];
  for(const j of jobs) {
    const row=originals.get(j.rid);

    const items=directions(row,j.evidence);
    const key=createHash('sha256').update(JSON.stringify([j.league,items])).digest('hex');
    const reviewed=items.filter(d=>d.status==='REVIEWED').length;
    records.set(key,{key,items,reviewed,missing:items.length-reviewed});
    links.push({id:j.rid,key,revision:j.revision});
  }
  if(!links.length) return 0;
  await sql.transaction([
    sql`INSERT INTO market_review_grades_v1(grade_key,directions,reviewed,missing)
      SELECT key,items,reviewed,missing FROM jsonb_to_recordset(${JSON.stringify([...records.values()])}::jsonb)
      AS t(key text,items jsonb,reviewed int,missing int) ON CONFLICT DO NOTHING`,
    sql`UPDATE market_review_refs_v1 r SET grade_key=t.key,revision=t.revision
      FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb) AS t(id bigint,key text,revision int)
      WHERE r.id=t.id AND (r.revision IS NULL OR r.revision<t.revision)`
  ]);
  return links.length;
}

export async function runReviews({sql=database(),now=Date.now(),providers={},budget=94000}={}) {
  const started=Date.now();
  await prepare(sql);
  const sources=await indexSources(sql,now);
  const stats=await settleGames(sql,{...providers,now,cache:new Map(),sql},started+46000);
  let graded=0;
  for(let batch=0;batch<12 && Date.now()<started+budget;batch++) {
    const count=await gradeBatch(sql,now);
    graded+=count;
    if(count<180) break;
  }
  return {sources,...stats,graded};
}
