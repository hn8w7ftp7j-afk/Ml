import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { transform } from 'next/dist/build/swc/index.js';
import { summarizeHighScoreBets } from '../lib/league-bet-status.js';
import { loadNbaUpcomingBoard } from '../lib/nba/analysis-ui-policy.js';
import { sameNbaAnalysisGame, nbaAnalysisMatchesGame } from '../lib/nba/analysis-job-display.js';
import { analyzeNbaPreseason } from '../lib/nba/preseason-model.js';
import { buildNbaShadowRanking, buildNbaShadowOrder, buildNbaBetReminder } from '../lib/nba/shadow-ranking.js';
import { nbaBetRevisionFields, readNbaBetRetries, storeNbaBetRetries, stageNbaBetRetry, clearNbaBetRetry } from '../lib/nba/manual-bet-retry.js';
import { nbaManualRecordStats } from '../lib/nba/manual-bet-stats.js';

// Exercise the actual provider and its effects without a DOM or real timers.
// Only React's scheduling surface, network, and browser events are simulated.
const compiled = await transform(fs.readFileSync(new URL('../app/nba/bet-records.js', import.meta.url), 'utf8'), {
  filename: 'app/nba/bet-records.js',
  module: { type: 'commonjs' },
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'automatic' } }, target: 'es2022' },
});

function visibleText(node) {
  if (Array.isArray(node)) return node.map(visibleText).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node?.props || node.props.hidden) return '';
  const children = node.props.children;
  if (node.type === 'details' && !node.props.open) {
    return visibleText([children].flat().find(child => child?.type === 'summary'));
  }
  return visibleText(children);
}

function evidenceProps(node) {
  if (Array.isArray(node)) return node.flatMap(evidenceProps);
  if (!node?.props) return [];
  return node.type === 'NbaBetAnalysisEvidence' ? [node.props] : evidenceProps(node.props.children);
}

function mount(initialProps, tabData = new Map()) {
  let cursor = 0, hooks = [], effects = [], dirty = false, tree, props = initialProps;
  const requests = [], intervals = new Map(), events = new Map();
  let nextTimer = 0;
  const sameDeps = (left, right) => left && right && left.length === right.length && left.every((value, index) => Object.is(value, right[index]));
  const react = {
    createContext: () => ({ Provider: 'Provider' }),
    useContext: () => tree.props.value,
    useState(initial) {
      const index = cursor++;
      if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], value => {
        const next = typeof value === 'function' ? value(hooks[index]) : value;
        if (!Object.is(next, hooks[index])) { hooks[index] = next; dirty = true; }
      }];
    },
    useRef(initial) { const index = cursor++; return hooks[index] ??= { current: initial }; },
    useCallback(fn, deps) {
      const index = cursor++;
      if (!sameDeps(hooks[index]?.deps, deps)) hooks[index] = { deps, fn };
      return hooks[index].fn;
    },
    useEffect(fn, deps) {
      const index = cursor++;
      if (sameDeps(hooks[index]?.deps, deps)) return;
      const previous = hooks[index];
      hooks[index] = { deps, cleanup: previous?.cleanup };
      effects.push(() => { previous?.cleanup?.(); hooks[index].cleanup = fn(); });
    },
  };
  const surface = name => ({
    addEventListener: (event, callback) => events.set(`${name}:${event}`, callback),
    removeEventListener: (event, callback) => { if (events.get(`${name}:${event}`) === callback) events.delete(`${name}:${event}`); },
  });
  const document = { ...surface('document'), visibilityState: 'visible' };
  const sessionStorage = {
    getItem: key => tabData.get(key) ?? null,
    setItem: (key, value) => tabData.set(key, String(value)),
    removeItem: key => tabData.delete(key),
  };
  const sandbox = {
    exports: {}, AbortSignal, Set, JSON, Error, document, sessionStorage, window: { ...surface('window'), sessionStorage },
    require(id) {
      if (id === 'react') return react;
      if (id === 'react/jsx-runtime') return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) };
      if (id.endsWith('/league-bet-status.js')) return { summarizeHighScoreBets };
      if (id.endsWith('/giving-score-lookup.js')) return { NbaGivingScoreLookup: 'NbaGivingScoreLookup' };
      if (id.endsWith('/bet-analysis-evidence.js')) return { NbaBetAnalysisEvidence: 'NbaBetAnalysisEvidence' };
      if (id.endsWith('/manual-bet-retry.js')) return {
        nbaBetRevisionFields,
        stageNbaBetRetry: payload => stageNbaBetRetry(payload, sandbox.window),
        clearNbaBetRetry: record => clearNbaBetRetry(record, sandbox.window),
        readNbaBetRetries: date => readNbaBetRetries(date, sandbox.window),
        storeNbaBetRetries: (date, attempts) => storeNbaBetRetries(date, attempts, sandbox.window),
      };
      if (id.endsWith('/manual-bet-stats.js')) return { nbaManualRecordStats };
      throw Error(`Unexpected provider dependency: ${id}`);
    },
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })),
    setInterval(callback) { const id = ++nextTimer; intervals.set(id, callback); return id; },
    clearInterval: id => intervals.delete(id),
  };
  vm.runInNewContext(compiled.code, sandbox, { filename: 'nba-bet-records-hook-test.js' });
  const render = () => {
    cursor = 0; dirty = false; tree = sandbox.exports.NbaBetRecordProvider(props);
    const current = effects; effects = []; current.forEach(effect => effect());
  };
  const flush = async () => {
    for (let turns = 0; turns < 20; turns++) { await Promise.resolve(); if (dirty) render(); }
    assert.equal(dirty, false, 'provider effects must reach a stable render');
  };
  render();
  return {
    requests, flush, document,
    ledger: () => tree.props.value,
    actionText: props => visibleText(sandbox.exports.NbaBetRecordButton(props)),
    evidence: props => evidenceProps(props ? sandbox.exports.NbaBetRecordButton(props) : sandbox.exports.NbaBetRecords()),
    button: props => sandbox.exports.NbaBetRecordButton(props)?.props.children.find(child => child?.type === 'button'),
    async update(patch) { props = { ...props, ...patch }; render(); await flush(); },
    async respond(request, value, ok = true) {
      assert.ok(request, 'expected a network request');
      request.resolve({ ok, json: async () => value }); await flush();
    },
    async tick() { [...intervals.values()].forEach(callback => callback()); await flush(); },
    async event(name) { events.get(name)?.(); await flush(); },
    unmount() { hooks.forEach(hook => hook?.cleanup?.()); assert.equal(intervals.size, 0); assert.equal(events.size, 0); },
  };
}

const date = '2026-10-19';
const game = { id: 'nba:espn:game:401999001', startTime: '2026-10-20T00:00:00.000Z' };
const candidate = { stableKey: 'nba:espn:game:401999001:firstHalfTotal:over', game, marketKey: 'firstHalfTotal', side: 'over' };
const entry = { ...candidate, line: '115平', lineSide: null, water: .94, away: '克里夫蘭騎士', home: '芝加哥公牛' };
const moved = { ...entry, line: '114.5', water: .93 };
const record = { id: 'confirmed-record', line: entry.line, water: entry.water, stake: 10000, date, gameId: game.id, marketKey: candidate.marketKey, side: candidate.side, away: entry.away, home: entry.home, status: 'OPEN' };
const changes = [];
const state = mount({ date, active: false, candidates: [candidate], onHighScoreStatusChange: value => changes.push(value) });
await state.flush();
assert.equal(changes.at(-1).state, 'pending');
assert.equal(changes.at(-1).label, '下注狀態待同步');
assert.equal(state.requests.length, 1, 'unselected NBA must still load its ledger');
assert.ok(state.button({entry:moved}).props.disabled, 'unknown ledger state cannot create a new record');
assert.match(state.actionText({ entry: moved, allowNew: false }), /帳本同步中/);
assert.match(state.requests[0].url, /date=2026-10-19$/);
await state.respond(state.requests.shift(), { ok: true, records: [] });
assert.equal(changes.at(-1).state, 'unbet');
assert.equal(changes.at(-1).label, '有高分未下注');
await state.update({ quotesCurrent: false });
assert.equal(changes.at(-1).state, 'unbet');
assert.equal(changes.at(-1).label, '有高分未下注｜盤口待更新');
await state.update({ quotesCurrent: true });

assert.equal(state.button({ entry, allowNew: false }), undefined, 'an unverified card cannot create a new record');
assert.match(state.actionText({ entry, allowNew: false }), /查無已保存紀錄/);
// Reproduce the previous-analysis order cards with the actual provider and
// button. The new Reader price and a second click cannot replace this quote.
const oldBoard = mount({date,active:true,candidates:[]});
await oldBoard.flush();
await oldBoard.respond(oldBoard.requests.shift(), {ok:true,records:[]});
for (const [marketKey,side,line,water] of [['fullTotal','over','219平',.94],['firstHalfTotal','under','113-50',.93]]) {
  const oldEntry = {...entry,marketKey,side,line,water,previousAnalysis:true,analysisRevision:'a'.repeat(64)};
  const props = {entry:oldEntry,allowNew:true};
  assert.match(oldBoard.actionText(props),/按上次分析登記/);
  assert.equal(oldBoard.button(props).props.children, '紀錄實際下注');
  assert.equal(oldBoard.button({entry:{...oldEntry,water:null}}),undefined);
  const saving=oldBoard.button(props).props.onClick();
  await oldBoard.flush();
  assert.equal(oldBoard.requests.length,1);
  const request=oldBoard.requests.shift(), input=JSON.parse(request.options.body);
  assert.deepEqual([input.marketKey,input.side,input.line,input.water,input.analysisRevision],[marketKey,side,line,water,oldEntry.analysisRevision]);
  assert.equal(input.alreadyPlaced,true);
  assert.ok(!('score' in input) && !('previousAnalysis' in input));
  await oldBoard.respond(request,{ok:true,record:{...record,...input,id:marketKey,status:'OPEN'},persistence:'durable_database'});
  await saving; await oldBoard.flush();
  const after=oldBoard.actionText({entry:{...oldEntry,line:'118平',water:.88}});
  assert.ok(after.includes('已下注') && after.includes(line) && !after.includes('紀錄實際下注'));
}
assert.equal(oldBoard.ledger().records.length,2);
oldBoard.unmount();
const currentButton = state.button({ entry });
assert.equal(currentButton.props.children, '紀錄實際下注');
let action = currentButton.props.onClick();
await state.flush();
assert.equal(changes.at(-1).state, 'pending', 'a pending write cannot report a confirmed or unrecorded bet');
assert.ok(state.button({entry:moved}).props.disabled, 'a second price cannot be recorded while the first receipt is pending');
assert.equal(JSON.parse(state.requests[0].options.body).stake, 10000);
assert.ok(!Object.hasOwn(JSON.parse(state.requests[0].options.body), 'analysisRevision'), 'a manual contract needs no inference when no analysis was saved');
await state.tick();
assert.equal(state.requests.length, 1, 'background refresh must not invalidate an in-flight save');
await state.respond(state.requests.shift(), { ok: true, record, persistence: 'durable_database' });
await action; await state.flush();
assert.equal(changes.at(-1).state, 'all_bet');
assert.equal(changes.at(-1).label, '高分已全下注');
await state.update({ boardReady: false });
assert.equal(changes.at(-1).state, 'analysis_pending', 'a confirmed ledger cannot verify the newly selected board');
await state.update({ boardReady: true });
assert.equal(changes.at(-1).state, 'all_bet');
await state.update({ quotesCurrent: false });
assert.equal(changes.at(-1).state, 'all_bet');
assert.equal(changes.at(-1).label, '高分已全下注｜盤口待更新');
await state.update({ quotesCurrent: true });

const movedText = state.actionText({ entry: moved });
assert.equal(state.button({entry:moved}).props.children, '取消下注', 'the recorded direction stays manageable after repricing');
assert.match(movedText, /已下注/);
assert.match(movedText, /115平/, 'after a reprice the saved contract must be visible without opening any details');
assert.match(movedText, /0\.94/, 'show the original water with the saved line');
assert.doesNotMatch(movedText, /紀錄實際下注/);
assert.match(state.actionText({ entry: moved, readOnly: true }), /115平/);
assert.doesNotMatch(state.actionText({ entry: moved, readOnly: true }), /取消下注|紀錄實際下注|重試/);
for (const differentPosition of [
  { ...moved, marketKey: 'fullRunline', side: 'home', lineSide: 'away', line: '5平' },
  { ...moved, marketKey: 'fullTotal' },
  { ...moved, side: 'under' },
  { ...moved, game: { ...game, id: 'nba:espn:game:401999002' } },
]) {
  const otherText = state.actionText({ entry: differentPosition });
  assert.equal(state.button({entry:differentPosition}).props.disabled, false);
  assert.match(otherText, /紀錄實際下注/);
  assert.doesNotMatch(otherText, /已下注|115平/, 'a confirmed record belongs only to its game, period, market and direction');
  assert.equal(state.actionText({ entry: differentPosition, readOnly: true }), '查無已保存紀錄');
  assert.equal(state.button({ entry: differentPosition, readOnly: true }), undefined);
}

for (const [operation, status, expected] of [['cancel', 'CANCELLED', 'unbet'], ['restore', 'OPEN', 'all_bet']]) {
  const historical = state.button({ entry: moved, allowNew: false });
  assert.equal(historical.props.children, operation === 'cancel' ? '取消下注' : '重新紀錄下注');
  action = historical.props.onClick();
  assert.deepEqual(JSON.parse(state.requests[0].options.body), { action: operation, id: record.id },
    'cancellation and restoration use the saved record regardless of the currently displayed quote');
  await state.flush();
  await state.respond(state.requests.shift(), { ok: true, record: { ...record, status }, persistence: 'durable_database' });
  await action; await state.flush();
  assert.equal(changes.at(-1).state, expected, `${operation} must update the outer summary from the saved response`);
  assert.equal(state.button({entry:moved}).props.children, operation === 'cancel' ? '重新紀錄下注' : '取消下注');
  assert.match(state.actionText({ entry: moved }), /115平/, 'cancel and restore must retain the original price');
}

const published = changes.length;
await state.update({ active: true, onHighScoreStatusChange: value => changes.push(value) });
await state.update({ active: false, onHighScoreStatusChange: value => changes.push(value) });
assert.equal(changes.length, published, 'tab switches and fresh callback identities must not cause callback loops');
assert.equal(state.requests.length, 0, 'tab switches must retain the confirmed ledger');
assert.equal(state.ledger().records.length, 1);
const homeSpread = { ...record, id: 'saved-half-spread', marketKey: 'firstHalfRunline', side: 'home', line: '2平', lineSide: 'away',
  settlementStatus: 'SETTLED', settlement: { status: 'SETTLED' } };
await state.tick();
await state.respond(state.requests.shift(), { ok: true, records: [record, homeSpread] });
const flippedSpread = { ...entry, marketKey: homeSpread.marketKey, side: 'home', lineSide: 'home', line: '1-50' };
assert.equal(state.button({entry:flippedSpread}).props.children, '取消下注', 'a settled original stays recorded even when the favorite flips');
assert.match(state.actionText({ entry: flippedSpread }), /受讓 2平/);
assert.equal(state.button({entry:{...flippedSpread,side:'away'}}).props.children, '紀錄實際下注', 'the opposing team remains independent');

await state.update({ analysisReady: false });
assert.equal(changes.at(-1).state, 'analysis_pending', 'a newer NBA job must fence the previous all-bet result');
assert.equal(changes.at(-1).label, '高分狀態待確認');
assert.equal(changes.at(-1).total, null, 'previous candidate totals cannot confirm a newer job');
await state.update({ analysisReady: true });
assert.equal(changes.at(-1).state, 'all_bet', 'confirmed candidates must recover when the new NBA job is ready');

const second = { ...candidate, stableKey: 'second-market', marketKey: 'fullTotal' };
await state.update({ candidates: [candidate, second] });
assert.equal(changes.at(-1).state, 'unbet', 'a bet on another market cannot satisfy the remaining candidate');
assert.equal(changes.at(-1).recorded, 1);
assert.equal(changes.at(-1).unbet, 1);
await state.update({ candidates: [candidate] });

// A GET started before a write may finish later with the previous state.
await state.tick(); const staleRead = state.requests.shift();
action = state.ledger().changeStatus(record, 'cancel');
await state.flush();
await state.respond(state.requests.shift(), { ok: true, record: { ...record, status: 'CANCELLED' }, persistence: 'durable_database' });
await action; await state.flush();
assert.equal(changes.at(-1).state, 'unbet');
await state.respond(staleRead, { ok: true, records: [record] });
assert.equal(changes.at(-1).state, 'unbet', 'stale background GET must not overwrite confirmed cancellation');

action = state.ledger().changeStatus(record, 'restore');
await state.flush();
await state.respond(state.requests.shift(), { ok: true, record, persistence: 'memory_only' });
await action; await state.flush();
assert.equal(changes.at(-1).state, 'unbet', 'a response without durable confirmation cannot mark the candidate as recorded');
assert.equal(state.ledger().records[0].status, 'CANCELLED');

await state.tick(); const oldDateRead = state.requests.shift();
await state.update({ date: '2026-10-20' });
assert.equal(changes.at(-1).state, 'pending', 'previous-date ready records cannot confirm the new date');
assert.equal(state.ledger().status, 'loading');
assert.equal(state.ledger().records.length, 0);
await state.respond(oldDateRead, { ok: true, records: [record] });
assert.equal(changes.at(-1).state, 'pending', 'an old-date request finishing late must remain isolated');
await state.respond(state.requests.shift(), { ok: true, records: [record] });
assert.equal(changes.at(-1).state, 'pending', 'wrong-date responses cannot prove either presence or absence');
assert.equal(state.ledger().status, 'failed');
assert.equal(changes.at(-1).date, '2026-10-20');

state.document.visibilityState = 'hidden'; await state.tick();
assert.equal(state.requests.length, 0, 'hidden browser documents should avoid background ledger requests');
state.document.visibilityState = 'visible'; await state.event('document:visibilitychange');
await state.respond(state.requests.shift(), { ok: false, error: 'database unavailable' }, false);
assert.equal(changes.at(-1).state, 'pending', 'a failed refresh cannot claim all candidates are recorded');
assert.equal(state.button({ entry: moved }).props.disabled, true);
assert.doesNotMatch(state.actionText({ entry: moved }), /紀錄實際下注/, 'a failed ledger read cannot present the position as unrecorded');
await state.event('window:focus');
await state.respond(state.requests.shift(), { ok: true, records: [] });
assert.equal(changes.at(-1).state, 'unbet', 'focus refresh must recover failed ledger synchronization');
await state.update({ candidates: [] });
assert.equal(changes.at(-1).state, 'none');
assert.equal(changes.at(-1).label, '', 'zero candidates must never claim high scores were all recorded');
assert.equal(changes.at(-1).league, 'NBA');
state.unmount();

// A settlement response is a full-date snapshot. It must never replace a
// more recent durable save/cancel receipt if the responses arrive out of order.
const duringSettlement = mount({ date, active: true, candidates: [candidate] });
await duringSettlement.flush();
await duringSettlement.respond(duringSettlement.requests.shift(), { ok: false, error: '帳本暫時無法讀取' }, false);
assert.equal(duringSettlement.ledger().status, 'failed', 'a first read failure must allow retry immediately');
assert.equal(duringSettlement.button({ entry }).props.disabled, true);
const recoverLedger = duringSettlement.ledger().load();
await duringSettlement.respond(duringSettlement.requests.shift(), { ok: true, records: [] });
await recoverLedger;
const savingFirst = duringSettlement.ledger().save(entry);
await duringSettlement.ledger().settle();
assert.equal(duringSettlement.requests.length, 1, 'settlement may not snapshot while a save is in flight');
await duringSettlement.respond(duringSettlement.requests.shift(), { ok: true, record, persistence: 'durable_database' });
await savingFirst;
const settlingFirst = duringSettlement.ledger().settle();
await duringSettlement.ledger().changeStatus(record, 'cancel');
await duringSettlement.ledger().settle();
await duringSettlement.tick();
assert.equal(duringSettlement.requests.length, 1, 'a settling date must fence writes, duplicate settlement and refresh');
await duringSettlement.respond(duringSettlement.requests.shift(), { ok: true, records: [record], summary: { checked: 1, settled: 0 } });
await settlingFirst;
assert.equal(duringSettlement.ledger().records[0].line, '115平');
assert.equal(duringSettlement.ledger().settling, false);
const cancelAfterSettlement = duringSettlement.ledger().changeStatus(record, 'cancel');
assert.equal(duringSettlement.requests.length, 1);
await duringSettlement.respond(duringSettlement.requests.shift(), { ok: true, record: { ...record, status: 'CANCELLED' }, persistence: 'durable_database' });
await cancelAfterSettlement;
assert.equal(duringSettlement.ledger().records[0].status, 'CANCELLED');
duringSettlement.unmount();

console.log('NBA league bet status PASS: hidden ledger, durable save/cancel/restore, no false confirmation, market/date isolation, stale GET/write protection, refresh recovery and stable callback');

// The server may have committed the original POST even when its reply is lost.
// A subsequent read can reveal the original record or leave its retry pending.
for (const [savedByServer, revision] of [[false, 'a'.repeat(64)], [true, 'b'.repeat(64)], [false, undefined], [false, ['c'.repeat(64)]]]) {
  const tabData = new Map(), reports = [];
  const props = { date, active: true, candidates: [candidate], onHighScoreStatusChange: value => reports.push(value) };
  let retryState = mount(props, tabData);
  await retryState.respond(retryState.requests.shift(), { ok: true, records: [] });
  const uncertain = retryState.button({ entry: { ...entry, analysisRevision: revision, score: 9.9,
    expectedNet: 99, robustExpectedNet: 45, analysisEvidence: { score: 9.9 }, modelVersion: 'client' } }).props.onClick();
  const firstRequest = retryState.requests.shift();
  const originalContract = JSON.parse(firstRequest.options.body);
  assert.equal(originalContract.analysisRevision, typeof revision === 'string' ? revision : undefined);
  for (const field of ['score','expectedNet','robustExpectedNet','analysisEvidence','modelVersion']) assert.ok(!Object.hasOwn(originalContract, field));
  await retryState.respond(firstRequest, { ok: false, error: '保存回覆逾時' }, false);
  await uncertain;
  await retryState.flush();
  assert.doesNotMatch(retryState.actionText({ entry: moved }), /已下注/);
  assert.equal(reports.at(-1).state, 'pending', 'a lost save reply leaves the candidate unresolved');
  await retryState.update({ candidates: [{ ...candidate, side: 'under' }] });
  assert.equal(reports.at(-1).state, 'unbet', 'the pending over position must not hide a known unrecorded under position');
  await retryState.update({ candidates: [{ ...candidate, game: { ...game, id: 'nba:espn:game:401999002' } }] });
  assert.equal(reports.at(-1).state, 'unbet', 'a pending attempt on one game must not hide another game');
  retryState.unmount();
  retryState = mount(props, tabData);
  await retryState.respond(retryState.requests.shift(), { ok: true, records: savedByServer ? [record] : [] });
  if (!savedByServer) {
    assert.equal(reports.at(-1).state, 'pending', 'an unresolved attempt survives a same-tab page reload');
    assert.match(retryState.actionText({ entry: moved }), /重試/);
    const retry = retryState.button({ entry: { ...moved, analysisRevision: 'f'.repeat(64) } }).props.onClick();
    const secondRequest = retryState.requests.shift();
    assert.deepEqual(JSON.parse(secondRequest.options.body), originalContract, 'retry the original 115平, water and original revision (including missing) after both price and model change');
    await retryState.respond(secondRequest, { ok: true, record, persistence: 'durable_database' });
    await retry;
    await retryState.flush();
  }
  assert.match(retryState.actionText({ entry: moved }), /已下注/);
  assert.match(retryState.actionText({ entry: moved }), /115平/);
  assert.equal(reports.at(-1).state, 'all_bet');
  assert.equal(retryState.requests.length, 0, 'recovered confirmation must not post another bet');
  assert.equal(retryState.ledger().records.length, 1);
  retryState.unmount();
}

const mismatch = mount({ date, active: true, candidates: [candidate] });
await mismatch.respond(mismatch.requests.shift(), { ok: true, records: [] });
const mismatchedWrite = mismatch.button({ entry }).props.onClick();
await mismatch.respond(mismatch.requests.shift(), { ok: true, persistence: 'durable_database', record: { ...record, marketKey: 'fullTotal' } });
await mismatchedWrite;
await mismatch.flush();
assert.equal(mismatch.ledger().records.length, 0, 'a receipt for a different market cannot confirm either position');
assert.doesNotMatch(mismatch.actionText({ entry: moved }), /已下注/);
mismatch.unmount();

// Both the card and the ledger show the saved receipt, even after repricing.
const savedRecord = { ...record, recordedAt: '2026-10-19T01:01:00Z', analysisLinkStatus: 'VERIFIED',
  analysisEvidence: { status: 'VERIFIED', S: 7.8, W: 4.5, R: 1.2 } };
const receiptUi = mount({ date, active: true, candidates: [candidate] });
await receiptUi.respond(receiptUi.requests.shift(), { ok: true, records: [savedRecord] });
const [cardEvidence] = receiptUi.evidence({ entry: { ...moved, score: 9.9, analysisRevision: 'c'.repeat(64) } });
assert.equal(cardEvidence.bet, savedRecord);
assert.equal(cardEvidence.compact, true);
const [ledgerEvidence] = receiptUi.evidence();
assert.equal(ledgerEvidence.bet, savedRecord);
assert.ok(!ledgerEvidence.compact);
receiptUi.unmount();

const unavailable = mount({ date, active: true, candidates: [candidate] });
await unavailable.respond(unavailable.requests.shift(), { ok: false, error: 'database unavailable' }, false);
assert.equal(unavailable.ledger().status, 'failed');
assert.match(unavailable.actionText({ entry: moved, allowNew: false }), /帳本待同步.*重新同步帳本/);
assert.equal(unavailable.button({ entry: moved }).props.disabled, true);
assert.match(unavailable.actionText({ entry: moved }), /重新同步帳本/, 'the first failed read needs a working recovery action');
await unavailable.event('window:online');
await unavailable.respond(unavailable.requests.shift(), { ok: true, records: [record] });
assert.match(unavailable.actionText({ entry: moved }), /115平/);
unavailable.unmount();

// A → B → A while two writes are outstanding. The original response is
// obsolete, but the new read must not stay blocked until the 30-second poll.
const revisit = mount({ date, active: true, candidates: [candidate] });
await revisit.respond(revisit.requests.shift(), { ok: true, records: [] });
const firstWrite = revisit.ledger().save(entry);
const otherWrite = revisit.ledger().save({ ...entry, marketKey: 'fullTotal', line: '219平' });
const firstPost = revisit.requests.shift(), otherPost = revisit.requests.shift();
assert.equal(firstPost.options.keepalive, true);
await revisit.update({ date: '2026-10-20' });
const dayB = revisit.requests.shift();
await revisit.update({ date });
assert.equal(revisit.requests.length, 0);
const otherTicket = { ...record, marketKey: 'fullTotal', id: 'other-ticket', line: '219平' };
await revisit.respond(otherPost, { ok: true, persistence: 'durable_database', record: otherTicket });
await otherWrite;
assert.equal(revisit.requests.length, 0, 'do not race a partial read with remaining writes');
await revisit.respond(firstPost, { ok: true, persistence: 'durable_database', record });
await firstWrite;
assert.equal(revisit.requests.length, 1, 'one read as soon as the last pending write completes');
const refreshed = revisit.requests.shift();
assert.match(refreshed.url, /date=2026-10-19$/);
assert.equal(refreshed.options.method ?? 'GET', 'GET');
await revisit.respond(refreshed, { ok: true, records: [record, otherTicket] });
await revisit.respond(dayB, { ok: true, records: [] });
assert.equal(revisit.ledger().records.length, 2);
assert.match(revisit.actionText({ entry: moved, allowNew: false }), /已下注.*115平/);
assert.match(revisit.actionText({ entry: { ...moved, marketKey: 'fullTotal' }, allowNew: false }), /已下注.*219平/);
revisit.unmount();

for (const committed of [false, true]) {
  const uncertain = mount({ date, active: true, candidates: [candidate] });
  await uncertain.respond(uncertain.requests.shift(), { ok: true, records: [] });
  const posting = uncertain.ledger().save(entry);
  await uncertain.respond(uncertain.requests.shift(), { ok: false, error: '回覆中斷' }, false);
  await posting;
  assert.equal(uncertain.requests.length, 1);
  const check = uncertain.requests.shift();
  assert.equal(check.options.method ?? 'GET', 'GET');
  await uncertain.respond(check, { ok: true, records: committed ? [record] : [] });
  const label = uncertain.actionText({ entry: moved, allowNew: false });
  assert.match(label, committed ? /已下注.*115平/ : /紀錄待確認.*115平.*依原盤重試/);
  if (!committed) assert.doesNotMatch(label, /已下注/);
  assert.equal(uncertain.requests.length, 0, 'never automatically repeat a POST');
  uncertain.unmount();
}

// Run the actual board loader and refresh effect with another league still busy.
// The fixture has a genuine qualifying preseason direction; stale quotes must
// still expire under the existing ranking rules rather than a badge exception.
const workspace = fs.readFileSync(new URL('../app/nba/main-workspace.js', import.meta.url), 'utf8');
assert.match(workspace, /<NbaBetRecordProvider[^>]*analysisReady=\{!running\}/,
  'NBA readiness fence must track its own analysis job rather than other busy leagues');
const loadStart = workspace.indexOf('  async function load(');
const loadEnd = workspace.indexOf('\n  useEffect(', loadStart);
assert.ok(loadStart >= 0 && loadEnd > loadStart, 'NBA workspace board loader must be present');
const refreshEffect = workspace.split('\n').find(line => line.includes('useEffect(') && line.includes('setInterval(') && line.includes('30000') && line.includes('trackBoard'));
assert.ok(refreshEffect, 'NBA workspace must install a tracked-board refresh');

const boardDate = '2026-10-06', initialNow = Date.parse('2026-10-05T19:50:00Z');
let clock = initialNow;
const initialObservedAt = new Date(initialNow).toISOString();
const quotes = {
  fullTotal: { line: '232.5', overWater: .94, underWater: .94 },
  fullRunline: { line: '3平', lineSide: 'home', homeWater: .95, awayWater: .95 },
  firstHalfTotal: { line: '115+50', overWater: .94, underWater: .96 },
  firstHalfRunline: { line: '2-25', lineSide: 'away', homeWater: .95, awayWater: .95 },
};
const boardGame = {
  league: 'NBA', id: 'nba:espn:game:401999001', sourceId: '401999001', gamePk: 401999001,
  seasonType: 'preseason', season: { year: 2027 }, taipeiDate: boardDate, startTime: '2026-10-05T23:00:00Z',
  home: { id: 'nba:espn:team:1' }, away: { id: 'nba:espn:team:29' },
};
const initialRow = {
  game: boardGame, quote: quotes, observedAt: initialObservedAt, pageActivityAt: initialObservedAt, canAnalyze: true,
  result: { ...analyzeNbaPreseason(boardGame, quotes), league: 'NBA', gameId: boardGame.id, date: boardDate, observedAt: initialObservedAt },
  jobState: 'ready',
};
const qualifying = rows => buildNbaShadowOrder(buildNbaShadowRanking(rows, boardDate, clock).entries).flatMap(group => group.entries);
assert.ok(qualifying([initialRow]).length, 'test fixture must contain a real qualifying direction');
const freshReminder = buildNbaBetReminder([initialRow], boardDate, clock);
assert.equal(freshReminder.quotesCurrent, true);
const metrics = entries => entries.map(({ stableKey, score, expectedNet, robustExpectedNet }) => ({ stableKey, score, expectedNet, robustExpectedNet }));
assert.deepEqual(metrics(freshReminder.candidates), metrics(qualifying([initialRow])), 'fresh reminders use the exact existing candidate thresholds and W/R');
clock += 4 * 60_000;
assert.equal(qualifying([initialRow]).length, 0, 'unchanged stale timestamps must still remove expired candidates');
const expiredReminder = buildNbaBetReminder([initialRow], boardDate, clock);
assert.deepEqual(metrics(expiredReminder.candidates), metrics(freshReminder.candidates), 'Reader expiry must not erase the last accepted analysis/bet reminder');
assert.equal(expiredReminder.quotesCurrent, false);
assert.equal(expiredReminder.analysisGameCount, 1);
const repricedReminder = buildNbaBetReminder([{ ...initialRow, quote: { ...quotes, fullRunline: { ...quotes.fullRunline, line: '9平' } } }], boardDate, initialNow);
assert.equal(repricedReminder.quotesCurrent, false, 'a changed quote must label the reminder as awaiting an update');
assert.deepEqual(metrics(repricedReminder.candidates), metrics(freshReminder.candidates), 'old analysis metrics are never reassigned to a new quote');
assert.ok(repricedReminder.candidates.every(entry => entry.line !== '9平'));
assert.equal(buildNbaBetReminder([initialRow], '2026-10-07', clock).candidates.length, 0, 'another date cannot inherit this reminder');
assert.equal(buildNbaBetReminder([initialRow], boardDate, Date.parse(boardGame.startTime)).candidates.length, 0, 'started games leave the prestart reminder');
assert.equal(buildNbaBetReminder([{ ...initialRow, game: { ...boardGame, status: 'postponed' } }], boardDate, clock).candidates.length, 0);
assert.equal(buildNbaBetReminder([{ ...initialRow, result: null }], boardDate, clock).candidates.length, 0, 'ledger records alone cannot invent high-score candidates');
clock = initialNow;

let boardRows = [initialRow], readCount = 0, refresh, disposed = false, heldResponse;
const boardScope = {
  sameNbaAnalysisGame, nbaAnalysisMatchesGame,
  trackBoard: true, busy: true, operation: { current: false }, openScopeRef: { current: null }, requestRevision: { current: 0 },
  dateRef: { current: boardDate }, explicitDate: { current: false }, jobRef: { current: { status: 'completed' } },
  setLoading: () => {}, setError: message => assert.equal(message, ''), setReaderStatus: () => {}, setReadOnlyBoard: () => {}, setReaderCoverage: () => {},
  setDate: () => { throw Error('Read-only quote refresh must not change this board date'); }, onDateChange: () => {},
  setProgress: () => {}, setSelected: () => {}, setRows: update => { boardRows = typeof update === 'function' ? update(boardRows) : update; },
  loadNbaUpcomingBoard: options => loadNbaUpcomingBoard({ ...options, now: clock }),
  async api(url) {
    assert.ok(url.startsWith('/api/nba/reader') || url.startsWith('/api/nba/analysis-board?'), 'quote refresh must only read Reader/board APIs');
    const observedAt = new Date(clock).toISOString();
    if (url === '/api/nba/reader') return { status: 'fresh', boardDate, observedAt, pageActivityAt: observedAt };
    readCount++;
    const board = { date: boardDate, readerStatus: 'fresh', rows: [{ game: boardGame, quote: quotes, observedAt, pageActivityAt: observedAt, canAnalyze: true }] };
    if (heldResponse) return new Promise(resolve => { heldResponse.resolve = () => resolve(board); });
    return board;
  },
  useEffect: effect => effect(),
  setInterval(callback, milliseconds) { assert.equal(milliseconds, 30000); refresh = callback; return 1; },
  clearInterval: () => { disposed = true; },
};
const disposeRefresh = vm.runInNewContext(`${workspace.slice(loadStart, loadEnd)}\n${refreshEffect.trim().replace(/^useEffect\(/, 'captureEffect(')}`, {
  ...boardScope, captureEffect: effect => effect(),
});
assert.equal(typeof refresh, 'function', 'another league being busy must not suspend read-only NBA quote refresh');
const settleReads = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };
for (let step = 1; step <= 14; step++) {
  // NBA is complete, while the global run stays busy for another seven minutes.
  clock = initialNow + step * 30000;
  refresh(); await settleReads();
  assert.equal(boardRows[0].observedAt, new Date(clock).toISOString(), 'Reader quote timestamp must advance during the remaining leagues');
  assert.equal(boardRows[0].pageActivityAt, new Date(clock).toISOString());
  assert.equal(boardRows[0].result, initialRow.result, 'refresh must preserve the completed model result');
  assert.equal(summarizeHighScoreBets(qualifying(boardRows), { ledgerReady: true }).state, 'unbet', 'fresh same-price analysis must retain the high-score reminder');
}
assert.equal(readCount, 14);
boardScope.jobRef.current = { status: 'running' };
clock += 30000;
refresh(); await settleReads();
assert.equal(readCount, 15, 'NBA own model job must not pause read-only quote refresh either');
assert.equal(boardRows[0].observedAt, new Date(clock).toISOString());
boardScope.operation.current = true;
refresh(); await settleReads();
assert.equal(readCount, 15, 'starting a model operation must retain the preflight/request guard');
boardScope.operation.current = false;
heldResponse = {};
refresh(); await settleReads();
boardScope.dateRef.current = '2026-10-07';
const protectedRows = boardRows;
heldResponse.resolve(); await settleReads();
assert.equal(boardRows, protectedRows, 'late quote refresh from the previous date must not replace current rows');
assert.equal(typeof disposeRefresh, 'function');
disposeRefresh();
assert.equal(disposed, true);
console.log('NBA busy quote refresh PASS: delayed all-league completion, advancing Reader timestamps, unchanged model/eligibility and operation/date race guards');

// An app restore must recheck the board even with no background analysis job.
// The Reader may already have a new quote while the paired board GET fails.
{
  const begin = workspace.indexOf('  useEffect(() => {\n    // Mobile browsers');
  const end = workspace.indexOf('\n  }, [active]);', begin);
  assert.ok(begin > 0 && end > begin);
  const events = new Map(), surface = {
    visibilityState: 'visible',
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: (name, fn) => { if (events.get(name) === fn) events.delete(name); },
  };
  const makePrice = line => ({ ...quotes, firstHalfTotal: { line, overWater: .93, underWater: .93 } });
  const previous = makePrice('120.5'), moved = makePrice('120平');
  const result = { ...analyzeNbaPreseason(boardGame, previous), league: 'NBA', gameId: boardGame.id, date: boardDate, observedAt: initialObservedAt };
  clock = initialNow + 30000;
  boardRows = [{ ...initialRow, quote: previous, result }];
  assert.equal(buildNbaShadowRanking(boardRows, boardDate, clock).entries.length, 8);
  let calls = 0, readerStatus = 'fresh', lastError, coverage = {}, next;
  const context = {
    ...boardScope, window: surface, document: surface, active: true, validNbaJob: () => false,
    jobRef: { current: null }, dateRef: { current: boardDate }, setNow() {},
    setReaderStatus: value => { readerStatus = value; }, setReaderCoverage: value => { coverage = value; },
    setError: value => { lastError = value; },
    api: async url => {
      if (url === '/api/nba/reader') return { status: 'fresh', boardDate, games: [moved] };
      assert.equal(url, '/api/nba/analysis-board?date=' + boardDate);
      calls++;
      return new Promise((resolve, reject) => { next = { resolve, reject }; });
    },
  };
  const dispose = vm.runInNewContext(workspace.slice(loadStart, loadEnd) + '\n' + workspace.slice(begin, end + '\n  }, [active]);'.length), context);
  const trigger = async (name, event = {}) => { events.get(name)(event); await settleReads(); };
  surface.visibilityState = 'hidden'; await trigger('visibilitychange'); await trigger('focus');
  assert.equal(calls, 0);
  surface.visibilityState = 'visible'; await trigger('visibilitychange'); await trigger('focus');
  assert.equal(calls, 1);
  const checkHeld = () => {
    assert.equal(boardRows[0].result, result);
    assert.equal(boardRows[0].quote, null); assert.equal(boardRows[0].observedAt, null);
    assert.equal(boardRows[0].canAnalyze, false); assert.equal(readerStatus, 'unverified');
    assert.equal(coverage, null);
    assert.equal(buildNbaShadowRanking(boardRows, boardDate, clock).entries.length, 0);
    assert.equal(buildNbaBetReminder(boardRows, boardDate, clock).quotesCurrent, false);
  };
  checkHeld();
  next.reject(Object.assign(new Error('read failed'), { code: 'NBA_BOARD_UNAVAILABLE', status: 503 }));
  await settleReads(); checkHeld(); assert.equal(lastError, 'read failed');
  await trigger('online');
  const fresh = quote => ({ date: boardDate, readerStatus: 'fresh', rows: [{ game: boardGame, quote, canAnalyze: true,
    observedAt: new Date(clock).toISOString(), pageActivityAt: new Date(clock).toISOString() }] });
  next.resolve(fresh(moved)); await settleReads();
  assert.equal(boardRows[0].quote.firstHalfTotal.line, '120平');
  assert.equal(boardRows[0].result.quotes.firstHalfTotal.line, '120.5');
  assert.equal(qualifying(boardRows).length, 0);
  await trigger('pageshow', { persisted: true });
  next.resolve(fresh(previous)); await settleReads();
  assert.equal(buildNbaShadowRanking(boardRows, boardDate, clock).entries.length, 8);
  context.operation.current = true; await trigger('focus'); context.operation.current = false;
  assert.equal(calls, 3);
  // Same protection on ordinary polling failure, without a visibility change.
  vm.runInNewContext('void load()', context); await settleReads();
  next.reject(new Error('timeout')); await settleReads(); checkHeld();
  await trigger('focus'); const delayed = next;
  surface.visibilityState = 'hidden'; await trigger('visibilitychange');
  surface.visibilityState = 'visible'; await trigger('visibilitychange');
  next.resolve(fresh(moved)); await settleReads();
  delayed.resolve(fresh(previous)); await settleReads();
  assert.equal(boardRows[0].quote.firstHalfTotal.line, '120平');
  dispose(); assert.equal(events.size, 0);
  console.log('NBA foreground refresh PASS: 120.5 vs 120平, delayed responses, failures, recovery, focus, bfcache and online');
}

// On a combined board, a second-day click must use the corresponding daily
// journal even while the archive is showing another date.
const primary = mount({date, active:true}), otherDate = '2026-10-20', other = mount({date:otherDate, active:true});
for (const daily of [primary, other]) {
  await daily.flush();
  await daily.respond(daily.requests.shift(), {ok:true, records:[]});
}
const secondEntry = { ...entry, game:{ ...game, taipeiDate:otherDate } };
const byDate = new Map([[date, primary.ledger()], [otherDate, other.ledger()]]);
primary.ledger().byDate = byDate;
assert.match(primary.actionText({entry:{...entry, game:{...game, taipeiDate:'2026-10-21'}}}), /帳本同步中/);
const multiSaving = primary.button({entry:secondEntry}).props.onClick();
await other.flush();
assert.equal(primary.requests.length, 0);
const write = other.requests.shift();
assert.equal(JSON.parse(write.options.body).date, otherDate);
const secondReceipt = {...record,date:otherDate};
await other.respond(write, {ok:true,record:secondReceipt,persistence:'durable_database'});
await multiSaving;
byDate.set(otherDate, other.ledger());
assert.match(primary.actionText({entry:{...secondEntry,line:'119.5'}}), /原下注盤口.*115平/);
assert.equal(primary.button({entry:secondEntry}).props.children, '取消下注');
assert.equal(primary.button({entry:{...entry, game:{...game, taipeiDate:date}}}).props.children, '紀錄實際下注');
primary.unmount(); other.unmount();
console.log('PASS NBA cross-day record routing preserves the original ticket and blocks missing ledgers');
