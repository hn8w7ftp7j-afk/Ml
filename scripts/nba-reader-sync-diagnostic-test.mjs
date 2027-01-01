import assert from 'node:assert/strict';
import { nbaReaderSyncFailure } from '../lib/nba/reader-sync-diagnostic.js';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';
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
  for (const [code, expected] of [
    ['stale-nba-source-update', /超過 3 分鐘.*Tai888 美籃標準盤.*修復讀取/], ['missing-nba-source-update', /無法確認/],
    ['future-nba-source-update', /超前/], ['NBA_READER_REPLAY', /先後順序/],
    ['NBA_READER_SUPERSEDED', /儲存時/], ['NBA_READER_ACTIVITY_EXPIRED', /過期或超前/],
    ['HTTP_409', /HTTP 409/], ['no-complete-tab', /通過檢查的 NBA 盤面/],
  ]) {
    const input = { schema: DIAGNOSTIC_SCHEMA, readerVersion: '2.1.79', createdAt: stamp(-1300),
      reportId: '00000000-1111-4111-8111-111111111114',
      leagues: { NBA: { state: 'error', errorCode: code, issues: [code, code + ':unknown'] } } };
    // The worker and server both sanitize the same diagnostic before display.
    const payload = sanitizeDiagnosticReport(sanitizeDiagnosticReport(input));
    assert.equal(payload.leagues.NBA.errorCode, code);
    assert.deepEqual(payload.leagues.NBA.issues, [code, 'unrecognized-issue']);
    const rows = [{ device_id: device, received_at: stamp(-1000), payload }];
    const failure = nbaReaderSyncFailure(rows, scope);
    assert.equal(failure.code, code);
    assert.match(failure.message, expected);
    if (code === 'HTTP_409' || code === 'no-complete-tab') assert.doesNotMatch(failure.message, /重播|先後順序|過期|超前/);
    assert.equal(nbaReaderSyncFailure(rows, { ...scope, sourceDeviceId: 'other-device' }), null);
    assert.equal(nbaReaderSyncFailure(rows, { ...scope, observedAt: stamp(-1100) }), null);
  }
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
  const boardDate = '2026-12-26';
  const stale = { state: 'error', errorCode: 'stale-nba-source-update', sourceRecovery: 'REQUESTED',
    authority: { version: 'NBA-AUTHORITY-DIAGNOSTICS-v1', sourceCount: 1,
      sources: [{ index: 1, dates: [boardDate], periods: ['FT','HT'], gameCount: 3, marketCount: 12 }] } };
  const id = '00000000-1111-4111-8111-111111111115';
  const incident = sanitizeDiagnosticReport(sanitizeDiagnosticReport({ schema: DIAGNOSTIC_SCHEMA,
    readerVersion: '2.1.81', createdAt: stamp(-800), reportId: id, leagues: { NBA: stale } }));
  await saved(id, device, incident, stamp(-500));
  const [latest] = await latestNbaQuoteSourceDiagnostic(device, observedAt, { sql });
  const diagnostic = latest.payload.leagues.NBA;
  assert.deepEqual(diagnostic.sourceDates, [boardDate]);
  assert.equal(diagnostic.authority, undefined, 'no raw source details in compact projection');
  const dated = { ...scope, boardDate };
  const requested = nbaReaderSyncFailure([latest], dated);
  assert.equal(requested.sourceRecovery, 'REQUESTED');
  assert.match(requested.message, /已要求自動重整.*等待新盤/);
  assert.doesNotMatch(requested.message, /修復讀取/);
  assert.equal(nbaReaderSyncFailure([latest], { ...dated, boardDate: '2026-12-27' }), null);
  assert.equal(nbaReaderSyncFailure([latest], { ...dated, sourceDeviceId: 'other' }), null);
  assert.equal(nbaReaderSyncFailure([latest], scope).sourceRecovery, undefined, 'no unscoped auto recovery claim');
  for (const code of ['PROTECTED', 'ATTEMPTED', 'FAILED', 'NO_RECEIPT', 'SOURCE_CHANGED', 'NOT_ELIGIBLE', 'untrusted']) {
    diagnostic.sourceRecovery = code;
    const result = nbaReaderSyncFailure([latest], dated);
    assert.equal(result.sourceRecovery, code === 'untrusted' ? undefined : code);
    assert.match(result.message, /修復讀取/);
    assert.doesNotMatch(result.message, /untrusted/);
  }
  const page = (index, pageIndex, periods = ['FT','HT'], dates = [boardDate]) =>
    ({ index, pageIndex, frameIndex: index, active: index === 1, periods, dates, gameCount: 5, marketCount: 20 });
  const twoPages = { ...stale, sourceRecovery: 'NO_RECEIPT', authority: { ...stale.authority,
    sourceCount: 2, sources: [page(1,1), page(2,2)] } };
  const id2 = '00000000-1111-4111-8111-111111111116';
  await saved(id2, device, sanitizeDiagnosticReport(sanitizeDiagnosticReport({ schema: DIAGNOSTIC_SCHEMA,
    readerVersion: '2.1.87', createdAt: stamp(-400), reportId: id2, leagues: { NBA: twoPages } })), stamp(-300));
  const [newest] = await latestNbaQuoteSourceDiagnostic(device, observedAt, { sql });
  const projected = newest.payload.leagues.NBA;
  assert.deepEqual(Object.keys(projected.sourcePages[0]).sort(), ['dates','pageIndex','periods']);
  const absent = nbaReaderSyncFailure([newest], dated);
  assert.match(absent.message, /沒有可用的同步紀錄.*同日有多個.*修復讀取.*立即同步一次/);
  assert.deepEqual(Object.keys(absent).sort(), ['at','code','message','sourceRecovery']);
  assert.equal(nbaReaderSyncFailure([newest], { ...dated, boardDate: '2026-12-27' }), null);
  assert.equal(nbaReaderSyncFailure([newest], { ...dated, sourceDeviceId: 'other' }), null);
  projected.sourceRecovery = 'REQUESTED';
  assert.doesNotMatch(nbaReaderSyncFailure([newest], dated).message, /只保留|修復讀取/);
  projected.sourceRecovery = 'NO_RECEIPT';
  for (const other of [page(2,1), page(2,2,['HT']), page(2,2,['FT','HT'],['2026-12-27']),
    page(2,2,['FT','HT'],[boardDate,'2026-12-27']), { ...page(2,2), pageIndex: null }]) {
    projected.sourcePages = [page(1,1), other];
    assert.doesNotMatch(nbaReaderSyncFailure([newest], dated).message, /同日有多個|只保留/);
  }
  diagnostic.sourceDates = [];
  diagnostic.sourceRecovery = 'REQUESTED';
  assert.equal(nbaReaderSyncFailure([latest], dated).sourceRecovery, undefined);
  const zeroId = '00000000-1111-4111-8111-111111111117';
  const clean = (nba, readerVersion = '2.1.95') => sanitizeDiagnosticReport(sanitizeDiagnosticReport({
    schema: DIAGNOSTIC_SCHEMA, readerVersion, reportId: zeroId, createdAt: stamp(-250),
    tabCount: 2, silentTabCount: nba.state === 'disconnected' ? 1 : 0,
    leagues: { NBA: nba, EPL: nba, UCL: nba, NHL: nba },
  }));
  const onDevice = payload => [{ device_id: device, received_at: stamp(-200), payload }];
  const oldReader = clean(row, '2.1.90');
  await saved(zeroId, device, oldReader, stamp(-200));
  const [previous] = await latestNbaQuoteSourceDiagnostic(device, observedAt, { sql });
  assert.equal(previous.payload.readerVersion, '2.1.90');
  const oldFailure = nbaReaderSyncFailure([latest, previous], dated);
  assert.match(oldFailure.message, /NBA 0 場.*無法確認是否為 NBA 分頁.*2\.1\.90.*2\.1\.95.*覆蓋原資料夾.*重新載入/);
  assert.doesNotMatch(oldFailure.message, /莊家未開盤|已要求重整/);
  assert.match(nbaReaderSyncFailure(onDevice(clean(row, '2.1.94')), dated).message, /2\.1\.95.*覆蓋原資料夾/);
  for (const version of ['2.1.95','2.1.100','2.2.0','3.0.0']) {
    assert.doesNotMatch(nbaReaderSyncFailure(onDevice(clean(row, version)), dated).message, /覆蓋原資料夾/);
  }
  for (const state of ['disconnected','missing']) for (const [sourceRecovery, expected] of [
    ['NO_RECEIPT', /沒有可用的同步紀錄/], ['SOURCE_CHANGED', /原本的盤面/],
    ['ATTEMPTED', /已用過/], ['NOT_ELIGIBLE', /不符合/], ['PROTECTED', /閒置/],
    ['REQUESTED', /已要求自動重整/], ['FAILED', /未成功/], ['WAITING', /首次未回應/],
    ['RELOAD_PENDING', /尚未收到同一分頁/], ['RETRY_REQUESTED', /再次要求/],
    ['RETRY_EXHAUSTED', /自動重試上限/], ['UNCONFIRMED', /無法確認是否為 NBA 分頁/],
    ['VERSION_MISMATCH', /版本不同/], ['REJECTED', /有回應/],
  ]) {
    const payload = clean({ ...row, state, sourceRecovery });
    for (const league of ['EPL','UCL','NHL']) assert.equal(payload.leagues[league].sourceRecovery, undefined);
    const rows = onDevice(payload), issue = nbaReaderSyncFailure(rows, dated);
    assert.equal(issue.sourceRecovery, sourceRecovery);
    assert.match(issue.message, expected);
    assert.doesNotMatch(issue.message, /覆蓋原資料夾|已恢復同步/);
    assert.equal(nbaReaderSyncFailure(rows, { ...dated, sourceDeviceId: undefined }), null);
    assert.equal(nbaReaderSyncFailure(rows, { ...dated, sourceDeviceId: 'another-reader' }), null);
    assert.equal(nbaReaderSyncFailure(rows, { ...dated, observedAt: stamp(-220) }), null);
    payload.leagues.NBA.sourceDates = ['2026-12-27'];
    assert.equal(nbaReaderSyncFailure(rows, dated), null);
  }
  for (const patch of [{state:'synced'},{state:'idle'},{state:'error',errorCode:'HTTP_409'},
    {rawGameCount:1},{marketCount:2},{rawGameCount:undefined},{marketCount:-1},{sourceRecovery:'private-value'}]) {
    const payload = clean({ ...row, sourceRecovery:'WAITING', ...patch });
    assert.equal(payload.leagues.NBA.sourceRecovery, undefined);
    assert.doesNotMatch(JSON.stringify(payload), /private-value/);
  }
  assert.equal(nbaReaderSyncFailure(onDevice(clean({ ...row, state:'missing' })), dated), null);
  console.log('PASS NBA zero-game recovery diagnostics, exact device and source scope, legacy Reader and isolated league codes');
  console.log('PASS NBA stale-board source diagnostic, original device and capture clocks, compact PostgreSQL projection, other-device and late-outbox isolation');
} finally { await db.close(); }
