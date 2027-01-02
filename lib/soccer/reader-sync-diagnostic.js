import { sanitizeDiagnosticReport } from '../../reader/diagnostic-schema.js';
import { soccerJournalQuery } from './journal.js';

// Only the original, authenticated upload identifies a diagnostic source. A
// newer head may arrive while the schedule is loading, so use the exact IDs
// behind the response. Never pick a device when period heads disagree.
const latestScan = `WITH uploader AS (
  SELECT min(payload->>'deviceId') AS device_id, max(received_at) AS last_receipt
  FROM sports_soccer_reader_observations_v2
  WHERE observation_id=ANY($1::text[]) AND league=$2 AND board_date=$3::date
  HAVING count(*)=cardinality($1::text[]) AND count(NULLIF(payload->>'deviceId',''))=count(*)
    AND count(DISTINCT payload->>'deviceId')=1
), recent AS (
  SELECT d.received_at, d.report_id, d.payload, d.payload->'leagues'->$2::text AS detail
  FROM uploader u JOIN sports_reader_diagnostics_v1 d ON d.device_id=u.device_id
  WHERE d.expires_at>NOW() AND d.received_at>u.last_receipt
    AND d.received_at BETWEEN $4::timestamptz - interval '5 minutes' AND $4::timestamptz + interval '5 seconds'
    AND d.payload->'leagues' ? $2
    AND (d.payload->>'createdAt')::timestamptz > $5::timestamptz
    AND (d.payload->>'createdAt')::timestamptz BETWEEN $4::timestamptz - interval '5 minutes'
      AND least(d.received_at,$4::timestamptz) + interval '5 seconds'
  ORDER BY (d.payload->>'createdAt')::timestamptz DESC,d.received_at DESC,d.report_id DESC LIMIT 1
)
SELECT received_at, report_id, payload->>'schema' AS schema, payload->>'createdAt' AS created_at,
  payload->>'readerVersion' AS version, payload->'autoEnabled' AS auto_enabled,
  payload->>'exceptionCode' AS exception, detail->>'state' AS state, detail->>'errorCode' AS error_code,
  detail->>'sourceRecovery' AS recovery, jsonb_array_length(detail->'boards') AS board_count,
  detail->>'recoveryLeague' AS recovery_league,
  detail->'rawGameCount' AS raw_count, detail->'marketCount' AS market_count,
  detail#>'{boards,0,parsedGameCount}' AS parsed_count,
  jsonb_path_query_array(detail, '$.authority.sources[*].dates[*]') AS dates
FROM recent`;

// This describes one league scan, never a receipt for a price or an analysis.
// A buffered error must not replace a later successful scan. Inspect status
// and any explicit source dates only after selecting the latest report.
export async function soccerReaderSyncDiagnostic(capture, games, now = Date.now()) {
  const { league, boardDate, sourceClocks: clocks } = capture;
  if (!capture.isPeriodAggregate || !['EPL','UCL'].includes(league) || !clocks?.length
    || !games.some(game => game.matchStatus === 'MATCHED' && game.prestart && game.markets?.length)
    || games.some(game => game.fresh)) return null;
  const ids = [...new Set(clocks.map(clock => clock.observationId))];
  const lastScan = Math.max(...clocks.map(clock => Date.parse(clock.scannedAt)));
  if (!Number.isFinite(lastScan) || !clocks.every(clock => now - Date.parse(clock.observedAt) >= 180000)) return null;
  const timeout = 900;
  const [row] = await soccerJournalQuery(latestScan,
    [ids, league, boardDate, new Date(now).toISOString(), new Date(lastScan).toISOString()],
    { deadline: Date.now() + timeout, signal: AbortSignal.timeout(timeout) });
  if (!row || row.exception || (row.dates?.length && !row.dates.includes(boardDate))) return null;
  const report = sanitizeDiagnosticReport({
    schema: row.schema, reportId: row.report_id, readerVersion: row.version, createdAt: row.created_at,
    autoEnabled: row.auto_enabled,
    leagues: { [league]: { state: row.state, errorCode: row.error_code, sourceRecovery: row.recovery,
      recoveryLeague: row.recovery_league, rawGameCount: row.raw_count, marketCount: row.market_count } },
  });
  const scan = report.leagues[league];
  if (!scan) return null;
  // The Reader can report more than one tab per league. Counts may overlap
  // and recovery belongs to one of those tabs, not necessarily this board.
  const single = row.board_count === 1;
  // A confirmed source can stop replying without leaving any parsed board.
  // Report that league's recovery separately; never assign a game count to it.
  const silent = row.board_count === 0 && scan.recoveryLeague === league;
  return { readerVersion: report.readerVersion, receivedAt: new Date(row.received_at).toISOString(),
    state: scan.state, errorCode: scan.errorCode || null,
    sourceRecovery: (silent || single && !scan.recoveryLeague) && scan.sourceRecovery || null,
    ...(silent ? { recoveryLeague: league } : {}),
    autoEnabled: report.autoEnabled ?? null,
    parsedGameCount: single && Number.isSafeInteger(row.parsed_count) && row.parsed_count >= 0 ? row.parsed_count : null };
}
