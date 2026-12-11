import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from '../database-url.js';
import { nbaBetAnalysisEvidence } from './bet-analysis-evidence.js';
import { nbaManualPerformanceBet } from './performance-ledger.js';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxRecords = 16;

function validIds(ids) {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= maxRecords && new Set(ids).size === ids.length
    && ids.every(id => typeof id === 'string' && uuid.test(id));
}

export function parseNbaReferenceIds(params) {
  const value = params.get('ids');
  if (!value || value.length > 37 * maxRecords - 1 || [...params.keys()].length !== 1) return null;
  const ids = value.split(',');
  return validIds(ids) ? ids : null;
}

function historicalReference({ record, id, revision, game_id, board_date, captured_at_exact, payload, recorded_at }) {
  if (!revision || record?.id !== id || record?.source !== 'USER_REPORTED_ALREADY_PLACED'
    || record.marketKey !== 'fullRunline' || record.side !== record.lineSide
    || record.date !== board_date || record.gameId !== game_id || record.status === 'CANCELLED'
    || ['analysisRevision', 'analysisEvidence', 'analysisLinkStatus'].some(key => Object.hasOwn(record, key))) return null;
  if (!payload) throw new Error('NBA reference capture exceeds read budget');
  const time = Date.parse(record.recordedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== record.recordedAt
    || !(new Date(recorded_at).getTime() < Date.parse(record.startTime))
    || nbaManualPerformanceBet(record)?.statRunlineRole !== 'GIVING') return null;
  const evidence = nbaBetAnalysisEvidence({ ...record, analysisRevision: revision },
    { revision, game_id, board_date, captured_at_exact, payload });
  if (!evidence) return null;
  const { S, W, R, modelVersion, engineVersion, capturedAt } = evidence;
  // The bet had no linked revision. This can never establish the displayed score.
  return { status: 'HISTORICAL_REFERENCE', S, W, R, modelVersion, engineVersion, revision, capturedAt };
}

// One read-only snapshot. Use the indexed game/time lookup and inspect at most
// two candidate timestamps to reject a tie, before checking contract or scores.
// A changed price on the latest capture must not cause a search for an older match.
export async function listNbaBetReferences(ids, { db } = {}) {
  if (!validIds(ids)) throw new Error('Invalid NBA reference ids');
  db ||= neon(durableDatabaseUrl());
  // Upper-bound transfer on the Neon read. Report an oversized capture as an
  // unavailable query, never as a missing score. Compare the app timestamp as
  // canonical UTC padded to PostgreSQL microseconds without casting JSON to SQL.
  const rows = await db`SELECT r.id, r.recorded_at, r.payload AS record, c.revision, c.game_id, c.board_date,
      to_char(c.captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at_exact,
      CASE WHEN octet_length(c.payload::text) <= 450000 THEN c.payload END AS payload
    FROM nba_manual_bet_records_v1 r
    JOIN LATERAL (
      SELECT (array_agg(revision ORDER BY captured_at DESC))[1] AS revision FROM (
        SELECT a.revision, a.captured_at FROM nba_analysis_forward_v1 a
        WHERE a.game_id = r.payload->>'gameId' AND a.board_date = r.board_date
          AND a.captured_at <= r.recorded_at
          AND to_char(a.captured_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
              <= left(r.payload->>'recordedAt', 23) || '000Z'
        ORDER BY a.captured_at DESC LIMIT 2
      ) candidates HAVING count(*) = 1 OR min(captured_at) <> max(captured_at)
    ) latest ON TRUE
    JOIN nba_analysis_forward_v1 c ON c.revision = latest.revision
    WHERE r.id = ANY(${ids}::text[]) AND r.payload->>'marketKey' = 'fullRunline'
      AND r.payload->>'side' = r.payload->>'lineSide'
      AND COALESCE(r.payload->>'status', 'OPEN') = 'OPEN'
      AND NOT (r.payload ?| ARRAY['analysisRevision','analysisEvidence','analysisLinkStatus'])`;
  const matches = new Map(rows.map(row => [row.id, historicalReference(row)]));
  return ids.map(id => ({ id, reference: matches.get(id) ?? null }));
}
