import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { validNbaJob, sameNbaAnalysisGame, mergeNbaAnalysisResults, NBA_OPENING_COMPOSITE_VERSION } from '../lib/nba/analysis-job-display.js';
import { prepareNbaNotification } from '../lib/nba/analysis-notification-start.js';
const source = readFileSync(new URL('../app/nba/main-workspace.js', import.meta.url), 'utf8');
const start = source.slice(source.indexOf('  async function start('), source.indexOf('  const changeDate'));
for (const prepare of [() => new Promise(() => {}), () => Promise.reject(new Error('push unavailable')), () => { throw new Error('push blocked'); }]) {
  let submissions = 0, boardReads = 0, job;
  const board = { date: '2026-10-06', rows: [{ canAnalyze: true, result: null }], tasks: [{ nbaQuery: { id: '401898388' }, game: { id: 'nba:espn:game:401898388' } }] };
  const context = vm.createContext({ AbortController, readerWait: { current: null }, operation: { current: false }, busy: false, jobRef: { current: null }, nbaBatchLoaded: true, allRun: { runId: 'prior-global-batch' }, notification: { current: { prepare } }, prepareNbaNotification,
    date: '2026-10-05', dateRef: { current: '2026-10-05' }, load: async () => { boardReads++; return board; }, crypto: { randomUUID: () => 'fixture-uuid' }, Date,
    setStarting() {}, setError() {}, setMessage() {}, setProgress() {}, setRows() {}, store: () => true, setJob: value => { job = value; },
    api: async (url, options) => { submissions++; assert.equal(context.jobRef.current.supersedesBatchRunId, 'prior-global-batch'); assert.equal(context.jobRef.current.requestId, 'nba-analysis-fixture-uuid'); assert.equal(url, '/api/analysis-jobs'); assert.equal(JSON.parse(options.body).date, board.date); return { runId: 'fixture-run-id' }; } });
  vm.runInContext(start + '\nthis.startNba = start;', context);
  await Promise.race([context.startNba(), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('notification blocked analysis')), 500); timer.unref(); })]);
  assert.equal(boardReads, 1); assert.equal(submissions, 1); assert.equal(job.status, 'running'); assert.equal(job.supersedesBatchRunId, 'prior-global-batch'); assert.equal(context.operation.current, false);
  board.readerUpdateRequired = true;
  let blockedMessage = '';
  context.setMessage = message => { blockedMessage = message; };
  await context.startNba();
  assert.equal(boardReads, 2);
  assert.equal(submissions, 1, 'a legacy rescan cannot relaunch a previously eligible task');
  assert.match(blockedMessage, /更新 Reader/);
  assert.equal(context.operation.current, false);
}
// Mount effects run before the restored state triggers another render. An old
// all-league notification and a late poll may both arrive in that interval.
const restored = { runId: 'new-standalone-nba', supersedesBatchRunId: 'prior-global-batch',
  date: '2026-10-06', status: 'completed', startedAt: '2026-10-06T10:00:00Z' };
const setJobSource = source.slice(source.indexOf('  function setJob(next)'), source.indexOf('  const explicitDate'));
const effects = source.slice(source.indexOf('  useEffect(() => { try { const saved ='),
  source.indexOf('  // Keep the outer league summary'));
const guard = source.slice(source.indexOf('    const expected = job.runId'), source.indexOf('    async function poll()'));
const writes = [];
const resumed = vm.createContext({ validNbaJob, localStorage: { getItem: () => JSON.stringify(restored) },
  NBA_JOB_STORAGE: 'fixture', jobRef: { current: null }, dateRef: { current: restored.date }, explicitDate: { current: false },
  allRun: { runId: restored.supersedesBatchRunId, state: 'running', leagues: { NBA: { total: 2, boardDate: restored.date } } },
  notificationJob: { runId: restored.supersedesBatchRunId, date: restored.date, startedAt: '2026-10-06T11:00:00Z' },
  setJobState: value => writes.push(value.runId), useEffect: effect => effect(), setDate() {}, store() {},
  activePoll: true, job: { runId: restored.supersedesBatchRunId } });
vm.runInContext(setJobSource + effects + guard + '\nglobalThis.canApplyOldPoll=current;', resumed);
assert.deepEqual(writes, [restored.runId]);
assert.equal(resumed.canApplyOldPoll(), false);
assert.ok(source.includes("window.addEventListener('focus', resume)"));
assert.ok(source.includes("document.addEventListener('visibilitychange', resume)"));
const pollSource = source.slice(source.indexOf('    async function poll()'), source.indexOf('    void poll(); return'));
for (const kind of ['invalid-result', 'wrong-run', 'transport', 'completed', 'changed-team', 'changed-tipoff', 'other-game']) {
  let job, message = '', retries = 0, error = '', saved, rows;
  const handle = { runId: 'fixture-nba-run', date: '2026-10-22', status: 'running' };
  const game = { id: 'nba:espn:game:401999001', sourceId: '401999001', gamePk: 401999001,
    league: 'NBA', seasonType: 'regular', taipeiDate: handle.date, startTime: '2026-10-22T00:00:00Z',
    home: { id: 'nba:espn:team:18' }, away: { id: 'nba:espn:team:20' } };
  const observedAt = '2026-10-21T23:45:00Z';
  // The live schedule can change while the server is completing the previous job.
  const liveGame = structuredClone(game);
  if (kind === 'changed-team') liveGame.home.id = 'nba:espn:team:21';
  if (kind === 'changed-tipoff') liveGame.startTime = '2026-10-22T00:30:00Z';
  if (kind === 'other-game') Object.assign(liveGame, { id: 'nba:espn:game:401999002', sourceId: '401999002', gamePk: 401999002 });
  const liveRow = { game: liveGame, canAnalyze: true, quote: { fullRunline: { line: '1-25' } }, result: null };
  const originalRow = structuredClone(liveRow);
  const payload = { league: 'NBA', game, gameId: game.id, date: handle.date, observedAt, executable: false,
    status: 'ready', modelVersion: kind === 'invalid-result' ? NBA_OPENING_COMPOSITE_VERSION : 'nba-total-pace-rest-v1',
    prediction: { home: 109, away: 110, baseTotal: 218, total: 219, correction: 1 },
    assessment: { positiveExpectedNet: 1, negativeExpectedNet: -2 } };
  const task = { game, nbaQuery: { id: game.sourceId, date: handle.date, observedAt } };
  const batch = { league: 'NBA', date: handle.date, runId: kind === 'wrong-run' ? 'another-run' : handle.runId,
    results: [{ task, ok: true, payload }] };
  const rechecks = [];
  const context = vm.createContext({ job: handle, openScopeRef: { current: null }, dateRef: { current: handle.date },
    rowsRef: { current: [liveRow] }, current: () => true, mergeNbaAnalysisResults, sameNbaAnalysisGame,
    api: async () => { if (kind === 'transport') throw Error('temporary transport'); return { status: 'completed', result: batch }; },
    load: (date, options) => { rechecks.push({ date, followLatest: options.followLatest, rows }); },
    setRows(next) { rows = next; }, setProgress() {}, onBatchProgress() {}, nbaBatchFinished: () => true,
    summarizeNbaBatchOutcome: () => ({ status: 'done' }), nbaCompletionSummary: () => 'completed',
    setError: value => { error = value; }, setMessage: value => { message = value; },
    store: value => { saved = value; }, setJob: value => { job = value; }, setTimeout: () => { retries++; }, timer: null });
  vm.runInContext(pollSource + '\nthis.pollNba=poll;', context);
  await context.pollNba();
  const completed = ['completed', 'changed-team', 'changed-tipoff', 'other-game'].includes(kind);
  assert.equal(rechecks.length, completed ? 1 : 0, kind);
  if (kind === 'transport') {
    assert.equal(retries, 1);
    assert.equal(job, undefined);
    continue;
  }
  assert.equal(retries, 0);
  assert.equal(job.status, completed ? 'completed' : 'failed');
  assert.equal(saved, job);
  if (!completed) {
    assert.ok(error);
    assert.match(message, /可重新分析/);
    continue;
  }
  assert.equal(rechecks[0].date, handle.date);
  assert.equal(rechecks[0].followLatest, false);
  assert.equal(rechecks[0].rows, rows, 'the new rows must be published before Reader readback');
  const current = rows.find(row => row.game.id === liveGame.id);
  if (kind === 'completed') {
    assert.equal(current.result, payload);
    assert.equal(current.resultRunId, handle.runId);
    assert.equal(current.canAnalyze, false, 'the pre-job quote must wait for Reader readback');
  } else {
    assert.deepEqual(current, originalRow, 'a different fixture must keep its quote and eligibility');
    if (kind !== 'other-game') assert.equal(rows.length, 1, 'a rescheduled fixture cannot be duplicated');
  }
}
console.log('NBA actual start PASS: notification isolation, latest board date, foreground reconnect and fixture-bound Reader recheck');
