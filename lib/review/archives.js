import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from '../database-url.js';
import { expandMarketLineHistoryRow } from '../market-line-history-query.js';
import { soccerReviewRow, prepareSoccerRows } from './soccer.js';
import { expandNhl } from './nhl.js';

export const leagues = ['NBA','EPL','UCL','NHL','MLB','NPB','KBO','CPBL'];
const soccer = l => ['EPL','UCL'].includes(l);
export const family = league => soccer(league) ? 'soccer' : league === 'NHL' ? 'nhl' : 'lines';
export const database = () => neon(durableDatabaseUrl(),{ fetchOptions:{cache:'no-store'} });

// Read the append-only Reader stores. The index is independent of bets, user
// actions, scores, model availability and the rolling analyst report.
export async function prepare(sql) {
  await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('market_review_v1'))`,
    sql`CREATE TABLE IF NOT EXISTS market_review_refs_v1(
      id bigserial PRIMARY KEY, league text NOT NULL, board_day date NOT NULL,
      game_key text NOT NULL, observed timestamptz NOT NULL, receipt text NOT NULL,
      ordinal int NOT NULL, grade_key text, revision int, CHECK(ordinal>=1),
      UNIQUE(league,board_day,receipt,ordinal))`,
    sql`CREATE INDEX IF NOT EXISTS market_review_game_v1 ON market_review_refs_v1
      (league,board_day,game_key,observed,id)`,
    sql`CREATE TABLE IF NOT EXISTS market_review_results_v1(
      id bigserial PRIMARY KEY, league text NOT NULL, board_day date NOT NULL,
      game_key text NOT NULL, label text, checked timestamptz,
      due timestamptz NOT NULL DEFAULT '-infinity', evidence jsonb,
      revision int NOT NULL DEFAULT 0, UNIQUE(league,board_day,game_key))`,
    sql`CREATE TABLE IF NOT EXISTS market_review_grades_v1(
      grade_key text PRIMARY KEY, directions jsonb NOT NULL, reviewed int NOT NULL, missing int NOT NULL)`,
    sql`CREATE TABLE IF NOT EXISTS market_review_sync_v1(
      source text PRIMARY KEY, checked timestamptz NOT NULL, state text NOT NULL)`
  ]);
}

const indexes = {
  lines: sql => sql`WITH source AS (
    SELECT league,board_date,game_key,observed_at,
      game_key||'/'||to_char(observed_at AT TIME ZONE 'UTC','YYYYMMDDHH24MISSUS') AS receipt
    FROM tai888_market_line_history_v1 WHERE league IN ('NBA','MLB','NPB','KBO','CPBL')
  ), incoming AS (
    SELECT * FROM source s WHERE NOT EXISTS (SELECT 1 FROM market_review_refs_v1 r
      WHERE r.league=s.league AND r.board_day=s.board_date AND r.receipt=s.receipt AND r.ordinal=1)
    ORDER BY board_date DESC,observed_at DESC,league,game_key LIMIT 12000
  ), written AS (
    INSERT INTO market_review_refs_v1(league,board_day,game_key,observed,receipt,ordinal)
      SELECT league,board_date,game_key,observed_at,receipt,1 FROM incoming
      ON CONFLICT DO NOTHING RETURNING 1)
    SELECT count(*)::int AS added,count(*)>=12000 AS more FROM written`,
  soccer: sql => sql`WITH incoming AS MATERIALIZED (
    SELECT league,board_date,source_observed_at,observation_id,payload->'games' AS games
    FROM sports_soccer_reader_observations_v2 o WHERE o.league IN ('EPL','UCL')
      AND NOT EXISTS (SELECT 1 FROM market_review_refs_v1 r WHERE
        r.league=o.league AND r.board_day=o.board_date AND r.receipt=o.observation_id AND r.ordinal=1)
    ORDER BY o.persisted_at DESC,o.observation_id LIMIT 2000
  ), written AS (
    INSERT INTO market_review_refs_v1(league,board_day,game_key,observed,receipt,ordinal)
    SELECT league,board_date,CASE WHEN g IS NULL THEN 'UNASSIGNED' ELSE
      concat_ws('|',g->>'boardTime',coalesce(nullif(g->>'awayKey',''),g->>'awayCode'),coalesce(nullif(g->>'homeKey',''),g->>'homeCode')) END,
      source_observed_at,observation_id,coalesce(n,1)
    FROM incoming LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(games)='array'
        THEN games ELSE '[]'::jsonb END) WITH ORDINALITY t(g,n) ON true
    ON CONFLICT DO NOTHING RETURNING 1)
    SELECT count(*)::int AS added,(SELECT count(*)>=2000 FROM incoming) AS more FROM written`,
  nhl: sql => sql`WITH incoming AS MATERIALIZED (
    SELECT record_key,revision,observed_at,payload->'games' AS games FROM sports_nhl_snapshots_v1 s
    WHERE kind='READER' AND record_key ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND NOT EXISTS (SELECT 1 FROM market_review_refs_v1 r WHERE r.league='NHL'
        AND r.board_day::text=s.record_key AND r.receipt=s.revision AND r.ordinal=1)
    ORDER BY created_at DESC,revision LIMIT 1500
  ), written AS (
    INSERT INTO market_review_refs_v1(league,board_day,game_key,observed,receipt,ordinal)
    SELECT 'NHL',record_key::date,CASE WHEN g IS NULL THEN 'UNASSIGNED' ELSE
      concat_ws('|',g->>'boardTime',g->>'awayAbbrev',g->>'homeAbbrev') END,
      observed_at,revision,coalesce(n,1)
    FROM incoming LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(games)='array'
        THEN games ELSE '[]'::jsonb END) WITH ORDINALITY t(g,n) ON true
    ON CONFLICT DO NOTHING RETURNING 1)
    SELECT count(*)::int AS added,(SELECT count(*)>=1500 FROM incoming) AS more FROM written`,
};

export async function indexSources(sql, now) {
  const stats = {};
  await Promise.all(Object.entries(indexes).map(async ([key,scan])=>{
    try {
      const [row] = await scan(sql);
      stats[key] = {added:row.added,state:row.more?'CATCHING_UP':'CURRENT'};
    } catch (e) {
      stats[key] = {added:null,state:e.code==='42P01'?'SOURCE_MISSING':'SOURCE_UNAVAILABLE'};
    }
    await sql`INSERT INTO market_review_sync_v1(source,checked,state)
      VALUES (${key},${new Date(now).toISOString()},${stats[key].state})
      ON CONFLICT(source) DO UPDATE SET checked=excluded.checked,state=excluded.state
      WHERE market_review_sync_v1.checked<excluded.checked`;
  }));
  await sql`INSERT INTO market_review_results_v1(league,board_day,game_key)
    SELECT DISTINCT r.league,r.board_day,r.game_key FROM market_review_refs_v1 r
    WHERE r.game_key<>'UNASSIGNED' AND NOT EXISTS(SELECT 1 FROM market_review_results_v1 g WHERE
      g.league=r.league AND g.board_day=r.board_day AND g.game_key=r.game_key)
    ON CONFLICT DO NOTHING`;
  return stats;
}

// The Reader receipt, not a team name or a current price, binds each time
// point to its exact source. Payloads and device details stay on the server.
const fetchers = {
  lines: (sql,ids)=>sql`SELECT r.id::text AS rid,h.league,h.board_date::text,h.game_key,
    h.game_pk::text,h.markets,h.state_hash,h.source_hash,h.reader_version,
    to_char(h.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at
    FROM market_review_refs_v1 r JOIN tai888_market_line_history_v1 h
      ON h.league=r.league AND h.board_date=r.board_day AND h.game_key=r.game_key AND h.observed_at=r.observed
    WHERE r.id=ANY(${ids}::bigint[])`,
  soccer: (sql,ids)=>sql`SELECT r.id::text AS rid,o.league,o.board_date::text,r.game_key,r.ordinal,
    o.observation_id,o.content_hash,o.payload,r.receipt||':'||r.ordinal AS record_id,
    (SELECT to_char(min(v.received_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      FROM sports_soccer_reader_observations_v2 v WHERE v.league=o.league AND v.board_date=o.board_date
      AND v.content_hash=o.content_hash) AS content_first_fetched_at,
    to_char(o.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS received_at,
    to_char(o.persisted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS persisted_at,
    to_char(o.source_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at
    FROM market_review_refs_v1 r JOIN sports_soccer_reader_observations_v2 o
      ON r.receipt=o.observation_id AND o.league=r.league AND o.board_date=r.board_day AND o.source_observed_at=r.observed
    WHERE r.id=ANY(${ids}::bigint[])`,
  nhl: (sql,ids)=>sql`SELECT r.id::text AS rid,r.ordinal,r.game_key,s.record_key,s.revision,s.payload,
    to_char(s.observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at,
    to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
    FROM market_review_refs_v1 r JOIN sports_nhl_snapshots_v1 s
      ON s.kind='READER' AND s.record_key=r.board_day::text AND s.revision=r.receipt AND s.observed_at=r.observed
    WHERE r.league='NHL' AND r.id=ANY(${ids}::bigint[])`,
};

export async function readOriginals(sql, refs, now) {
  const out = new Map();
  await Promise.all(Object.entries(fetchers).map(async ([kind,read])=>{
    const ids=refs.filter(r=>family(r.league)===kind).map(r=>String(r.rid));
    const width = kind==='lines'?240:kind==='nhl'?18:30;
    for(let i=0;i<ids.length;i+=width) {
      const rows=await read(sql,ids.slice(i,i+width));
      const prepared=[];
      for(const raw of rows) {
        try {
          let row;
          if(kind==='lines') row=expandMarketLineHistoryRow(raw);
          else if(kind==='nhl') row=expandNhl(raw)[raw.ordinal-1];
          else {
            raw.game=raw.payload?.games?.[raw.ordinal-1];
            row=soccerReviewRow(raw);
            prepared.push(row);
          }
          if(row && row.gameKey===raw.game_key) out.set(raw.rid,row);
        } catch { /* A malformed archive entry stays unverified. */ }
      }
      if(prepared.length) await prepareSoccerRows(prepared,{now});
    }
  }));
  return out;
}
