import { readFileSync as readNbaRecoverySource } from 'node:fs';
import { installArchiveWorkerFixture } from './reader-archive-receipt-fixture.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash, webcrypto } from 'node:crypto';
import vm from 'node:vm';
import { canonicalReaderPayload, readerMarketProperties } from '../reader/parser.js';
import { readerPayloadsByDate, shouldSkipSuccessfulPayload } from '../reader/board-selector.js';
import { readerSaveReceiptFixture } from './reader-save-receipt-fixture.mjs';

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
  const chrome = { runtime: { onInstalled: event, onStartup: event, onMessage: event }, alarms: { onAlarm: event },
    tabs: { onUpdated: event, query: async () => [{ id: 1 }] },
    storage: { local: { get: async () => structuredClone(state),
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
    selectAuthoritativeSoccerBoards: items => ({ ok: true, selections: [{ selected: selected(items),
      sourceScopes: [...new Set(items[0].parsed.games.map(game => game.boardDate))]
        .map(boardDate => ({ boardDate, periodsCovered: ['FT'] })) }] }),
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
