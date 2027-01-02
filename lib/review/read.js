import { database, leagues, readOriginals } from './archives.js';
import { directions } from './worker.js';

const PAGE=12;
const score = pair => Array.isArray(pair) && pair.length===2 && pair.every(n=>Number.isSafeInteger(n)&&n>=0)?pair:null;
function summary(row) {
  const e = row.evidence || {};
  return {
    id:row.gid,league:row.league,boardDate:row.day,label:row.label||row.game_key.split('|').join(' · '),
    firstAt:row.first_at,lastAt:row.last_at,captures:row.captures,graded:row.graded,
    reviewed:row.reviewed,missing:row.missing,checked:row.checked,status:e.status||'QUEUED',
    reason:e.reason || (e.halfConflict?'SOCCER_HALF_TIME_CONFLICT':null),source:e.source||null,
    startTime:e.startTime||null,full:score(e.full),half:score(e.half)
  };
}

export async function readReviews({league=null,date=null,game=null,offset=0,sql=database(),now=Date.now()}={}) {
  const base={ok:true,serverTime:new Date(now).toISOString(),offset};
  const rows=await sql`WITH games AS (
    SELECT g.* FROM market_review_results_v1 g
    WHERE game_key<>'UNASSIGNED' AND (${league}::text IS NULL OR league=${league}::text)
      AND (${date}::date IS NULL OR board_day=${date}::date)
      AND (${game}::bigint IS NULL OR g.id=${game}::bigint)
    ORDER BY board_day DESC,id DESC LIMIT ${PAGE+1} OFFSET ${game?0:offset}
  ) SELECT g.id::text AS gid,g.league,g.board_day::text AS day,g.game_key,g.label,g.evidence,g.revision,g.checked,t.*
    FROM games g JOIN LATERAL (
      SELECT min(r.observed) AS first_at,max(r.observed) AS last_at,count(*)::int AS captures,
        count(v.grade_key)::int AS graded,sum(v.reviewed)::int AS reviewed,sum(v.missing)::int AS missing
      FROM market_review_refs_v1 r LEFT JOIN market_review_grades_v1 v
        ON v.grade_key=r.grade_key AND r.revision=g.revision
      WHERE r.league=g.league AND r.board_day=g.board_day AND r.game_key=g.game_key
    ) t ON true ORDER BY g.board_day DESC,g.id DESC`;
  if(!game) {
    const sources=await sql`SELECT source,checked,state FROM market_review_sync_v1 ORDER BY source`;
    return {...base,leagues,sources,games:rows.slice(0,PAGE).map(summary),
      nextOffset:rows.length>PAGE?offset+PAGE:null};
  }
  if(!rows.length) return null;
  const g=rows[0];
  const page=await sql`SELECT r.id::text AS rid,r.league,r.observed,v.directions
    FROM market_review_refs_v1 r LEFT JOIN market_review_grades_v1 v
      ON v.grade_key=r.grade_key AND r.revision=${g.revision}
    WHERE r.league=${g.league} AND r.board_day=${g.day} AND r.game_key=${g.game_key}
    ORDER BY r.observed DESC,r.id DESC LIMIT ${PAGE+1} OFFSET ${offset}`;
  const data=page.slice(0,PAGE);
  const originals=await readOriginals(sql,data.filter(r=>!r.directions),now);
  const observations=data.map(r=>({id:r.rid,observedAt:r.observed,
    directions:r.directions||directions(originals.get(r.rid),g.evidence)}));
  return {...base,game:summary(g),observations,nextOffset:page.length>PAGE?offset+PAGE:null};
}
