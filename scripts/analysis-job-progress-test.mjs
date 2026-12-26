import assert from 'node:assert/strict';
import { createAnalysisJobProgress, applyAnalysisJobProgress } from '../lib/analysis-job-progress.js';

const games = [1, 2, 3].map(gamePk => ({ gamePk, league: 'NPB', awayTeamId: gamePk * 2,
  homeTeamId: gamePk * 2 + 1, gameDate: '2026-09-23T09:00:00Z' }));
const tasks = games.map(game => ({ game, actualMarkets: [] }));
const batch = { league: 'NPB', date: '2026-09-23', tasks };
const scope = { league: batch.league, date: batch.date, gamePks: [1, 2, 3] };
const board = games.map(game => ({ game, status: 'queued' }));
const success = { ok: true, task: tasks[0], payload: { game: games[0], analysis: { results: [{ pick: 'test' }] } } };
const failure = { ok: false, status: 422, code: 'CORE_DATA_MISSING', error: '缺少資料', task: tasks[1] };
const start = applyAnalysisJobProgress(createAnalysisJobProgress(batch, [], [1]), board, scope);
assert.deepEqual([start.completed, start.running, start.queued], [0, 1, 2]);
assert.equal(start.board[0].status, 'running');
const partial = applyAnalysisJobProgress(createAnalysisJobProgress(batch, [success], [2]), start.board, scope);
assert.deepEqual([partial.completed, partial.running, partial.queued], [1, 1, 1]);
assert.equal(partial.board[0].customData, success.payload);
assert.equal(partial.board[0].readerPayloadHash, null, 'Partial display must never authorize execution');
assert.equal(partial.board[1].status, 'running');
assert.equal(partial.board[2].status, 'queued');
const blocked = applyAnalysisJobProgress(createAnalysisJobProgress(batch, [success, failure], [3]), partial.board, scope);
assert.deepEqual([blocked.completed, blocked.failed, blocked.running, blocked.queued], [1, 1, 1, 0]);
assert.equal(blocked.board[1].status, 'blocked');
assert.equal(blocked.board[0].customData, success.payload, 'Earlier results survive later failures');
const snapshot = createAnalysisJobProgress(batch, [success], []);
assert.throws(() => applyAnalysisJobProgress(snapshot, board, { ...scope, league: 'KBO' }));
assert.throws(() => applyAnalysisJobProgress(snapshot, board, { ...scope, date: '2026-09-24' }));
assert.throws(() => applyAnalysisJobProgress(snapshot, board, { ...scope, gamePks: [4, 5, 6] }));
assert.throws(() => applyAnalysisJobProgress({ ...snapshot, results: [success, success] }, board, scope));
assert.throws(() => applyAnalysisJobProgress({ ...snapshot, runningGamePks: [1] }, board, scope));
assert.throws(() => applyAnalysisJobProgress({ ...snapshot, results: [{ ...success, payload: { ...success.payload, game: games[1] } }] }, board, scope));
assert.ok(createAnalysisJobProgress(batch, [success], [2]).revision > snapshot.revision);
assert.ok(createAnalysisJobProgress(batch, [success, failure], []).revision > createAnalysisJobProgress(batch, [success], [2]).revision);
console.log('PASS: partial results, running/queued transitions, failures, scope/identity isolation, execution safety');

// Execute the real workflow body with controlled analysis responses. Observe
// progress before the next game resolves, including a nonfatal failed game.
const { readFileSync } = await import('node:fs');
let workflowSource = readFileSync(new URL('../workflows/analyze-board.js', import.meta.url), 'utf8');
workflowSource = workflowSource.replace(/^import .*;\n/gm, '').replace(/export async function/g, 'async function');
const publications = [];
let calls = 0;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const execute = new AsyncFunction('saveAnalysisJobProgress', 'createAnalysisJobProgress', 'FatalError', 'RetryableError', 'getWorkflowMetadata', 'createBackgroundAnalysisAuthorization', 'analyzeRequest', 'sendPush', 'completionMessage', `${workflowSource}\nreturn analyzeBoardWorkflow(arguments[9]);`);
const result = await execute(async (id, progress) => {
  publications.push(structuredClone(progress));
  assert.equal(id, 'run-progress-test');
  return true;
}, createAnalysisJobProgress, Error, Error, () => ({ workflowRunId: 'run-progress-test' }), async () => ({ timestamp: '1', signature: 'test' }), async request => {
  calls++;
  const input = await request.json();
  if (calls === 2) {
    assert.ok(publications.some(p => p.completed === 1 && p.results[0].payload.game.gamePk === 1), 'First result published before second request');
    return Response.json({ ok: false, error: '缺少資料', code: 'CORE_DATA_MISSING' }, { status: 422 });
  }
  return Response.json({ ok: true, game: input.game, analysis: { results: [{}] } });
}, async () => {}, () => {}, { ...batch, tasks: tasks.map((task, i) => ({ ...task, requestId: `req-${i}`, body: { game: task.game } })) });
assert.equal(result.completed, 2);
assert.equal(result.total, 3);
assert.equal(publications.at(-1).failed, 1);
assert.deepEqual(publications.map(p => [p.results.length, p.runningGamePks]), [[0, [1]], [1, [2]], [2, [3]], [3, []]], 'Serial settlements and the next start share one durable write');
console.log('PASS: actual workflow publishes first result before next game, continues after 422, preserves final result');

// MLB has two in-flight steps. Finishing the fast one must publish while its
// sibling is held, in both single-league and all-league jobs.
for (const name of ['analyzeBoardWorkflow', 'analyzeAllLeaguesWorkflow']) {
  const published = [];
  let releaseSlow;
  const slow = new Promise(resolve => { releaseSlow = resolve; });
  const mlb = { ...batch, league: 'MLB', tasks: tasks.slice(0, 2).map(task => ({
    ...task, game: { ...task.game, league: 'MLB' }, body: { game: { ...task.game, league: 'MLB' } },
  })) };
  const run = new AsyncFunction('saveAnalysisJobProgress', 'createAnalysisJobProgress', 'FatalError', 'RetryableError', 'getWorkflowMetadata', 'createBackgroundAnalysisAuthorization', 'analyzeRequest', 'sendPush', 'completionMessage', `${workflowSource}\nreturn ${name}(arguments[9]);`);
  const promise = run(async (_id, value) => { published.push(structuredClone(value)); return true; },
    createAnalysisJobProgress, Error, Error, () => ({ workflowRunId: 'run-partial-mlb' }),
    async () => ({ timestamp: '1', signature: 'test' }), async request => {
      const input = await request.json();
      if (input.game.gamePk === 2) { await slow; throw new Error('controlled failure'); }
      return Response.json({ ok: true, game: input.game, analysis: { results: [{}] } });
    }, async () => {}, () => {}, name === 'analyzeBoardWorkflow' ? mlb : { date: batch.date, batches: [mlb, { ...batch, tasks: [] }] });
  await new Promise(setImmediate);
  assert.ok(published.some(value => value.completed === 1 && value.runningGamePks.includes(2)), `${name}: fast result published before slow sibling`);
  releaseSlow();
  const final = await promise;
  const result = final.batches?.[0] || final;
  assert.equal(result.completed, 1);
  assert.equal(result.results.filter(row => !row.ok).length, 1);
  if (final.batches) assert.equal(final.batches.length, 2, 'failed game does not stop next league');
}
console.log('PASS: both workflows publish fast MLB game before held sibling, isolate rejected step and continue later leagues');

// Hold the first game while every later slot turns over. The progress stream
// must expose actual settlements without changing the order of final results.
for (const [name, league] of [['analyzeBoardWorkflow', 'EPL'], ['analyzeAllLeaguesWorkflow', 'UCL']]) {
  const games = [11, 12, 13, 14, 15].map(gamePk => ({ league, game: { gamePk } }));
  const soccer = { league, date: '2026-12-08', tasks: games };
  const finishGame = new Map();
  const started = [], published = [];
  let running = 0, peak = 0;
  async function analyzeSoccer(task) {
    const pk = task.game.gamePk;
    started.push(pk);
    peak = Math.max(peak, ++running);
    try {
      await new Promise(resolve => finishGame.set(pk, resolve));
      if (pk === 13) throw Error('isolated source outage');
      return { ok: true, task, payload: { eventId: pk } };
    } finally { running--; }
  }
  const run = new AsyncFunction('saveAnalysisJobProgress', 'createAnalysisJobProgress', 'getWorkflowMetadata',
    'analyzeSoccerJobTask', 'packSoccerJobResult', 'input', `${workflowSource}\nreturn ${name}(input);`);
  let releaseWrite;
  const heldWrite = new Promise(resolve => { releaseWrite = resolve; });
  const promise = run(async (_id, value) => {
    published.push(structuredClone(value));
    if (value.results.length === 1) await heldWrite;
    return true;
  }, createAnalysisJobProgress, () => ({ workflowRunId: 'run-soccer-progress' }), analyzeSoccer, row => row,
    name === 'analyzeBoardWorkflow' ? soccer : { date: soccer.date, batches: [soccer, { ...batch, tasks: [] }] });
  await new Promise(setImmediate);
  assert.deepEqual(started, [11, 12, 13]);
  for (const pk of [12, 13, 15, 14, 11]) {
    finishGame.get(pk)();
    await new Promise(setImmediate);
    if (pk === 12) assert.deepEqual(started, [11, 12, 13, 14], 'Next game starts while prior progress write is pending');
    if (pk === 13) releaseWrite();
  }
  const final = await promise;
  const result = final.batches?.[0] || final;
  assert.equal(peak, 3);
  assert.deepEqual(result.results.map(row => row.task.game.gamePk), [11, 12, 13, 14, 15]);
  assert.equal(result.completed, 4);
  assert.equal(result.results[2].code, 'BACKGROUND_STEP_FAILED');
  assert.deepEqual(published.map(p => [p.results.map(row => row.task.game.gamePk), p.runningGamePks]), [
    [[], [11, 12, 13]], [[12], [11, 13, 14]], [[12, 13], [11, 14, 15]],
    [[12, 13, 15], [11, 14]], [[12, 13, 14, 15], [11]], [[11, 12, 13, 14, 15], []],
  ]);
  assert.ok(published.slice(1).every((p, i) => p.revision > published[i].revision), 'Out-of-order DB writes are fenced by strict revisions');
  if (final.batches) assert.equal(final.batches[1].total, 0, 'Later leagues continue after a failed soccer game');
}
console.log('PASS: EPL/UCL process at most three games, overlap progress with the next game, preserve fixture order and publish exactly one settlement per game');

// A serial NBA run may cross the source expiry boundary after its first
// success. Exercise both workflow entry points and the real freshness gates.
const { nbaReaderPublicView } = await import('../lib/nba/reader.js');
const { nbaReaderDisplayStatus } = await import('../lib/nba/reader-display.js');
for (const name of ['analyzeBoardWorkflow', 'analyzeAllLeaguesWorkflow']) {
  const run = new AsyncFunction('saveAnalysisJobProgress', 'createAnalysisJobProgress', 'getWorkflowMetadata',
    'analyzeNbaJobTask', 'sleep', 'loadNbaReaderSnapshot', 'nbaReaderPublicView', 'nbaReaderDisplayStatus',
    'input', `${workflowSource}\nreturn ${name}(input);`);
  for (const mode of ['renewed', 'stale', 'started']) {
    const now = Date.now(), iso = delta => new Date(now + delta).toISOString();
    const startTime = iso(mode === 'started' ? -60000 : 3600000);
    const date = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Taipei'}).format(new Date(startTime));
    const nba = {league:'NBA', date, tasks:[1,2,3,4].map(gamePk => ({
      league:'NBA', game:{league:'NBA', gamePk, startTime, gameDate:startTime},
      nbaQuery:{date, id:String(gamePk), observedAt:iso(-120000)},
    }))};
    const calls = [], sleeps = [], reads = [], published = [];
    const expiry = name === 'analyzeBoardWorkflow' ? 'NBA_ANALYSIS_QUOTE_EXPIRED' : 'NBA_ANALYSIS_EXPIRED_DURING_REQUEST';
    const analyze = async task => {
      const pk = task.game.gamePk;
      const retry = calls.includes(pk);
      calls.push(pk);
      const ok = pk === 1 || pk === 4 || (pk === 2 && retry && mode === 'renewed');
      return {task, ok, blocked:!ok, code:ok ? '' : expiry};
    };
    const read = async day => {
      reads.push(day);
      // A fresh scan of an expired source cannot release the pending game.
      const source = iso(mode === 'renewed' && reads.length >= 2 ? -2000 : -240000);
      return {league:'NBA', boardDate:date, readerVersion:'2.1.81', observedAt:iso(-1000), games:[],
        pageActivityAt:source, nbaSourceUpdatedAt:source, nbaSourceUpdateKind:'DOCUMENT_LOAD'};
    };
    const final = await run(async (_id, value) => { published.push(structuredClone(value)); return true; },
      createAnalysisJobProgress, () => ({workflowRunId:'run-nba-refresh'}), analyze,
      async duration => { sleeps.push(duration); }, read, nbaReaderPublicView, nbaReaderDisplayStatus,
      name === 'analyzeBoardWorkflow' ? nba : {date, batches:[nba]});
    const result = final.batches?.[0] || final;
    const attempts = mode === 'renewed' ? 2 : mode === 'stale' ? 7 : 0;
    assert.deepEqual(sleeps, Array(attempts).fill('10s'), name + ' ' + mode + ': bounded wait once per slate');
    assert.deepEqual(reads, Array(attempts).fill(date));
    assert.deepEqual(calls, mode === 'renewed' ? [1,2,2,3,4] : [1,2,3,4]);
    assert.deepEqual(result.results.map(r => r.task.game.gamePk), [1,2,3,4]);
    assert.equal(result.completed, mode === 'renewed' ? 3 : 2);
    assert.equal(result.results[2].code, expiry, 'a later expiry cannot start a second wait');
    assert.deepEqual(published.at(-1).results, result.results);
  }
}
console.log('PASS: NBA waits once for a verified new source, retries only the expired game and preserves prior results');
