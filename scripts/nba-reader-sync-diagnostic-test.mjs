import assert from 'node:assert/strict';
import { nbaReaderSyncFailure } from '../lib/nba/reader-sync-diagnostic.js';
const observedAt = '2026-10-28T20:43:44.653Z', now = Date.parse('2026-10-28T22:30:00Z');
const report = (at, code = 'conflicting-duplicate-tabs', league = 'NBA') => ({ received_at: at,
  payload: { leagues: { [league]: { state: 'error', errorCode: code } } } });
const failure = report('2026-10-28T21:14:45.875Z');
const found = nbaReaderSyncFailure([failure], { observedAt, now });
assert.equal(found.code, 'conflicting-duplicate-tabs');
assert.match(found.message, /不同 NBA 分頁/);
assert.equal(nbaReaderSyncFailure([failure], { observedAt: '2026-10-28T21:16:00Z', now }), null, 'new quote supersedes previous failure');
for (const row of [report(observedAt), report('2026-10-27T20:00:00Z'), report('2026-10-29T00:00:00Z'), report('2026-10-28T21:14:00Z', 'unknown'), report('2026-10-28T21:14:00Z', 'conflicting-duplicate-tabs', 'EPL')])
  assert.equal(nbaReaderSyncFailure([row], { observedAt, now }), null);
assert.equal(nbaReaderSyncFailure([failure, { received_at: '2026-10-28T21:15:36Z', payload: { leagues: { NBA: { state: 'synced' } } } }], { observedAt, now }).code,
  found.code, 'a synced diagnostic does not prove a newer server quote; report remains historical');
assert.equal(nbaReaderSyncFailure(null, { observedAt, now }), null);
assert.equal(nbaReaderSyncFailure([failure], { now }), null);
console.log('NBA Reader diagnostics PASS: timestamp scope, league isolation, supersession and historical-only evidence');

const { PGlite } = await import('@electric-sql/pglite');
const { diagnosticSchema, latestNbaQuoteSourceDiagnostic } = await import('../lib/reader-diagnostic-store.js');
const db = new PGlite();
try {
  const sql = async (parts, ...params) => {
    const statement = parts.reduce((text, part, i) => text + (i ? '$' + i : '') + part, '');
    return (await db.query(statement, params)).rows;
  };
  await diagnosticSchema(sql);
  const clock = Date.now(), observedAt = new Date(clock - 7200_000).toISOString(), device = 'paired-reader-a';
  const stamp = delta => new Date(clock + delta).toISOString();
  const row = { state: 'disconnected', rawGameCount: 0, marketCount: 0 };
  const data = { createdAt: stamp(-4000), silentTabCount: 1, leagues: { NBA: row, EPL: { state: 'missing' } } };
  const saved = async (id, source, payload, time) => db.query(
    'INSERT INTO sports_reader_diagnostics_v1(report_id, device_id, received_at, payload, checksum) VALUES ($1,$2,$3,$4,$5)',
    [id, source, time, JSON.stringify(payload), 'fixture']);
  await saved('00000000-1111-4111-8111-111111111111', device, data, stamp(-3500));
  await saved('00000000-1111-4111-8111-111111111112', 'other-device', data, stamp(-3100));
  await saved('00000000-1111-4111-8111-111111111113', device, { ...data, createdAt: stamp(-8000_000) }, stamp(-2000));
  const reports = await latestNbaQuoteSourceDiagnostic(device, observedAt, { sql });
  assert.equal(reports.length, 2);
  assert.ok(reports.every(r => r.device_id === device && !r.payload.leagues.EPL));
  const scope = { observedAt, sourceDeviceId: device, now: clock };
  const result = nbaReaderSyncFailure(reports, scope);
  assert.equal(result.code, 'reader-source-unresponsive');
  assert.equal(result.at, data.createdAt);
  assert.match(result.message, /NBA 0 場/);
  const withPayload = payload => [{ ...reports[1], payload }];
  assert.equal(nbaReaderSyncFailure(reports, { ...scope, sourceDeviceId: 'other-device' }), null);
  assert.equal(nbaReaderSyncFailure(withPayload({ ...data, silentTabCount: 0 }), scope), null);
  assert.equal(nbaReaderSyncFailure(withPayload({ ...data, createdAt: stamp(-8000_000) }), scope), null);
  assert.equal(nbaReaderSyncFailure(withPayload({ ...data, leagues: { NBA: { ...row, rawGameCount: 2 } } }), scope), null);
  assert.equal(nbaReaderSyncFailure(withPayload(data), { ...scope, sourceDeviceId: null }), null);
  assert.deepEqual(await latestNbaQuoteSourceDiagnostic(null, observedAt, { sql }), []);
  console.log('PASS NBA stale-board source diagnostic, original device and capture clocks, compact PostgreSQL projection, other-device and late-outbox isolation');
} finally { await db.close(); }
