import { createHash } from 'node:crypto';
import { durableDatabaseConfigured, durableDatabaseUrl } from './database-url.js';
import { diagnosticIdValid, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';
import { readerDiagnosticCoverage } from '../reader/coverage-diagnostics.js';

const schemas = new WeakMap();
let client;
const failure = (message, status = 503) => Object.assign(new Error(message), { status });
async function database(options) {
  if (options.sql) return options.sql;
  if (!durableDatabaseConfigured()) throw failure('診斷資料庫尚未設定，Reader 將保留待補傳紀錄');
  if (!client) { const { neon } = await import('@neondatabase/serverless'); client = neon(durableDatabaseUrl()); }
  return client;
}
export async function diagnosticSchema(sql) {
  if (!schemas.has(sql)) schemas.set(sql, sql`CREATE TABLE IF NOT EXISTS sports_reader_diagnostics_v1 (
    report_id UUID PRIMARY KEY, device_id TEXT NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '14 days'),
    checksum TEXT NOT NULL, payload JSONB NOT NULL
  )`.catch(error => { schemas.delete(sql); throw error; }));
  await schemas.get(sql);
}
export async function saveReaderDiagnostic(input, deviceId, options = {}) {
  if (!/^[a-zA-Z0-9._:-]{8,100}$/.test(deviceId || '')) throw failure('診斷裝置無效', 400);
  const report = sanitizeDiagnosticReport(input);
  const serialized = JSON.stringify(report);
  const checksum = createHash('sha256').update(serialized).digest('hex');
  const sql = await database(options); await diagnosticSchema(sql);
  const rows = await sql`INSERT INTO sports_reader_diagnostics_v1 (report_id, device_id, checksum, payload)
    VALUES (${report.reportId}::uuid, ${deviceId}, ${checksum}, ${serialized}::jsonb)
    ON CONFLICT (report_id) DO UPDATE SET report_id=EXCLUDED.report_id
      WHERE sports_reader_diagnostics_v1.device_id=EXCLUDED.device_id
        AND sports_reader_diagnostics_v1.checksum=EXCLUDED.checksum
    RETURNING report_id, received_at`;
  if (rows.length !== 1) throw failure('診斷回報識別碼衝突', 409);
  // Retention is enforced on reads even if cleanup fails. An acknowledged
  // insert remains acknowledged; cleanup must never turn it into a false failure.
  await sql`DELETE FROM sports_reader_diagnostics_v1 WHERE report_id IN (
    SELECT report_id FROM sports_reader_diagnostics_v1 WHERE expires_at <= NOW() LIMIT 100
  )`.catch(() => {});
  return { ok: true, durable: true, reportId: String(rows[0].report_id), receivedAt: new Date(rows[0].received_at).toISOString() };
}
export function parseReaderDiagnosticQuery(params, { now = Date.now() } = {}) {
  if (params.has('reportId')) {
    const reportId = params.get('reportId');
    if (params.size !== 1 || !diagnosticIdValid(reportId)) throw failure('診斷回報識別碼無效', 400);
    return { reportId };
  }
  const allowed = ['deviceId', 'league', 'from', 'through', 'until'];
  for (const key of params.keys()) if (!allowed.includes(key) || params.getAll(key).length !== 1) throw failure('診斷查詢條件錯誤', 400);
  const deviceId = params.get('deviceId') || '', league = params.get('league') || '';
  const from = params.get('from'), through = params.get('through'), until = params.get('until');
  const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  if (deviceId && !/^[a-zA-Z0-9._:-]{8,100}$/.test(deviceId) || league && !['MLB','NPB','KBO','CPBL','NBA','NHL','EPL','UCL'].includes(league)
    || from !== null && !date(from) || through !== null && !date(through) || from && through && from > through
    || until !== null && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(until) || !Number.isFinite(Date.parse(until)) || new Date(until).toISOString() !== until || Date.parse(until) > now)) throw failure('診斷查詢條件錯誤', 400);
  return { deviceId, league, from, through, until };
}
export async function listReaderDiagnostics({ deviceId = '', league = '', from = null, through = null, until = null, reportId = null } = {}, options = {}) {
  const sql = await database(options); await diagnosticSchema(sql);
  const rows = await sql`SELECT report_id, device_id, received_at, payload FROM sports_reader_diagnostics_v1
    WHERE expires_at > NOW() AND (${deviceId} = '' OR device_id = ${deviceId})
      AND (${league} = '' OR payload->'leagues' ? ${league})
      AND (${from}::date IS NULL OR received_at >= (${from}::date::timestamp AT TIME ZONE 'Asia/Taipei'))
      AND (${through}::date IS NULL OR received_at < ((${through}::date + 1)::timestamp AT TIME ZONE 'Asia/Taipei'))
      AND (${until}::timestamptz IS NULL OR received_at <= ${until}::timestamptz)
      AND (${reportId}::uuid IS NULL OR report_id = ${reportId}::uuid)
    ORDER BY received_at DESC LIMIT 30`;
  // Derive gaps from already saved reports, including older Reader versions.
  // Keep the immutable payload and its original save/sync status unchanged.
  return rows.map(row => ({ ...row, ...(row.payload?.leagues?.NBA ? {
    computedCoverage: { NBA: readerDiagnosticCoverage(row.payload.leagues.NBA) },
  } : {}) }));
}

// The NBA page needs one source's scan result. Do not send frame details,
// other leagues or device identifiers to this status panel.
export async function latestNbaQuoteSourceDiagnostic(deviceId, observedAt, options = {}) {
  if (!deviceId || !Number.isFinite(Date.parse(observedAt))) return [];
  const sql = await database(options);
  await diagnosticSchema(sql);
  return sql`SELECT device_id, received_at,
    jsonb_build_object('createdAt', payload->'createdAt', 'silentTabCount', payload->'silentTabCount',
      'readerVersion', payload->'readerVersion',
      'leagues', jsonb_build_object('NBA', jsonb_build_object('state', payload#>'{leagues,NBA,state}',
        'errorCode', payload#>'{leagues,NBA,errorCode}', 'rawGameCount', payload#>'{leagues,NBA,rawGameCount}',
        'sourceRecovery', payload#>'{leagues,NBA,sourceRecovery}',
        'sourceDates', jsonb_path_query_array(payload, '$.leagues.NBA.authority.sources[*].dates[*]'),
        'sourcePages', (SELECT jsonb_agg(jsonb_build_object('pageIndex', src->'pageIndex',
          'dates', src->'dates', 'periods', src->'periods'))
          FROM jsonb_path_query(payload, '$.leagues.NBA.authority.sources[*]') AS src
          WHERE src ? 'pageIndex'),
        'marketCount', payload#>'{leagues,NBA,marketCount}'))) AS payload
    FROM sports_reader_diagnostics_v1
    WHERE device_id = ${deviceId} AND expires_at > NOW() AND payload->'leagues' ? 'NBA'
      AND received_at > ${observedAt}::timestamptz AND received_at >= NOW() - INTERVAL '24 hours'
    ORDER BY received_at DESC LIMIT 30`;
}
