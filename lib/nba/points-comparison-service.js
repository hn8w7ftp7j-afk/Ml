import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from '../database-url.js';
import { createNbaPointsComparison, NBA_POINTS_COMPARISON_VERSION } from './points-comparison.js';

// Read only. Restrict historical queries to games that actually have paired
// forecasts, then page all of their captures in exact server-clock order.
export async function readNbaPointsComparison(date, { db, now = Date.now() } = {}) {
  const report = createNbaPointsComparison(date, now);
  const { from, through } = report.range;
  if (!db) db = neon(durableDatabaseUrl());
  const clock = new Date(now).toISOString();
  const games = await db`SELECT DISTINCT c.game_id FROM nba_analysis_forward_v1 c
    WHERE c.board_date BETWEEN ${from} AND ${through} AND c.captured_at <= ${clock}::timestamptz
      AND EXISTS (SELECT 1 FROM jsonb_each(c.payload->'marketAnalyses') m
        WHERE m.value->'pointsAdjustment'->>'version' = ${NBA_POINTS_COMPARISON_VERSION})`;
  if (!games.length) return report.finish([]);
  const ids = games.map(row => row.game_id);
  let cursor = '-infinity', revision = '', size = 0;
  const pageSize = 64;
  while (true) {
    const rows = await db`SELECT c.revision, c.game_id, c.board_date, c.payload,
      to_char(c.captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at_exact
      FROM nba_analysis_forward_v1 c WHERE c.game_id = ANY(${ids}::text[])
      AND c.board_date BETWEEN ${from} AND ${through} AND c.captured_at <= ${clock}::timestamptz
      AND (c.captured_at, c.revision) > (${cursor}::timestamptz, ${revision})
      ORDER BY c.captured_at, c.revision LIMIT ${pageSize}`;
    size += rows.length;
    if (size > 10000) throw new Error('NBA_COMPARISON_INCOMPLETE');
    for (const row of rows) report.add(row);
    if (rows.length < pageSize) break;
    cursor = rows.at(-1).captured_at_exact;
    revision = rows.at(-1).revision;
  }
  const scores = await db`SELECT e.revision, e.contract_hash, e.observation_key, e.market_key,
    e.game_id, e.board_date, e.payload, e.evaluated_at,
    to_char(e.evaluated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS evaluated_at_exact
    FROM nba_forward_evaluations_v1 e WHERE e.game_id = ANY(${ids}::text[])
      AND e.board_date BETWEEN ${from} AND ${through} AND e.evaluated_at <= ${clock}::timestamptz`;
  return report.finish(scores);
}
