import { readFileSync as readNbaRecoverySource } from 'node:fs';
import { installArchiveWorkerFixture } from './reader-archive-receipt-fixture.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { DIAGNOSTIC_SCHEMA, diagnosticCode, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';
import { createDiagnosticOutbox, DIAGNOSTIC_ALARM } from '../reader/diagnostic-outbox.js';
import { saveReaderDiagnostic, listReaderDiagnostics } from '../lib/reader-diagnostic-store.js';
import { soccerRecoveryMessage } from '../lib/soccer/reader-recovery-message.js';
import * as parser from '../reader/parser.js';
import * as selector from '../reader/board-selector.js';

const readerVersion = JSON.parse(readFileSync('reader/manifest.json', 'utf8')).version;
let clock = Date.now();
const makeReport = (state = 'error') => ({ schema: DIAGNOSTIC_SCHEMA, reportId: randomUUID(),
  readerVersion, extensionManifestVersion: readerVersion, createdAt: new Date(clock).toISOString(),
  silentTabCount: 0, tabCount: 1, leagues: { NBA: { state, errorCode: 'no-complete-tab',
    issues: ['game-1:full-total:invalid-line'], boards: [{ parsedGameCount: 1, diagnostics: { expectedGameCount: 2, gameCount: 1 }, issues: ['expected-2-parsed-1'] }] } } });
const poison = 'password=secret-cookie-token';
const dirty = makeReport(); dirty.password = poison; dirty.leagues.NBA.message = poison;
dirty.syncTrigger = poison; dirty.autoEnabled = poison;
dirty.leagues.NBA.issues.push(poison, `duplicate-game:${poison}`);
dirty.leagues.NBA.boards[0].diagnostics.session = poison;
dirty.leagues.NBA.boards[0].tables = [{ raw: poison }];
const clean = sanitizeDiagnosticReport(dirty);
assert.ok(!JSON.stringify(clean).includes(poison));
assert.ok(!Object.hasOwn(clean, 'autoEnabled') && !Object.hasOwn(clean, 'syncTrigger'));
const settingReport = sanitizeDiagnosticReport({ ...dirty, autoEnabled: false, syncTrigger: 'auto-setting' });
assert.deepEqual(settingReport.leagues, {}, 'a setting event cannot claim to have observed a league');
assert.ok(!Object.hasOwn(settingReport, 'tabCount'));
assert.equal(clean.leagues.NBA.issues[0], 'game-1:full-total:invalid-line');
assert.equal(diagnosticCode('parser:wrong-period-header:NBA:first-five'), 'parser:wrong-period-header:NBA:first-five');
assert.equal(diagnosticCode(`parser:conflicting-duplicate:${poison}`), 'parser:conflicting-duplicate');
assert.throws(() => sanitizeDiagnosticReport({ ...dirty, reportId: 'not-an-id' }));
const identityKeys = ['identityDateFailures', 'identityTimeFailures', 'identityTeamCountFailures',
  'identityUnresolvedTeamFailures', 'identityDuplicateTeamFailures', 'identityHomeMarkerFailures'];
const identityCounts = Object.fromEntries(identityKeys.map((key, index) => [key, index + 1]));
const identityBoard = { diagnostics: { ...identityCounts, identityOtherFailures: poison, rawTeam: poison }, parsedGameCount: 0,
  issues: ['table:SOCCER_TABLE_IDENTITY_INVALID'] };
const identityReport = makeReport();
identityReport.leagues.UCL = { state: 'error', boards: [identityBoard] };
Object.assign(identityReport.leagues.NBA.boards[0].diagnostics, identityCounts);
const cleanIdentity = sanitizeDiagnosticReport(identityReport);
assert.deepEqual(Object.fromEntries(identityKeys.map(key => [key, cleanIdentity.leagues.UCL.boards[0].diagnostics[key]])), identityCounts);
assert.ok(identityKeys.every(key => !Object.hasOwn(cleanIdentity.leagues.NBA.boards[0].diagnostics, key)), 'soccer reasons stay league-scoped');
assert.equal(JSON.stringify(cleanIdentity).includes(poison), false);
for (const bad of [poison, -1, 1.5, Infinity, 100001, { team: poison }]) {
  const unsafe = structuredClone(identityReport); unsafe.leagues.UCL.boards[0].diagnostics.identityDateFailures = bad;
  assert.equal(sanitizeDiagnosticReport(unsafe).leagues.UCL.boards[0].diagnostics.identityDateFailures, 0);
}

const state = { readerToken: 'synthetic-token', deviceId: 'device-test-123456' };
const storage = { get: async () => structuredClone(state), set: async value => Object.assign(state, structuredClone(value)) };
let offline = true, mismatched = false, calls = 0;
const received = [];
const upload = async report => {
  calls++;
  if (offline) throw new TypeError('offline');
  if (mismatched) return { ok: true, durable: true, reportId: randomUUID(), receivedAt: new Date(clock).toISOString() };
  received.push(report);
  return { ok: true, durable: true, reportId: report.reportId, receivedAt: new Date(clock).toISOString() };
};
let outbox = createDiagnosticOutbox({ storage, upload, now: () => clock });
await outbox.enqueue(clean); await outbox.flush();
assert.equal(state.diagnosticDelivery.state, 'pending'); assert.equal(state.diagnosticOutbox.length, 1);
await outbox.flush(); assert.equal(calls, 1, 'backoff must prevent immediate retry storms');
outbox = createDiagnosticOutbox({ storage, upload, now: () => clock });
offline = false; mismatched = true; clock += 60001; await outbox.flush();
assert.equal(state.diagnosticOutbox.length, 1, 'a wrong receipt cannot discard evidence');
mismatched = false; clock += 120001; await outbox.flush();
assert.equal(state.diagnosticOutbox.length, 0); assert.equal(state.diagnosticDelivery.state, 'sent');
assert.equal(received[0].reportId, clean.reportId, 'worker restart must retain the original ID');
const repeat = makeReport(); await outbox.enqueue(repeat); await outbox.enqueue(makeReport());
assert.equal(state.diagnosticOutbox.length, 1, 'identical snapshots are sampled');
await outbox.enqueue({ ...makeReport(), autoEnabled: true, syncTrigger: 'alarm' });
await outbox.enqueue({ ...makeReport(), autoEnabled: true, syncTrigger: 'mutation' });
assert.equal(state.diagnosticOutbox.length, 2, 'automatic trigger changes alone do not cause extra reports');
await outbox.flush();
await outbox.enqueue(makeReport('synced')); assert.equal(state.diagnosticOutbox.length, 1, 'state transitions are retained immediately');
for (let i = 0; i < 25; i++) { clock += 60001; await outbox.enqueue(makeReport()); }
assert.equal(state.diagnosticOutbox.length, 20, 'local queue is bounded');
delete state.readerToken; await outbox.flush(); assert.equal(state.diagnosticOutbox.length, 20, 'unpaired reports wait for valid pairing');
state.readerToken = 'new-synthetic-token';

const dbRows = new Map();
const statements = [];
const sql = async (strings, ...values) => {
  const query = strings.join('?'); statements.push(query);
  if (/CREATE TABLE|DELETE FROM/.test(query)) return [];
  if (/INSERT INTO/.test(query)) {
    const [id, device, checksum, payload] = values;
    const previous = dbRows.get(id);
    if (previous && (previous.device_id !== device || previous.checksum !== checksum)) return [];
    const row = previous || { report_id: id, device_id: device, checksum, payload: JSON.parse(payload), received_at: new Date(clock).toISOString() };
    dbRows.set(id, row); return [row];
  }
  if (/SELECT report_id, device_id/.test(query)) return [...dbRows.values()].filter(row => (!values[0] || row.device_id === values[0]) && (!values[2] || row.payload.leagues[values[2]]));
  throw new Error(`Unexpected SQL: ${query}`);
};
const report = makeReport();
report.leagues.UCL = { state: 'error', boards: [identityBoard] };
const receipt = await saveReaderDiagnostic(report, state.deviceId, { sql });
assert.equal(receipt.durable, true); assert.equal(receipt.reportId, report.reportId);
assert.deepEqual(await saveReaderDiagnostic(report, state.deviceId, { sql }), receipt);
await assert.rejects(saveReaderDiagnostic(report, 'other-device-12345', { sql }), error => error.status === 409);
await assert.rejects(saveReaderDiagnostic({ ...report, readerVersion: '2.1.44' }, state.deviceId, { sql }), error => error.status === 409);
assert.equal((await listReaderDiagnostics({ league: 'NBA' }, { sql })).length, 1);
assert.equal((await listReaderDiagnostics({ league: 'EPL' }, { sql })).length, 0);
assert.deepEqual(Object.fromEntries(identityKeys.map(key => [key,
  dbRows.get(report.reportId).payload.leagues.UCL.boards[0].diagnostics[key]])), identityCounts,
  'server-sanitized numeric reasons survive permanent diagnostic storage');
assert.ok(statements.every(query => !/sports_baseball_reader|nba_reader|analysis_result/.test(query)), 'diagnostics cannot mutate market or analysis tables');

// Run the actual service-worker scan: a locally rejected NBA capture must
// send diagnostics and must never hit any market-ingest endpoint.
const events = { addListener() {} }, requests = [];
const workerState = { readerToken: 'test-token', deviceId: 'worker-device-12345', pairedAt: clock, autoEnabled: true };
const fakeChrome = {
  runtime: { onInstalled: events, onStartup: events, onMessage: events, getManifest: () => ({ version: readerVersion }) },
  alarms: { onAlarm: events, clear: async () => {}, create: async () => {} },
  storage: { local: { get: async () => structuredClone(workerState), set: async values => Object.assign(workerState, structuredClone(values)) } },
  tabs: { onUpdated: events, query: async () => [{ id: 1 }], sendMessage: async () => ({ ok: true,
    capture: { readerVersion, captures: [{ league: 'NBA', observedAt: new Date().toISOString(), sourceHost: 'www.tai888.in', tables: [{ rows: [] }], diagnostics: { gameCount: 1, expectedGameCount: 1 } },
      { league: 'UCL', observedAt: new Date().toISOString(), sourceHost: 'www.tai888.in', tables: [],
        diagnostics: { ...identityCounts, rawTeam: poison, tableIssues: ['SOCCER_TABLE_IDENTITY_INVALID'], sawLeagueMarker: true } }] } }) },
  webNavigation: { getAllFrames: async () => [{ frameId: 0 }] },
};
const context = vm.createContext({ chrome: fakeChrome, ...parser, ...selector, createDiagnosticOutbox,
  DIAGNOSTIC_SCHEMA, DIAGNOSTIC_ALARM, diagnosticCode, Date, crypto, TextEncoder, AbortController, URL,
  setTimeout, clearTimeout, queueMicrotask, fetch: async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    assert.ok(url.endsWith('/api/reader/diagnostics'), 'rejected boards cannot be ingested');
    const body = JSON.parse(options.body);
    return Response.json({ ok: true, durable: true, reportId: body.reportId, receivedAt: new Date().toISOString() });
  } });
installArchiveWorkerFixture(context);
vm.runInContext(readFileSync('reader/background.js', 'utf8').replace(/^import .*?;\n/gm, line => line.includes('./nba-conflict-recovery.js') ? readNbaRecoverySource('reader/nba-conflict-recovery.js', 'utf8').replace(/^export /gm, '') + '\n' : ''), context);
const scan = await vm.runInContext("performSync('manual')", context);
assert.equal(scan.ok, false); assert.equal(requests.length, 1);
assert.equal(requests[0].body.syncTrigger, 'manual');
assert.equal(requests[0].body.autoEnabled, true);
assert.equal(requests[0].body.leagues.NBA.state, 'error');
assert.ok(requests[0].body.leagues.NBA.boards[0].issues.includes('no-parsed-games'));
assert.equal(requests[0].body.leagues.UCL.state, 'error');
assert.deepEqual(Object.fromEntries(identityKeys.map(key => [key, requests[0].body.leagues.UCL.boards[0].diagnostics[key]])), identityCounts,
  'actual worker capture sanitizer and automatic diagnostic outbox retain only numeric reasons');
assert.equal(JSON.stringify(requests).includes(poison), false);
assert.equal(workerState.diagnosticDelivery.state, 'sent');
assert.equal(JSON.stringify(requests).includes('test-token'), false);
const statusesBeforeToggle = structuredClone(workerState.readerStatuses);
for (const enabled of [false, true]) {
  await vm.runInContext(`setAutoEnabled(${enabled})`, context);
  await vm.runInContext('getDiagnosticOutbox().flush()', context);
  const body = requests.at(-1).body;
  assert.equal(body.syncTrigger, 'auto-setting'); assert.equal(body.autoEnabled, enabled);
  assert.deepEqual(body.leagues, {}); assert.ok(!Object.hasOwn(body, 'tabCount'));
  assert.deepEqual(workerState.readerStatuses, statusesBeforeToggle);
  assert.equal((await saveReaderDiagnostic(body, workerState.deviceId, { sql })).durable, true);
  assert.equal(dbRows.get(body.reportId).payload.autoEnabled, enabled);
  if (!enabled) {
    const previousRequests = requests.length;
    assert.equal((await vm.runInContext("performSync('alarm')", context)).skipped, true);
    assert.equal(requests.length, previousRequests, 'paused device does not claim subsequent scans');
  }
}
const { nbaRecoveryMessage } = await import('../lib/nba/reader-sync-diagnostic.js');
const pageSource = readFileSync('app/reader-diagnostics/page.js', 'utf8').replace(/^import .*?;\n/gm, '').replace('export default function', 'function');
const page = await transform(pageSource, { filename: 'page.jsx', jsc: {
  parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
function renderReport(payload) {
  const record = { payload, report_id: payload.reportId, device_id: workerState.deviceId, received_at: payload.createdAt };
  const initialState = ['', '', '', 0, [record], '', false];
  const tree = vm.runInNewContext(page.code + '\nReaderDiagnosticsPage()', {
    React, nbaRecoveryMessage, soccerRecoveryMessage, useEffect() {}, useState() { return [initialState.shift(), () => {}]; } });
  return renderToStaticMarkup(tree);
}
const settingView = renderReport(settingReport);
assert.match(settingView, /自動同步已暫停/); assert.match(settingView, /變更同步設定/);
assert.doesNotMatch(settingView, /未連線|盤口已同步/);
assert.match(settingView, /<button type="button">下載本筆診斷檔<\/button>/);
assert.ok(settingView.includes('/api/reader/diagnostics?reportId=' + settingReport.reportId));
const legacyView = renderReport(clean);
assert.match(legacyView, /分頁 1，未連線 0/); assert.doesNotMatch(legacyView, /自動同步已/);
const manualView = renderReport(requests[0].body);
const staleRow = { state: 'error', errorCode: 'stale-nba-source-update', sourceRecovery: 'NO_RECEIPT' };
const recoveryView = league => renderReport({ ...clean, leagues: { [league]: staleRow } });
assert.match(recoveryView('NBA'), /沒有可用的同步紀錄.*修復讀取.*立即同步一次/);
assert.doesNotMatch(recoveryView('EPL'), /沒有可用的同步紀錄|修復讀取/);
const emptyNba = { state: 'disconnected', rawGameCount: 0, marketCount: 0 };
const interrupted = renderReport({ ...clean, readerVersion: '2.1.90', silentTabCount: 1, leagues: { NBA: emptyNba } });
assert.match(interrupted, /NBA｜未讀到場次.*無法確認是否為 NBA 分頁.*覆蓋原資料夾/);
const retry = renderReport({ ...clean, readerVersion: '2.1.95',
  leagues: { NBA: { ...emptyNba, state:'missing', sourceRecovery:'RETRY_REQUESTED' } } });
assert.match(retry, /Reader 已再次要求重整，等待新盤確認/);
assert.doesNotMatch(retry, /覆蓋原資料夾|已恢復同步/);
for (const league of ['EPL','UCL']) {
  const other = league === 'EPL' ? 'UCL' : 'EPL';
  const soccer = { ...emptyNba, recoveryLeague: league, sourceRecovery:'WAITING' };
  const checkSoccer = (row, extra = {}) => sanitizeDiagnosticReport(sanitizeDiagnosticReport({
    ...makeReport(), autoEnabled:true, syncTrigger:'alarm', ...extra,
    leagues: { [league]:row, [other]:row, NBA:row, MLB:row },
  }));
  for (const state of ['missing','disconnected']) for (const [sourceRecovery, message] of [
    ['WAITING', /原分頁尚未取得新盤/], ['RELOAD_PENDING', /等待回應/], ['REQUESTED', /已要求重整/],
    ['RETRY_REQUESTED', /已要求再次重整/], ['RETRY_EXHAUSTED', /自動重試上限/],
    ['PROTECTED', /是否閒置/], ['UNCONFIRMED', /無法確認原分頁/], ['FAILED', /自動重整失敗/],
  ]) {
    const report = checkSoccer({ ...soccer, state, sourceRecovery });
    assert.equal(report.leagues[league].sourceRecovery, sourceRecovery);
    assert.equal(report.leagues[league].recoveryLeague, league);
    for (const id of [other,'NBA','MLB']) {
      assert.equal(report.leagues[id].sourceRecovery, undefined);
      assert.equal(report.leagues[id].recoveryLeague, undefined);
    }
    const view = renderReport({ ...report, leagues: { [league]:report.leagues[league] } });
    assert.ok(view.includes(league + '｜未讀到場次'));
    assert.match(view, message);
    assert.doesNotMatch(view, /已恢復同步|盤口已同步|莊家未開盤/);
  }
  for (const patch of [{state:'idle'},{state:'synced'},{state:'error'},{errorCode:'TIMEOUT'},
    {rawGameCount:undefined},{marketCount:-1},{rawGameCount:1},{marketCount:2},
    {boards:[{parsedGameCount:2}]},{recoveryLeague:undefined},{recoveryLeague:poison},
    {sourceRecovery:poison},{sourceRecovery:'VERSION_MISMATCH'},{sourceRecovery:'PROTECTED_RECENT'}]) {
    const report = checkSoccer({ ...soccer, ...patch });
    assert.equal(report.leagues[league].sourceRecovery, undefined);
    assert.equal(report.leagues[league].recoveryLeague, undefined);
    assert.ok(!JSON.stringify(report).includes(poison));
  }
  for (const patch of [{autoEnabled:false},{exceptionCode:'TIMEOUT'}])
    assert.equal(checkSoccer(soccer, patch).leagues[league].sourceRecovery, undefined);
  const stale = {state:'error', errorCode:'stale-soccer-source-update', sourceRecovery:'PROTECTED_FIELD'};
  assert.match(renderReport({ ...clean, leagues:{[league]:stale} }), /足球原盤超過 3 分鐘.*輸入欄位/);
  assert.equal(checkSoccer({ ...stale, sourceRecovery:'RETRY_REQUESTED' }).leagues[league].sourceRecovery, undefined);
}
console.log('PASS EPL/UCL silent-source recovery diagnostics, strict counts, league binding and display');
assert.match(manualView, /自動同步已開啟/); assert.match(manualView, /Reader 視窗要求同步/);
console.log('Automatic Reader diagnostics: redaction, rejection-to-report, no market bypass, offline/restart retry, bounded queue, receipts, idempotency and league/device isolation PASS');
