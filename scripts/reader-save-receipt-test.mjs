import { readFileSync as readNbaRecoverySource } from 'node:fs';
import { installArchiveWorkerFixture } from './reader-archive-receipt-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { canonicalReaderPayload, readerMarketProperties } from '../reader/parser.js';
import { readerPayloadsByDate, selectAuthoritativeBoard, shouldSkipSuccessfulPayload } from '../reader/board-selector.js';
import { readerSaveReceiptFixture } from './reader-save-receipt-fixture.mjs';
import { assertNbaReaderMonotonic } from '../lib/nba/reader.js';

// Exercise the actual worker's receipt boundary and upload loop. DOM parsing
// and source selection have their own real-DOM regressions; only those inputs
// and HTTP persistence responses are synthetic here. No Production requests.
const source = readFileSync('reader/background.js', 'utf8').replace(/^import .*?;\n/gm, line => line.includes('./nba-conflict-recovery.js') ? readNbaRecoverySource('reader/nba-conflict-recovery.js', 'utf8').replace(/^export /gm, '') + '\n' : '');
const leagues = ['MLB', 'NPB', 'KBO', 'CPBL', 'NBA', 'NHL', 'EPL', 'UCL'];
let clock = Date.parse('2026-10-27T00:00:00.000Z');
const at = new Date(clock).toISOString();
const poison = 'private-cookie-and-password';
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const plain = value => JSON.parse(JSON.stringify(value));
const digest = payload => createHash('sha256').update(canonicalReaderPayload(payload)).digest('hex');
function board(league, dates = ['2026-10-27']) {
  return { league, boardDate: dates[0], observedAt: at, sourceHost: 'tai888.in', games: dates.map(boardDate => ({
    boardDate, boardTime: '20:00', awayCode: 'AAA', homeCode: 'BBB', marketStatus: 'open',
    fullTotal: { line: '3+50', overWater: 0.95, underWater: 0.95 },
    ...(league === 'EPL' || league === 'UCL' ? { periodsCovered: ['FT'], periodStates: { FT: 'open' }, markets: [
      { period: 'FT', kind: 'TOTAL', line: '3+50', overWater: 0.95, underWater: 0.95 },
    ] } : {}),
  })) };
}
function harness(payload, respond = input => readerSaveReceiptFixture(input), { scanFrames = false } = {}) {
  const event = { addListener() {} }, uploads = [];
  const state = { deviceId: 'receipt-worker-fixture', readerToken: 'synthetic-receipt-token' };
  const candidate = { parsed: payload, capture: { tables: [], diagnostics: {} } };
  const selected = items => ({ candidate: items[0], pageActivityAt: at,
    expectedGameCount: items[0].parsed.games.length, detectedGameCount: items[0].parsed.games.length });
  const onMessage = { addListener(listener) { this.listener = listener; } };
  const chrome = { runtime: { onInstalled: event, onStartup: event, onMessage }, alarms: { onAlarm: event },
    tabs: { onUpdated: event, query: async () => [{ id: 1 }] },
    storage: { local: { get: async () => structuredClone(state), remove: async key => { delete state[key]; },
      set: async values => Object.assign(state, structuredClone(values)) } } };
  const worker = vm.createContext({ chrome, Date: Clock, crypto: webcrypto, URL, TextEncoder,
    AbortController, setTimeout, clearTimeout, queueMicrotask, canonicalReaderPayload, readerMarketProperties,
    readerPayloadsByDate, shouldSkipSuccessfulPayload,
    nhlReaderEvidencePayload: input => input,
    selectAuthoritativeBoard: (items, { league }) => ({ ok: true, selected: selected(items),
      ...(league === 'NBA' ? { selections: [...new Set(items[0].parsed.games.map(game => game.boardDate))]
        .map(boardDate => ({ selected: selected([{ ...items[0], parsed: { ...items[0].parsed, boardDate,
          games: items[0].parsed.games.filter(game => game.boardDate === boardDate) } }]) })) } : {}),
    }),
    selectAuthoritativeSoccerBoards: items => {
      // Mirror the real selector's successful result, including the peer
      // checks that precede the receipt boundary exercised by this harness.
      const sourceScopes = [...new Set(items[0].parsed.games.map(game => game.boardDate))]
        .map(boardDate => ({ boardDate, periodsCovered: ['FT'] }));
      const row = { ...selected(items), ok: true, issues: [] };
      return { ok: true, assessed: [row], selections: [{ selected: row, sourceScopes }],
        scopeSelections: sourceScopes.map(({ boardDate }) => ({ boardDate, period: 'FT', authorityTabId: 1 })) };
    },
    testScan: { candidates: [candidate], sections: [], emptyCaptures: [], silentTabIds: [] },
    fetch: async (url, options) => {
      const input = JSON.parse(options.body); uploads.push({ url, input });
      return { ok: true, status: 200, text: async () => JSON.stringify(await respond(input)) };
    } });
  installArchiveWorkerFixture(worker);
  vm.runInContext(source, worker);
  if (!scanFrames) vm.runInContext('collectCandidates = async () => testScan', worker);
  return { state, uploads, worker, candidate, run: reason => vm.runInContext(`performSync('${reason}')`, worker) };
}
function confirm(data, payload) {
  const { worker } = harness(payload);
  Object.assign(worker, { receiptInput: data, receiptPayload: payload, receiptHash: digest(payload) });
  return plain(vm.runInContext('confirmedReaderSaveReceipt(receiptInput, receiptPayload, receiptHash)', worker));
}
for (const league of leagues) {
  const payload = board(league), valid = readerSaveReceiptFixture(payload, { password: poison });
  const receipt = confirm(valid, payload);
  assert.equal(receipt.status, 'CONFIRMED'); assert.equal(receipt.league, league);
  assert.equal(receipt.boardDate, payload.boardDate); assert.equal(receipt.payloadHash, digest(payload));
  assert.equal(JSON.stringify(receipt).includes(poison), false, 'save receipts retain only allowlisted evidence');
  for (const changed of [{ ok: true }, { ...valid, league: league === 'NBA' ? 'MLB' : 'NBA' },
    { ...valid, boardDate: '2026-10-28' }, { ...valid, durable: false }, { ...valid, persisted: false }]) {
    assert.throws(() => confirm(changed, payload), error => error.code === 'INVALID_RESPONSE');
  }
  if (['MLB', 'NPB', 'KBO', 'CPBL', 'NBA'].includes(league)) {
    for (const changed of [
      { ...valid, allRequiredWritesSucceeded: false }, { ...valid, historyTracking: undefined },
      ...[{ configured: false }, { checked: '1' }, { inserted: -1 }, { failed: 1 }, { unchanged: 1 }]
        .map(fields => ({ ...valid, historyTracking: { ...valid.historyTracking, ...fields } })),
    ]) assert.throws(() => confirm(changed, payload), error => error.code === 'INVALID_RESPONSE');
    assert.equal(confirm({ ...valid, historyTracking: { configured: true, checked: 0, inserted: 0, unchanged: 0, failed: 0 } }, payload)
      .historyTracking.checked, 0, 'an acknowledged locked-only capture is not invented as a saved quote');
  } else {
    for (const fields of [{ revision: 'broken' }, { observedAt: '2026-10-26T23:59:59.000Z' },
      ...(league === 'NHL' ? [] : [{ observationId: 'b'.repeat(64) }, { receivedAt: null }, { firstFetchedAt: null }, { timeEvidence: 'UNKNOWN' }]),
    ]) assert.throws(() => confirm({ ...valid, ...fields }, payload), error => error.code === 'INVALID_RESPONSE');
  }
  // An HTTP 200/ok:true lacking a persistence receipt is a failed sync. The
  // next alarm must re-upload it instead of throttling it as a success.
  let complete = false;
  const flow = harness(board(league), input => complete ? readerSaveReceiptFixture(input, { password: poison }) : { ok: true });
  assert.equal((await flow.run('manual')).ok, false, league);
  assert.deepEqual(flow.state.lastSuccessfulPayloadHashes, {}); assert.deepEqual(flow.state.lastSuccessfulSyncAts, {});
  assert.equal(flow.state.readerStatuses[league].dateErrors[0].diagnosticCode, 'INVALID_RESPONSE');
  complete = true; flow.uploads.length = 0;
  assert.equal((await flow.run('alarm')).ok, true, league); assert.equal(flow.uploads.length, 1);
  assert.equal(flow.state.readerStatuses[league].dateStatuses[0].saveReceipt.status, 'CONFIRMED');
  assert.equal(JSON.stringify(flow.state.readerStatuses[league].dateStatuses).includes(poison), false);
  flow.uploads.length = 0; await flow.run('alarm'); assert.equal(flow.uploads.length, 0, 'confirmed same-state receipt preserves heartbeat throttle');
  delete flow.state.readerStatuses[league].dateStatuses[0].saveReceipt;
  await flow.run('alarm'); assert.equal(flow.uploads.length, 1, 'legacy success markers require a persistence revalidation');
}

const nba = board('NBA'), nbaResponse = readerSaveReceiptFixture(nba);
const captureReceipt = { configured: true, persisted: true, receiptId: 'c'.repeat(64),
  sourceObservedAt: at, pageActivityAt: at, receivedAt: at, persistedAt: at,
  gameCount: 1, coverageComplete: false, closingLineVerified: false, password: poison };
const withCapture = confirm({ ...nbaResponse, historyTracking: { ...nbaResponse.historyTracking, captureReceipt } }, nba);
assert.equal(withCapture.historyTracking.captureReceipt.receiptId, captureReceipt.receiptId);
assert.equal(JSON.stringify(withCapture).includes(poison), false);
assert.equal(withCapture.historyTracking.captureReceipt.closingLineVerified, false);
const invalidOptional = confirm({ ...nbaResponse, historyTracking: { ...nbaResponse.historyTracking,
  captureReceipt: { ...captureReceipt, receiptId: poison } } }, nba);
assert.equal(Object.hasOwn(invalidOptional.historyTracking, 'captureReceipt'), false);

let tomorrowSaved = false;
const partial = harness(board('NBA', ['2026-10-27', '2026-10-28']), input =>
  input.boardDate === '2026-10-28' && !tomorrowSaved ? { ok: true } : readerSaveReceiptFixture(input));
await partial.run('manual');
assert.equal(partial.state.readerStatuses.NBA.ok, false); assert.equal(partial.state.readerStatuses.NBA.dateStatuses.length, 1);
assert.deepEqual(Object.keys(partial.state.lastSuccessfulSyncAts), ['NBA:2026-10-27']);
tomorrowSaved = true; partial.uploads.length = 0; await partial.run('alarm');
assert.deepEqual(partial.uploads.map(row => row.input.boardDate), ['2026-10-28'], 'retry only the unconfirmed date');
assert.equal(partial.state.readerStatuses.NBA.ok, true); assert.equal(partial.state.readerStatuses.NBA.dateStatuses.length, 2);
const oldHashes = structuredClone(partial.state.lastSuccessfulPayloadHashes), oldTimes = structuredClone(partial.state.lastSuccessfulSyncAts);
partial.candidate.parsed.games[1].fullTotal.line = '4平'; tomorrowSaved = false;
await partial.run('alarm');
assert.equal(partial.state.readerStatuses.NBA.ok, false);
assert.deepEqual(partial.state.lastSuccessfulPayloadHashes, oldHashes, 'a failed new-price receipt preserves earlier success hashes');
assert.deepEqual(partial.state.lastSuccessfulSyncAts, oldTimes, 'a failed receipt never refreshes success times');

// Use short real deadlines around a permanently unresponsive frame or HTTP
// body. The outer guard also fails the test on the old, unbounded worker.
async function runSync(flow, reason) {
  let guard;
  try {
    return await Promise.race([vm.runInContext(`syncNow('${reason}')`, flow.worker),
      new Promise((_, reject) => { guard = setTimeout(() => reject(new Error('Worker sync stalled')), 2000); })]);
  } finally { clearTimeout(guard); }
}
const stalledBody = harness(board('UCL'));
stalledBody.worker.testScan.candidates.push({ parsed: board('NBA'), capture: { tables: [], diagnostics: {} } });
const successfulFetch = stalledBody.worker.fetch;
stalledBody.worker.setTimeout = callback => setTimeout(callback, 15);
stalledBody.worker.fetch = async (url, options) => {
  if (!url.endsWith('/api/nba/reader')) return successfulFetch(url, options);
  // Headers have arrived. The body, like a real fetch body, remains pending
  // until its request signal is aborted.
  return { ok: true, status: 200, text: () => new Promise((_, reject) =>
    options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })) };
};
assert.equal((await runSync(stalledBody, 'manual')).ok, true);
assert.equal(stalledBody.state.readerStatuses.NBA.diagnosticCode, 'TIMEOUT');
assert.equal(stalledBody.state.readerStatuses.UCL.dateStatuses[0].saveReceipt.status, 'CONFIRMED');
stalledBody.worker.fetch = successfulFetch;
await runSync(stalledBody, 'alarm');
assert.equal(stalledBody.state.readerStatuses.NBA.dateStatuses[0].saveReceipt.status, 'CONFIRMED');

const silentFrame = harness(board('UCL'), undefined, { scanFrames: true });
silentFrame.worker.setTimeout = callback => setTimeout(callback, 15);
const requested = [], reloads = [];
silentFrame.worker.chrome.webNavigation = { getAllFrames: async () => [{ frameId: 0 }] };
silentFrame.worker.chrome.tabs.query = async () => [{ id: 1 }, { id: 2 }];
silentFrame.worker.chrome.tabs.reload = async id => reloads.push(id);
const version = JSON.parse(readFileSync('reader/manifest.json', 'utf8')).version;
silentFrame.worker.chrome.tabs.sendMessage = (id, message) => {
  requested.push([id, message.type]);
  if (id === 1) return new Promise(() => {});
  return Promise.resolve({ ok: true, capture: { readerVersion: version, seenCaptureVersion: 'READER-SEEN-CAPTURE-v1',
    captures: [{ league: 'UCL', observedAt: at, tables: [{ rows: [] }] }] } });
};
silentFrame.worker.parseTai888Capture = () => board('UCL');
assert.equal((await runSync(silentFrame, 'manual')).ok, true);
assert.deepEqual(reloads, [1], 'only the silent tab gets manual recovery');
assert.ok(requested.some(([id, type]) => id === 1 && type === 'TAI888_READER_RECOVER'));
assert.equal(silentFrame.state.readerStatuses.UCL.dateStatuses[0].saveReceipt.status, 'CONFIRMED');
await runSync(silentFrame, 'alarm');
assert.deepEqual(reloads, [1], 'an alarm does not repeatedly reload a silent tab');
console.log('PASS actual Reader worker: eight-league durable receipt contracts, strict counts and identity/time binding, sanitized capture evidence, failed/missing-ack retries, legacy revalidation and isolated date/price heartbeat markers; Production NOT VERIFIED');

// A verified live save is the only way to arm repair for a background tab.
const sourceTab = { id: 17, url: 'https://tai888.in/board?private=fixture', active: false, status: 'complete' };
const sourceFrames = [{ frameId: 0, documentId: 'source-top', url: sourceTab.url },
  { frameId: 7, parentFrameId: 0, documentId: 'source-odds', url: 'https://odds.tai888.in/board' }];
function nbaDocumentWorker({ mixed = false, confirmed = true } = {}) {
  const flow = harness(board('NBA'), confirmed ? undefined : () => ({ ok: true }), { scanFrames: true });
  const env = { mode: 'NBA', tab: { ...sourceTab }, frames: structuredClone(sourceFrames), reloaded: [], session: {} };
  const { worker } = flow;
  Object.assign(worker.chrome.tabs, {
    query: async () => [env.tab],
    get: async () => ({ ...env.tab, ...env.atLastCheck }),
    reload: async id => env.reloaded.push(id),
    sendMessage: async (_id, message, target) => {
      if (message.type !== 'TAI888_CAPTURE_BASEBALL_TABLE' || env.mode === 'silent') return null;
      const league = target.documentId === 'source-odds' ? env.mode : mixed ? 'UCL' : null;
      const captures = league ? [{ league, observedAt: at, tables: [{ rows: [] }] }] : [];
      return { ok: true, capture: { readerVersion: version, captures, seenCaptureVersion: 'READER-SEEN-CAPTURE-v1' } };
    },
  });
  worker.chrome.webNavigation = { getAllFrames: async () => structuredClone(env.frames) };
  worker.chrome.storage.session = { get: async () => structuredClone(env.session),
    set: async values => Object.assign(env.session, structuredClone(values)), remove: async key => { delete env.session[key]; } };
  worker.parseTai888Capture = capture => board(capture.league);
  return { ...flow, env };
}
const recoveryKey = 'nbaDocumentRecoveryV1';
const tick = async (flow, ms = 91_000) => { clock += ms; return runSync(flow, 'alarm'); };
const nbaRepair = nbaDocumentWorker();
await tick(nbaRepair, 0);
assert.equal(nbaRepair.state.readerStatuses.NBA.dateStatuses[0].saveReceipt.status, 'CONFIRMED');
assert.match(nbaRepair.env.session[recoveryKey].key, /^[a-f0-9]{64}$/);
assert.ok(!JSON.stringify(nbaRepair.env.session).includes('private='));
nbaRepair.env.mode = 'silent';
await tick(nbaRepair, 1000);
await tick(nbaRepair, 1000);
assert.deepEqual(nbaRepair.env.reloaded, []);
await tick(nbaRepair);
await tick(nbaRepair);
assert.deepEqual(nbaRepair.env.reloaded, [sourceTab.id], 'one reload of the previously confirmed document across repeated misses');
const restoredWorker = nbaDocumentWorker();
Object.assign(restoredWorker.env.session, structuredClone(nbaRepair.env.session));
restoredWorker.env.mode = 'silent';
await tick(restoredWorker);
assert.deepEqual(restoredWorker.env.reloaded, [], 'service worker restart cannot rearm a reserved reload');
for (const variant of ['mixed', 'failed', 'active', 'loading', 'navigating', 'discarded', 'url', 'document', 'tab', 'expired', 'changedAtRefresh', 'otherLeague']) {
  const flow = nbaDocumentWorker({ mixed: variant === 'mixed', confirmed: variant !== 'failed' });
  await tick(flow, 0);
  if (['mixed', 'failed'].includes(variant)) assert.equal(flow.env.session[recoveryKey], undefined);
  else assert.ok(flow.env.session[recoveryKey]?.key, variant);
  const { tab, frames } = flow.env;
  if (variant === 'otherLeague') { flow.env.mode = 'UCL'; await tick(flow); }
  flow.env.mode = 'silent'; await tick(flow, 1000);
  if (variant === 'active') tab.active = true;
  if (variant === 'loading') tab.status = 'loading';
  if (variant === 'navigating') tab.pendingUrl = tab.url + '/pending';
  if (variant === 'discarded') tab.discarded = true;
  if (variant === 'url') tab.url += '#another-board';
  if (variant === 'document') frames[1].documentId = 'replaced';
  if (variant === 'tab') tab.id++;
  if (variant === 'changedAtRefresh') flow.env.atLastCheck = { active: true };
  await tick(flow, variant === 'expired' ? 31 * 60_000 : 91_000);
  assert.deepEqual(flow.env.reloaded, [], variant);
}
console.log('PASS background NBA source recovery, persisted one-shot, receipt/document/URL/tab/age/active/mixed-league guards');

// Reproduces an active source with a healthy listener and no first-half
// prices. An ordinary sync must never trigger a refresh of such a tab.
function fullOnlyWorker(variant) {
  const flow = nbaDocumentWorker({ mixed: variant === 'mixed', confirmed: variant !== 'failed' });
  flow.env.tab.active = true;
  flow.worker.parseTai888Capture = capture => {
    const result = board(capture.league);
    if (capture.league !== 'NBA') return result;
    const game = result.games[0];
    game.fullRunline = { line: '1.5', favorite: 'home', homeWater: 0.95, awayWater: 0.95 };
    game.marketStates = { fullRunline: 'AVAILABLE', fullTotal: 'AVAILABLE',
      firstHalfRunline: 'UNAVAILABLE', firstHalfTotal: 'UNAVAILABLE' };
    if (variant === 'blocked') game.marketStates.firstHalfTotal = 'BLOCKED';
    if (variant === 'quoted') { game.firstHalfTotal = game.fullTotal; game.marketStates.firstHalfTotal = 'AVAILABLE'; }
    return result;
  };
  return flow;
}
for (const variant of ['manual', 'quoted', 'blocked', 'mixed', 'failed', 'newDocument', 'inactive', 'changedWhileReading', 'expired']) {
  const flow = fullOnlyWorker(variant);
  await tick(flow);
  await tick(flow);
  assert.deepEqual(flow.env.reloaded, [], variant);
  if (variant === 'manual') {
    const local = flow.state.readerStatuses.NBA.localDiagnostic;
    assert.deepEqual([local.firstHalfRunlineCount, local.firstHalfTotalCount, local.halfBlockedCount], [0, 0, 0]);
  }
  if (variant === 'newDocument') flow.env.frames[1].documentId = 'replaced';
  if (variant === 'inactive') flow.env.tab.active = false;
  if (variant === 'expired') clock += 31 * 60_000;
  if (variant === 'changedWhileReading') {
    let calls = 0;
    flow.worker.chrome.webNavigation.getAllFrames = async () => ++calls === 1 ? flow.env.frames : [];
  }
  vm.runInContext("syncNow = async () => ({ ok: true, simulatedRescan: true })", flow.worker);
  const result = await vm.runInContext('repairReader()', flow.worker);
  if (variant === 'manual') {
    assert.equal(result.ok, true);
    await vm.runInContext('repairReader()', flow.worker);
  }
  assert.deepEqual(flow.env.reloaded, variant === 'manual' ? [sourceTab.id] : [], variant);
}
console.log('PASS explicit half-market repair on one verified NBA document and all negative controls');

// A second NBA document can outlive the one that supplied the saved board.
// Exercise the real selector, HTTP failure handling and popup handler together.
clock = Date.parse('2026-12-24T15:38:10.000Z');
function activeNbaWorker({ mixed = false } = {}) {
  const flow = nbaDocumentWorker({ mixed });
  const { env, worker } = flow;
  env.tab.active = true;
  env.tab.windowId = 8;
  worker.chrome.runtime.id = 'receipt-test';
  worker.chrome.runtime.getURL = path => `chrome-extension://receipt-test/${path}`;
  env.sourceTime = new Date(clock - 60_000).toISOString();
  env.boardDate = '2026-12-26';
  worker.selectAuthoritativeBoard = selectAuthoritativeBoard;
  const sendMessage = worker.chrome.tabs.sendMessage;
  worker.chrome.tabs.sendMessage = async (...args) => {
    const answer = await sendMessage(...args);
    for (const capture of answer?.capture?.captures || []) {
      if (capture.league !== 'NBA') continue;
      Object.assign(capture, { sourceHost: 'tai888.in', observedAt: new Date(clock).toISOString(),
        nbaSourceUpdatedAt: env.sourceTime, nbaSourceUpdateKind: 'DOCUMENT_LOAD',
        diagnostics: { expectedGameCount: 1, gameCount: 1, conflictingGameKeys: env.conflict ? ['conflict'] : [] } });
    }
    return answer;
  };
  worker.parseTai888Capture = capture => {
    const result = board(capture.league, [env.boardDate]);
    result.observedAt = capture.observedAt;
    if (capture.league === 'NBA') {
      const game = result.games[0];
      game.fullRunline = { line: '1.5', lineSide: 'home', homeWater: 0.95, awayWater: 0.95 };
      if (env.half) game.firstHalfTotal = { ...game.fullTotal, line: '110平' };
      game.marketStates = { fullRunline: 'AVAILABLE', fullTotal: 'AVAILABLE', firstHalfRunline: 'UNAVAILABLE',
        firstHalfTotal: env.half ? 'AVAILABLE' : 'UNAVAILABLE' };
    }
    return result;
  };
  const fetch = worker.fetch;
  worker.fetch = async (url, options) => {
    if (!env.reject || !url.endsWith('/api/nba/reader')) return fetch(url, options);
    return { ok: false, status: 409, text: async () => JSON.stringify({ ok: false, code: env.reject }) };
  };
  flow.repair = (id = env.tab.id) => new Promise(resolve => {
    const request = { type: 'REPAIR_READER', target: { id, windowId: env.tab.windowId } };
    const sender = { id: worker.chrome.runtime.id, url: worker.chrome.runtime.getURL('popup.html') };
    assert.equal(worker.chrome.runtime.onMessage.listener(request, sender, resolve), true);
  });
  return flow;
}
for (const variant of ['missing', 'old', 'otherDocument', 'mixed', 'conflict', 'navigation', 'inactive']) {
  const flow = activeNbaWorker({ mixed: variant === 'mixed' });
  const { env } = flow;
  let priorReceipt;
  if (variant === 'old' || variant === 'otherDocument') {
    await tick(flow, 0);
    priorReceipt = structuredClone(env.session[recoveryKey]);
    assert.ok(priorReceipt?.key);
    if (variant === 'old') priorReceipt.confirmedAt -= 31 * 60_000;
    else priorReceipt.key = '0'.repeat(64);
  }
  env.sourceTime = new Date(clock - 181_000).toISOString();
  env.conflict = variant === 'conflict';
  await tick(flow, 0);
  assert.equal(flow.state.readerStatuses.NBA.ok, false);
  assert.deepEqual(env.reloaded, [], 'an alarm must not reload the active tab');
  if (priorReceipt) env.session[recoveryKey] = priorReceipt;
  if (variant === 'navigation') {
    let reads = 0;
    flow.worker.chrome.webNavigation.getAllFrames = async () => ++reads === 1 ? env.frames : [env.frames[0]];
  }
  if (variant === 'inactive') env.tab.active = false;
  await flow.repair();
  await flow.repair();
  const allowed = ['missing', 'old', 'otherDocument'].includes(variant);
  assert.deepEqual(env.reloaded, allowed ? [sourceTab.id] : [], variant);
  assert.equal(flow.state.readerStatuses.NBA.ok, false, 'a refresh request is not a saved board');
  if (variant === 'missing') {
    assert.equal(flow.uploads.length, 0, 'an expired source cannot reach live ingestion');
    env.sourceTime = new Date(clock).toISOString();
    await tick(flow, 1000);
    assert.equal(flow.state.readerStatuses.NBA.ok, true);
    assert.equal(flow.uploads.length, 1);
    assert.equal(flow.uploads[0].input.nbaSourceUpdatedAt, env.sourceTime);
    assert.equal(flow.uploads[0].input.boardDate, env.boardDate);
  }
}
{
  const flow = activeNbaWorker();
  await tick(flow, 0);
  assert.equal(flow.state.readerStatuses.NBA.ok, true);
  flow.env.conflict = true;
  await tick(flow, 0);
  assert.equal(flow.state.readerStatuses.NBA.diagnosticCode, 'conflicting-duplicate-rows');
  await flow.repair();
  assert.deepEqual(flow.env.reloaded, [], 'a prior full-only receipt cannot authorize repair of conflicting rows');
}
for (const variant of ['replay', 'newSourceTime', 'otherDate', 'otherDocument', 'accepted', 'unrelated409']) {
  const flow = activeNbaWorker();
  const { env } = flow;
  env.half = true;
  env.reject = variant === 'unrelated409' ? 'NBA_READER_PARSE_CONFLICT' : 'NBA_READER_REPLAY';
  await tick(flow, 0);
  assert.equal(flow.state.readerStatuses.NBA.ok, false);
  assert.deepEqual(env.reloaded, []);
  if (variant !== 'unrelated409') assert.equal(flow.state.readerStatuses.NBA.diagnosticCode, env.reject);
  if (variant === 'newSourceTime') env.sourceTime = new Date(clock).toISOString();
  if (variant === 'otherDate') env.boardDate = '2026-12-27';
  if (variant === 'otherDocument') env.frames[0].documentId = 'different-page';
  if (variant === 'accepted') {
    env.reject = null;
    await tick(flow, 0);
    assert.equal(flow.state.readerStatuses.NBA.ok, true);
  }
  await flow.repair();
  assert.deepEqual(env.reloaded, variant === 'replay' ? [sourceTab.id] : [], variant);
}
// The later scan on Dec 24 read identical Dec 26 quotes from an older tab.
// Have the server's actual monotonicity gate decide which requests to accept.
{
  const flow = activeNbaWorker();
  const { env, worker } = flow;
  const fetch = worker.fetch;
  let saved;
  worker.fetch = async (url, options) => {
    if (!url.endsWith('/api/nba/reader')) return fetch(url, options);
    const payload = JSON.parse(options.body);
    const next = { ...payload, clientPayloadHash: payload.payloadHash };
    try { assertNbaReaderMonotonic(saved, next); }
    catch (error) {
      return { ok: false, status: error.status, text: async () => JSON.stringify({ ok: false, code: error.code }) };
    }
    saved = next;
    return fetch(url, options);
  };
  clock = Date.parse('2026-12-24T15:36:51.448Z');
  env.sourceTime = '2026-12-24T15:36:39.374Z';
  await runSync(flow, 'manual');
  assert.equal(saved.boardDate, '2026-12-26');
  const original = saved;
  env.frames[0].documentId = 'older-top';
  env.sourceTime = '2026-12-24T15:36:27.600Z';
  clock = Date.parse('2026-12-24T15:38:09.436Z');
  await runSync(flow, 'manual');
  assert.equal(flow.state.readerStatuses.NBA.diagnosticCode, 'NBA_READER_REPLAY');
  assert.equal(saved, original);
  await flow.repair(env.tab.id + 1);
  assert.deepEqual(env.reloaded, [], 'a popup for another tab cannot trigger the repair');
  await flow.repair();
  assert.deepEqual(env.reloaded, [sourceTab.id]);
  assert.equal(saved, original);
  env.frames[0].documentId = 'refreshed-top';
  env.sourceTime = '2026-12-24T15:38:12.000Z';
  await tick(flow, 5000);
  assert.equal(flow.state.readerStatuses.NBA.ok, true);
  assert.equal(saved.boardDate, original.boardDate);
  assert.equal(saved.clientPayloadHash, original.clientPayloadHash);
  assert.equal(saved.nbaSourceUpdatedAt, env.sourceTime);
}
console.log('PASS explicit NBA repair for an expired or rejected source, with source, date, focus and live receipt guards');

// The selected tab in a dedicated Reader window stays active even when
// unattended. Every frame has to explicitly agree on the same document.
for (const variant of ['idle', 'interacting', 'unreachable', 'version', 'switched', 'changed', 'noReceipt', 'mixed', 'conflict']) {
  const flow = activeNbaWorker({ mixed: variant === 'mixed' });
  const { worker, env } = flow;
  const send = worker.chrome.tabs.sendMessage;
  const checked = new Set();
  worker.chrome.tabs.sendMessage = async (id, message, target) => {
    if (message.type !== 'TAI888_NBA_IDLE_CHECK') return send(id, message, target);
    assert.equal(id, sourceTab.id);
    checked.add(target.documentId);
    if (target.documentId === 'source-top') {
      if (variant === 'unreachable') throw Error('no answer');
      if (variant === 'version') return { ok: true, readerVersion: '2.1.80', unattended: true };
      if (variant === 'switched') env.atLastCheck = { active: false };
      if (variant === 'changed') env.frames[0].documentId = 'new-top';
      if (variant === 'interacting') return { ok: true, readerVersion: version, unattended: false };
    }
    return { ok: true, readerVersion: version, unattended: true };
  };
  if (variant !== 'noReceipt') await tick(flow, 0);
  env.sourceTime = new Date(clock - 181_000).toISOString();
  env.conflict = variant === 'conflict';
  flow.uploads.length = 0;
  await tick(flow, 0);
  assert.equal(flow.state.readerStatuses.NBA.ok, false, variant);
  assert.equal(flow.uploads.length, 0);
  assert.deepEqual(env.reloaded, variant === 'idle' ? [sourceTab.id] : [], variant);
  if (variant === 'idle') {
    assert.deepEqual([...checked].sort(), ['source-odds', 'source-top']);
    assert.equal(flow.state.readerStatuses.NBA.sourceRecovery, 'REQUESTED');
    await tick(flow, 1000);
    assert.deepEqual(env.reloaded, [sourceTab.id]);
    assert.equal(flow.state.readerStatuses.NBA.sourceRecovery, 'ATTEMPTED');
    assert.equal(flow.uploads.length, 0);
    env.frames[0].documentId = 'reloaded-top';
    env.sourceTime = new Date(clock).toISOString();
    await tick(flow, 1000);
    assert.equal(flow.state.readerStatuses.NBA.ok, true);
    assert.equal(flow.state.readerStatuses.NBA.sourceRecovery, undefined);
    assert.equal(flow.uploads.length, 1);
    assert.equal(flow.uploads[0].input.nbaSourceUpdatedAt, env.sourceTime);
  } else if (['interacting', 'unreachable', 'version'].includes(variant)) {
    assert.equal(flow.state.readerStatuses.NBA.sourceRecovery, 'PROTECTED');
    assert.equal(env.session[recoveryKey].attemptedAt, null);
  }
}
const { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } = await import('../reader/diagnostic-schema.js');
for (const code of ['PROTECTED', 'REQUESTED', 'FAILED', 'private-value']) {
  const row = { state: 'error', errorCode: 'stale-nba-source-update', sourceRecovery: code };
  const report = sanitizeDiagnosticReport({ schema: DIAGNOSTIC_SCHEMA, readerVersion: version,
    reportId: 'a4779c06-4c0b-4fe0-91e3-84307247f481', createdAt: at, leagues: { NBA: row, EPL: row } });
  assert.equal(report.leagues.NBA.sourceRecovery, code === 'private-value' ? undefined : code);
  assert.equal(report.leagues.EPL.sourceRecovery, undefined);
}
console.log('PASS selected NBA source: verified unattended document only, no stale upload, durable single attempt, diagnostic isolation and new receipt');

// Reproduce three ways to lose an NBA source after a confirmed upload. Keep the
// real worker's frame scan, selector, storage, API receipt and reload preflight.
{
  const captureType = 'TAI888_CAPTURE_BASEBALL_TABLE', idleType = 'TAI888_NBA_IDLE_CHECK';
  const topId = 'source-top', oddsId = 'source-odds';
  async function confirmedDocument(flow, frameId) {
    await tick(flow, 0);
    assert.equal(flow.state.readerStatuses.NBA.dateStatuses[0].saveReceipt.status, 'CONFIRMED');
    assert.equal(flow.env.session[recoveryKey]?.frameId, frameId, 'remember the exact frame that supplied the confirmed NBA board');
    assert.deepEqual(flow.env.reloaded, []);
    flow.uploads.length = 0;
  }
  async function checkMisses(flow, eligible, label) {
    await tick(flow, 1000);
    assert.deepEqual(flow.env.reloaded, [], label + ': the first missed capture must not reload');
    await tick(flow, 91_000);
    const expected = eligible ? [flow.env.tab.id] : [];
    assert.deepEqual(flow.env.reloaded, expected, label + ': the second capture after 91 seconds');
    await tick(flow, 91_000);
    assert.deepEqual(flow.env.reloaded, expected, label + ': no second reload of the same document');
    assert.ok(!flow.uploads.some(item => item.input.league === 'NBA'), label + ': a miss is not a fresh quote');
  }
  for (const variant of ['silent odds', 'child changed', 'another league', 'old child', 'old shell']) {
    const flow = activeNbaWorker();
    const { worker, env } = flow;
    env.tab.active = false;
    await confirmedDocument(flow, 7);
    const send = worker.chrome.tabs.sendMessage;
    if (variant === 'child changed') env.frames[1].documentId = 'replacement-odds';
    worker.chrome.tabs.sendMessage = async (id, message, target) => {
      if (message.type !== captureType) return null;
      const top = target.documentId === topId;
      if (!top && variant !== 'old child') return null;
      const answer = await send(id, message, target);
      answer.capture.frameEvidence = { rowModule: true, recordCount: 0 };
      if (variant === 'old child' && !top || variant === 'old shell' && top) answer.capture.readerVersion = '2.1.80';
      if (top && variant === 'another league') {
        answer.capture.captures = [{ league: 'MLB', observedAt: new Date(clock).toISOString(), tables: [{ rows: [] }] }];
      }
      return answer;
    };
    await checkMisses(flow, variant === 'silent odds', 'background NBA child / ' + variant);
  }

  // A pre-existing, silent blank frame is not the NBA board. A new or
  // visible child, a stale listener or a non-idle top still vetoes renewal.
  for (const variant of ['early', 'expired', 'visible', 'unknown visibility', 'changed blank', 'changed top', 'busy', 'old version']) {
    const flow = activeNbaWorker();
    const { worker, env } = flow;
    const early = variant === 'early';
    env.tab.active = !early;
    env.frames[1] = { frameId: 7, parentFrameId: 0, documentId: 'silent-blank', url: 'about:blank' };
    const send = worker.chrome.tabs.sendMessage;
    let checks = 0;
    worker.chrome.tabs.sendMessage = async (id, message, target) => {
      if (target?.documentId !== topId) return null;
      if (message.type === idleType) {
        checks++;
        return { ok: true, readerVersion: variant === 'old version' ? '2.1.80' : version,
          ...(variant === 'unknown visibility' ? {} : { noVisibleChild: variant !== 'visible' }),
          canRenewBackground: early, unattended: !early && variant !== 'busy' };
      }
      // Give the top-level document the original fixture's single NBA board.
      return send(id, message, { documentId: oddsId });
    };
    await confirmedDocument(flow, 0);
    if (variant === 'changed blank') env.frames[1].documentId = 'new-blank';
    if (variant === 'changed top') env.frames[0].documentId = 'new-top';
    await tick(flow, early ? 100_000 : 121_000);
    const eligible = early || variant === 'expired';
    assert.deepEqual(env.reloaded, eligible ? [env.tab.id] : [], 'standalone NBA with a silent blank / ' + variant);
    if (eligible) assert.ok(checks > 0, 'the top document must attest to child visibility and idleness');
    if (!early) assert.equal(flow.uploads.length, 0, 'an expired source must not be resubmitted');
    await tick(flow, 91_000);
    assert.deepEqual(env.reloaded, eligible ? [env.tab.id] : [], 'one verified renewal per document / ' + variant);
  }

  for (const variant of ['all idle', 'no idle reply', 'old idle listener', 'interacting']) {
    const flow = activeNbaWorker();
    const { worker, env } = flow;
    await confirmedDocument(flow, 7);
    const checked = new Set();
    worker.chrome.tabs.sendMessage = async (_id, message, target) => {
      if (message.type !== idleType) return null;
      const doc = target.documentId;
      checked.add(doc);
      if (doc === oddsId && variant === 'no idle reply') return null;
      return { ok: true, readerVersion: doc === oddsId && variant === 'old idle listener' ? '2.1.80' : version,
        unattended: doc !== oddsId || variant !== 'interacting' };
    };
    await checkMisses(flow, variant === 'all idle', 'selected NBA document without capture replies / ' + variant);
    if (variant === 'all idle') assert.deepEqual([...checked].sort(), [oddsId, topId]);
  }
}
console.log('PASS NBA worker recovery: silent odds under a responsive shell, pre-existing blank visibility, selected-tab idle consent, one shot and no stale quotes');

// Regression for a timed-out source followed by a Reader-requested reload,
// a new top-level document and repeated zero-game scans. A different URL,
// ambiguous redirect, user activity, lost commit or another sport vetoes it.
for (const variant of ['retry','recovered','focused','different','redirect','noCommit','busy','anotherTab','changed',
  'manualNav','discarded','activated','expired','badVersion','silentAfterRetry','newChild','disabled','mixed','loading']) {
  const flow=activeNbaWorker(), {worker,env}=flow;
  env.tab.active=false;
  env.frames.length=1;
  const scheduled=[];
  Object.assign(worker.chrome.alarms,{get:async()=>null,create:async(name,opts)=>scheduled.push([name,opts.when])});
  worker.chrome.webNavigation.onCommitted={};
  worker.chrome.tabs.onActivated={};
  const send=worker.chrome.tabs.sendMessage;
  let phase='normal';
  worker.chrome.tabs.sendMessage=async(id,m,t)=>{
    if(m.type==='TAI888_READER_PING' && variant==='busy')return {ok:true,readerVersion:version};
    if(m.type!=='TAI888_CAPTURE_BASEBALL_TABLE')return null;
    if(phase==='lost'){
      if(variant==='badVersion')return {ok:true,capture:{readerVersion:'2.1.90'}};
      if(variant==='mixed')return {ok:true,capture:{readerVersion:version,captures:[{league:'MLB',tables:[{rows:[]}]}]}};
      return null;
    }
    return send(id,m,{documentId:'source-odds'});
  };
  await tick(flow,0);
  assert.equal(env.session[recoveryKey].frameId,0);
  assert.ok(scheduled.some(([name,when])=>name==='tai888-reader-nba-check'&&when===clock+45_000));
  await tick(flow,121_000);
  assert.deepEqual(env.reloaded,[env.tab.id]);
  const watch='nbaReloadWatchV1';
  assert.ok(env.session[watch] && !JSON.stringify(env.session[watch]).includes('private='));
  env.frames[0].documentId='after-reload';
  worker.testCommit={frameId:0,tabId:env.tab.id,transitionType:'reload',transitionQualifiers:[],
    timeStamp:clock+200,documentId:'after-reload',url:env.tab.url};
  if(variant==='manualNav')worker.testCommit.transitionType='link';
  if(variant==='different')worker.testCommit.url+='#other';
  if(variant==='redirect')worker.testCommit.transitionQualifiers=['server_redirect'];
  if(variant==='anotherTab')worker.testCommit.tabId+=1;
  if(variant==='loading'){
    phase='lost';
    env.tab.status='loading';
    env.tab.pendingUrl=env.tab.url;
    await tick(flow,5_000);
    assert.ok(env.session[watch] && !env.session[watch].retryAt);
    assert.equal(env.reloaded.length,1);
    env.tab.status='complete';
    delete env.tab.pendingUrl;
  }
  if(variant!=='noCommit')await vm.runInContext('updateNbaWatch(testCommit,true)',worker);
  phase='lost';
  flow.uploads.length=0;
  await tick(flow,20_000);
  if(variant==='retry')assert.equal(flow.state.readerStatuses.NBA.sourceRecovery,'RELOAD_PENDING');
  assert.deepEqual(env.reloaded,[env.tab.id]);
  if(variant==='focused')env.tab.active=true;
  if(variant==='activated')await vm.runInContext('updateNbaWatch({tabId:testCommit.tabId})',worker);
  if(variant==='changed')env.frames[0].documentId='another-document';
  if(variant==='newChild')env.frames.push({...sourceFrames[1]});
  if(variant==='discarded')env.tab.discarded=true;
  if(variant==='disabled')flow.state.autoEnabled=false;
  if(variant==='recovered'){phase='normal';env.sourceTime=new Date(clock+90_000).toISOString();}
  await tick(flow,variant==='expired'?250_000:91_000);
  const retry=['retry','silentAfterRetry','loading'].includes(variant);
  assert.equal(env.reloaded.length,retry?2:1,variant);
  if(retry){
    assert.equal(flow.state.readerStatuses.NBA.sourceRecovery,'RETRY_REQUESTED');
    assert.equal(flow.uploads.length,0);
    env.frames[0].documentId='retry-document';
    if(variant==='retry'){phase='normal';env.sourceTime=new Date(clock+29_000).toISOString();}
    await tick(flow,30_000);
    if(variant==='silentAfterRetry'){
      await tick(flow,91_000);
      assert.equal(flow.state.readerStatuses.NBA.sourceRecovery,'RETRY_EXHAUSTED');
      assert.equal(flow.uploads.length,0);
    }
    assert.equal(env.reloaded.length,2);
  }
  if(variant==='recovered'||variant==='retry'){
    assert.equal(flow.state.readerStatuses.NBA.state,'synced');
    assert.equal(env.session[watch],undefined);
    assert.equal(flow.uploads.length,1);
    assert.equal(flow.uploads[0].input.nbaSourceUpdatedAt,env.sourceTime);
  }
}
console.log('PASS NBA reload navigation, alarm, 0 games, one retry, fresh receipt and 19 scope controls');
