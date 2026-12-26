import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { ACTIVE_ANALYSIS_LEAGUE_IDS, ANALYSIS_LEAGUE_IDS, analysisBatchScope, analysisLeagueIdsForRun, isAnalysisLeagueId, isSoccerAnalysisLeague } from '../lib/analysis-leagues.js';
import { LEAGUE_IDS, requestedLeagueId, leagueCanAnalyze } from '../lib/leagues.js';
import { cloudBetLeagueCanWrite } from '../lib/cloud-bet-store.js';
import { buildNbaAnalysisBoard } from '../lib/nba/analysis-board.js';
import { normalizeSoccerAnalysisTasks } from '../lib/soccer/analysis-job.js';
import { normalizeNhlAnalysisTasks } from '../lib/nhl/analysis-job.js';
import { normalizeNbaAnalysisTasks, analyzeNbaJobTask } from '../lib/nba/analysis-job.js';
import { mergeNbaAnalysisResults, nbaResultQuoteCurrent } from '../lib/nba/analysis-job-display.js';
import { createAllLeagueAnalysisRun, updateAllLeagueAnalysisLeague, allLeagueAnalysisProgress } from '../lib/all-league-analysis-v117.js';
import { createAnalysisJobProgress } from '../lib/analysis-job-progress.js';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const strip = text => text.replace(/^import[\s\S]*?;\n/gm, '').replace(/export /g, '');
const legacyLeagues = ['MLB', 'NPB', 'KBO', 'CPBL', 'NBA', 'NHL'];
const date = '2026-10-05', now = Date.parse('2026-10-05T00:00:00Z'), observedAt = new Date(now).toISOString();
const team = id => ({ id: `nba:espn:team:${id}`, league: 'NBA', sourceId: String(id) });
const game = { id: 'nba:espn:game:401999001', sourceId: '401999001', gamePk: 401999001, league: 'NBA', leagueId: 'NBA',
  season: { year: 2027 }, seasonType: 'preseason', startTime: '2026-10-05T01:00:00Z',
  timeConfirmed: true, status: 'scheduled', completed: false, away: team(2), home: team(5) };
const quote = { boardDate: date, boardTime: '09:00', away: game.away, home: game.home, marketStatus: 'open', fullTotal: { line: '220+50', overWater: .94, underWater: .96 } };
const schedule = { league: 'NBA', status: 'ready', qa: { status: 'WARNING' }, data: { games: [game] } };
const reader = { league: 'NBA', status: 'fresh', observedAt, pageActivityAt: observedAt, games: [quote] };
const board = buildNbaAnalysisBoard(date, schedule, reader, now);
assert.equal(board.tasks.length, 1); assert.equal(board.tasks[0].nbaQuery.date, date);
assert.equal(buildNbaAnalysisBoard(date, schedule, { ...reader, observedAt: new Date(now - 180001).toISOString() }, now).tasks.length, 0);
assert.equal(buildNbaAnalysisBoard(date, schedule, { ...reader, games: [{ ...quote, fullTotal: null, firstHalfTotal: quote.fullTotal }] }, now).tasks.length, 1);
assert.equal(buildNbaAnalysisBoard(date, schedule, { ...reader, games: [{ ...quote, marketStatus: 'locked' }] }, now).tasks.length, 0);
for (const [availabilityEvidence, reason] of [
  ['EXPLICIT_SOURCE_LOCK', '來源標記鎖盤'],
  ['NO_PARSED_MARKETS', '尚未讀到有效盤口，來源是否鎖盤未確認'],
  [undefined, '來源標記鎖盤，是否真鎖未確認'],
]) {
  const locked = { ...quote, marketStatus: 'locked', fullTotal: null,
    ...(availabilityEvidence === undefined ? {} : { availabilityEvidence }) };
  const classified = buildNbaAnalysisBoard(date, schedule, { ...reader, games: [locked] }, now);
  assert.equal(classified.rows[0].reason, reason);
  assert.equal(classified.rows[0].canAnalyze, false); assert.equal(classified.tasks.length, 0);
}
const absentMarkets = buildNbaAnalysisBoard(date, schedule, { ...reader, games: [{ ...quote, fullTotal: null }] }, now);
assert.equal(absentMarkets.rows[0].reason, '等待有效盤口同步');
assert.equal(absentMarkets.tasks.length, 0, 'status wording cannot change analysis eligibility');
assert.equal(buildNbaAnalysisBoard(date, { ...schedule, data: { games: [{ ...game, status: 'live' }] } }, reader, now).emptyReason, 'no_games');
assert.equal(buildNbaAnalysisBoard(date, schedule, null, now).emptyReason, 'no_open_markets');
assert.throws(() => buildNbaAnalysisBoard(date, { ...schedule, qa: { status: 'BLOCK' } }, reader, now));
assert.throws(() => buildNbaAnalysisBoard('2026-02-30', schedule, reader, now));
const task = normalizeNbaAnalysisTasks([{ ...board.tasks[0], actualMarkets: [{ line: '999' }], body: { score: 9999 }, executable: true }], date)[0];
assert.deepEqual(Object.keys(task).sort(), ['game', 'league', 'nbaQuery']);
assert.throws(() => normalizeNbaAnalysisTasks([{ ...task, game: { ...game, gamePk: 5 } }], date));
assert.throws(() => normalizeNbaAnalysisTasks([{ ...task, nbaQuery: { ...task.nbaQuery, date: '2026-10-06' } }], date));
const payload = { league: 'NBA', modelVersion: 'nba-total-pace-rest-v1', status: 'ready', game, gameId: game.id, date, observedAt, executable: false,
  prediction: { home: 110, away: 110, baseTotal: 220, total: 219, correction: -1 },
  assessment: { positiveExpectedNet: -3, negativeExpectedNet: 1, direction: 'under' }, quote: quote.fullTotal };
const fresh = { ...task, nbaQuery: { ...task.nbaQuery, observedAt: new Date(now + 1000).toISOString() } };
const ready = await analyzeNbaJobTask(task, async query => { assert.deepEqual(query, fresh.nbaQuery); return { ...payload, observedAt: query.observedAt }; }, async () => ({ tasks: [fresh] }));
assert.equal(ready.ok, true); assert.equal(ready.task.nbaQuery.observedAt, fresh.nbaQuery.observedAt);
assert.equal(ready.saved, false);
const savedJob = await analyzeNbaJobTask(task, async (query, options) => {
  assert.equal(options.expectedGame,task.game);
  return {...payload, observedAt:query.observedAt, persistence:{persisted:true,status:'saved'}};
}, async () => ({tasks:[fresh]}));
assert.equal(savedJob.saved,true);
const insufficient = await analyzeNbaJobTask(task, async () => ({ ...payload, status: 'insufficient', prediction: null, assessment: null, training: { availableGames: 0 } }), async () => ({ tasks: [task] }));
assert.equal(insufficient.ok, false); assert.equal(insufficient.status, 422); assert.equal(insufficient.blocked, true);
// The board may change after a worker has started, not just while it was queued.
const repriced = buildNbaAnalysisBoard(date, schedule, { ...reader, games: [{ ...quote,
  fullRunline: { line: '1-50', lineSide: 'home', awayWater: .95, homeWater: .95 },
}] }, now).tasks[0];
const changed = { status: 'blocked', issues: [{ code: 'NBA_ANALYSIS_QUOTE_CHANGED' }] };
for (const second of ['ready', 'moved-again', 'market-closed']) {
  let reads = 0;
  const attempts = [];
  const result = await analyzeNbaJobTask(task, async query => {
    attempts.push(query.quoteFingerprint);
    return attempts.length === 2 && second === 'ready' ? { ...payload, observedAt: query.observedAt } : changed;
  }, async () => ({ tasks: ++reads === 1 ? [task] : second === 'market-closed' ? [] : [repriced] }));
  assert.equal(reads, 2);
  assert.deepEqual(attempts, second === 'market-closed' ? [task.nbaQuery.quoteFingerprint] :
    [task.nbaQuery.quoteFingerprint, repriced.nbaQuery.quoteFingerprint]);
  assert.equal(result.ok, second === 'ready');
  assert.equal(result.task.nbaQuery.quoteFingerprint, attempts.at(-1));
}
const readyOriginal = { ...ready, payload, task };
let display = mergeNbaAnalysisResults({ league: 'NBA', date, results: [readyOriginal] }, board.rows, date);
assert.equal(display[0].result.prediction.total, 219); assert.equal(nbaResultQuoteCurrent(display[0], now), true);
assert.equal(nbaResultQuoteCurrent(display[0], now + 180001), false);
assert.equal(nbaResultQuoteCurrent({ ...display[0], quote: { ...quote, fullTotal: { ...quote.fullTotal, line: '225' } } }, now), false);
assert.throws(() => mergeNbaAnalysisResults({ league: 'MLB', date, results: [readyOriginal] }, [], date));
assert.throws(() => mergeNbaAnalysisResults({ league: 'NBA', date, results: [readyOriginal, readyOriginal] }, [], date));
assert.throws(() => mergeNbaAnalysisResults({ league: 'NBA', date, results: [{ ...readyOriginal, payload: { ...payload, executable: true } }] }, [], date));
assert.throws(() => mergeNbaAnalysisResults({ league: 'NBA', date, results: [{ ...readyOriginal, payload: { ...payload, observedAt: 'other' } }] }, [], date));
display = mergeNbaAnalysisResults({ league: 'NBA', date, results: [insufficient] }, [], date);
assert.equal(display[0].jobState, 'insufficient');

const run = createAllLeagueAnalysisRun(date);
assert.deepEqual(Object.keys(run.leagues), ANALYSIS_LEAGUE_IDS);
assert.equal(allLeagueAnalysisProgress(updateAllLeagueAnalysisLeague(run, 'NBA', { status: 'partial' })).partial, 1);
assert.deepEqual(analysisLeagueIdsForRun({ leagues: Object.fromEntries(LEAGUE_IDS.map(id => [id, {}])) }), LEAGUE_IDS);
assert.equal(requestedLeagueId('NBA'), null); assert.equal(leagueCanAnalyze('NBA'), false); assert.equal(cloudBetLeagueCanWrite('NBA'), false);

// Execute the REAL job API with isolated workflow/storage/provider adapters.
const submitted = []; let authorized = true;
const route = vm.createContext({ Request, Response, URL, NextResponse: Response, crypto: globalThis.crypto, Date,
  cleanText: (v, max = 1000) => String(v || '').slice(0, max), isLeagueId: v => LEAGUE_IDS.includes(v),
  isAnalysisLeagueId, ANALYSIS_LEAGUE_IDS, analysisBatchScope, isSoccerAnalysisLeague, normalizeSoccerAnalysisTasks, normalizeNbaAnalysisTasks, normalizeNhlAnalysisTasks,
  requireApiAuth: async () => authorized ? null : Response.json({}, { status: 401 }), validateSameOrigin: () => true,
  checkRateLimit: () => ({ allowed: true }), validAnalysisJobRequestKey: () => false,
  readJsonBody: request => request.json(), deviceHash: () => null, readCookie: () => '', PUSH_COOKIE: 'unused',
  analyzeAllLeaguesWorkflow: 'all', analyzeBoardWorkflow: 'one',
  start: async (workflow, input) => { submitted.push({ workflow, input: input[0] }); return { runId: 'run-nba-isolated' }; },
  failAnalysisJobRequest: async () => {},
});
vm.runInContext(strip(read('app/api/analysis-jobs/route.js')) + '\nthis.post=POST;', route);
const post = body => route.post(new Request('https://fixture.test/api/analysis-jobs', { method: 'POST', body: JSON.stringify(body) }));
const batches = legacyLeagues.map(league => ({ league, date, tasks: league === 'NBA' ? [task] : [], emptyReason: league === 'NBA' ? null : 'no_games' }));
assert.equal((await post({ mode: 'all-leagues', date, batches })).status, 202);
assert.equal(submitted[0].input.batches.length, 6); assert.equal(submitted[0].input.batches[0].league, 'NBA');
assert.equal((await post({ league: 'NBA', date, tasks: [task] })).status, 202);
assert.equal(submitted[1].input.league, 'NBA');
assert.equal((await post({ mode: 'all-leagues', date, batches: [...batches, batches[0]] })).status, 400);
const activeBatches = ACTIVE_ANALYSIS_LEAGUE_IDS.map(league => batches.find(batch => batch.league === league) || ({ league, date, tasks: [], emptyReason: 'no_games' }));
assert.equal((await post({ mode: 'all-leagues', date, requestedLeagues: ACTIVE_ANALYSIS_LEAGUE_IDS, batches: activeBatches })).status, 202);
assert.equal(submitted.at(-1).input.preflightFailures, 0, 'seven active batches must not invent a retired NHL failure');
assert.equal((await post({ mode: 'all-leagues', date, requestedLeagues: ACTIVE_ANALYSIS_LEAGUE_IDS, batches: activeBatches.slice(1) })).status, 202);
assert.equal(submitted.at(-1).input.preflightFailures, 1, 'one failed active preflight is counted once');
assert.equal((await post({ mode: 'all-leagues', date, requestedLeagues: ['EPL'], batches: activeBatches })).status, 400);
assert.equal((await post({ mode: 'all-leagues', date, requestedLeagues: ['NBA', 'NBA'], batches: activeBatches })).status, 400);
assert.equal((await post({ mode: 'all-leagues', date, requestedLeagues: ACTIVE_ANALYSIS_LEAGUE_IDS, batches })).status, 400, 'submitted leagues must stay within the declared scope');
assert.equal((await post({ league: 'NBA', date, tasks: [{ ...task, nbaQuery: { ...task.nbaQuery, date: '2026-10-06' } }] })).status, 400);
authorized = false; assert.equal((await post({ league: 'NBA', date, tasks: [task] })).status, 401);

// Real workflow continues through NBA insufficient/error to all baseball groups.
const publications = []; let nbaCalls = 0;
const workflow = vm.createContext({ Request, Response, FatalError: Error, RetryableError: Error, isAnalysisLeagueId, isSoccerAnalysisLeague, ANALYSIS_LEAGUE_IDS,
  getWorkflowMetadata: () => ({ workflowRunId: 'run-unified-isolated' }), createAnalysisJobProgress,
  saveAnalysisJobProgress: async (_id, data) => { publications.push(structuredClone(data)); return true; },
  analyzeNbaJobTask: async () => { nbaCalls++; if (nbaCalls === 2) throw new Error('controlled NBA source failure'); return insufficient; },
  createBackgroundAnalysisAuthorization: async () => ({ timestamp: '1', signature: 'fixture' }),
  analyzeRequest: async request => { const body = await request.json(); return Response.json({ ok: true, game: body.game, analysis: { results: [{}] } }); },
});
vm.runInContext(strip(read('workflows/analyze-board.js')) + '\nthis.all=analyzeAllLeaguesWorkflow;', workflow);
const input = { date, batches: [{ league: 'NBA', date, tasks: [task, { ...task, game: { ...game, gamePk: 401999002 } }] }, ...LEAGUE_IDS.map((league, index) => ({ league, date, tasks: [{ game: { gamePk: index + 1 }, requestId: `test-${index}`, body: { game: { gamePk: index + 1 } } }] }))] };
const output = await workflow.all(input);
assert.equal(output.batches.length, 5); assert.equal(output.batches[0].results.length, 2); assert.equal(output.batches[0].completed, 0);
assert.equal(output.batches.slice(1).every(batch => batch.completed === 1), true);
const nbaTasks = input.batches[0].tasks;
assert.deepEqual(
  publications.filter(p => p.league === 'NBA').map(p => [p.results.length, p.runningGamePks]),
  [[0, [nbaTasks[0].game.gamePk]], [1, [nbaTasks[1].game.gamePk]], [2, []]],
  'Serial NBA progress publishes each settled result and the next active game together',
);
assert.equal(publications.at(-1).league, 'CPBL');
const page = read('app/page.js');
assert.match(page, /<NbaMainWorkspace\b[^>]*active=\{nbaSelected\}/);
assert.match(page, /<NbaMainWorkspace\b[^>]*openScope=\{openBoards\.scope\('NBA'\)\}/);
assert.ok(!page.includes('<NbaEntry/>'));
assert.ok(page.includes('ANALYSIS_LEAGUE_IDS.map(async id'));
assert.ok(read('app/nba/page.js').includes("redirect('/?sport=NBA')"));
// Execute the actual client state initializer: taipeiDate requires an explicit timestamp.
const nbaWorkspace = read('app/nba/main-workspace.js');
const dateInitializer = nbaWorkspace.match(/const \[selectedDate, setDate\] = useState\((.*)\);/)[1];
const { taipeiDate } = await import('../lib/nba/identity.js');
const initializedDate = vm.runInNewContext(dateInitializer, { taipeiDate, Date })();
assert.match(initializedDate, /^\d{4}-\d{2}-\d{2}$/);
console.log('Unified NBA analysis PASS: six-league submission, NBA-first latest-server-quote execution, per-game progress, insufficient/error isolation, identity/date/quote binding, result recovery and baseball ledger boundaries');
