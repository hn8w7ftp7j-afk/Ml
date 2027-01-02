import { database } from './archives.js';
import { summarizeTiming } from './timing.js';

// Fix the split before evaluating future games. History predating the split is
// exploratory. No daily overlapping totals, forward fills or retrospective prices.
const split = '2027-01-02T02:15:00.000Z';

export async function readTiming({league,days=30,sample='all',now=Date.now(),sql=database()}) {
  const through = new Date(now).toISOString();
  const from = days ? new Date(now-days*86400000).toISOString() : null;
  const rows = await sql`WITH games AS MATERIALIZED (
    SELECT league,board_day,game_key,revision,evidence->>'gameId' AS game_id,
      (evidence->>'startTime')::timestamptz AS start_time
    FROM market_review_results_v1
    WHERE league=${league} AND evidence->>'status'='FINAL' AND evidence->>'gameId' IS NOT NULL
      AND (${from}::timestamptz IS NULL OR (evidence->>'startTime')::timestamptz>=${from}::timestamptz)
      AND (evidence->>'startTime')::timestamptz<=${through}
      AND (${sample}::text='all' OR ((evidence->>'startTime')::timestamptz>=${split})=${sample==='forward'})
  ), stamps AS (
    SELECT g.league,g.game_id,r.id,r.observed,g.start_time,
      CASE WHEN r.revision=g.revision THEN r.grade_key END AS grade_key,
      extract(epoch from g.start_time-r.observed)/60 AS mins
    FROM games g JOIN market_review_refs_v1 r USING (league,board_day,game_key)
    WHERE r.observed<g.start_time
  ), bucketed AS (
    SELECT *,CASE WHEN mins>=1440 THEN 1440 WHEN mins>=720 THEN 720 WHEN mins>=360 THEN 360
      WHEN mins>=180 THEN 180 WHEN mins>=60 THEN 60 WHEN mins>=30 THEN 30
      WHEN mins>=15 THEN 15 WHEN mins>=5 THEN 5 ELSE 0 END AS bucket FROM stamps
  ), earliest AS (
    SELECT DISTINCT ON (game_id,bucket) league,game_id,bucket,observed,start_time,
      CASE WHEN count(*) OVER (PARTITION BY game_id,observed)=1 THEN grade_key END AS grade_key
    FROM bucketed ORDER BY game_id,bucket,observed,id
  )
    SELECT e.league,e.game_id,e.bucket,e.observed,e.start_time,v.directions
    FROM earliest e LEFT JOIN market_review_grades_v1 v USING (grade_key)
    ORDER BY e.observed,e.game_id LIMIT 3001`;
  if(rows.length>3000) return {ok:false,error:'場次較多，請縮短查詢天數，以免誤用不完整的統計。'};
  return {ok:true,league,days,sample,from,through,split,observedGames:new Set(rows.map(r=>r.game_id)).size,
    windows:rows.length,missingWindows:rows.filter(r=>!r.directions).length,
    ...summarizeTiming(rows.map(r=>({...r,observed:new Date(r.observed).toISOString(),start_time:new Date(r.start_time).toISOString()})))};
}
