import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { loadNbaUpcomingBoard } from '../lib/nba/analysis-ui-policy.js';
import { buildNbaAnalysisBoard } from '../lib/nba/analysis-board.js';
import { LEAGUE_IDS } from '../lib/leagues.js';
import { ACTIVE_ANALYSIS_LEAGUE_IDS as ANALYSIS_LEAGUE_IDS, isSoccerAnalysisLeague } from '../lib/analysis-leagues.js';
import { createAllLeagueAnalysisRun, updateAllLeagueAnalysisLeague, allLeagueStateForDisplay, allLeaguePreflightFailureState } from '../lib/all-league-analysis-v117.js';

const now = Date.parse('2026-10-08T06:30:00Z'); // Taipei afternoon, UTC still October 8.
const today = '2026-10-08', tomorrow = '2026-10-09';
const game = { id: 'nba:espn:game:401999001', sourceId: '401999001', league: 'NBA',
  startTime: '2026-10-09T00:00:00Z', status: 'scheduled', completed: false, timeConfirmed: true,
  away: { id: 'nba:espn:team:2' }, home: { id: 'nba:espn:team:5' } };
const schedule = { league: 'NBA', status: 'ready', data: { games: [game] } };
const fresh = { status: 'fresh', boardDate: tomorrow, observedAt: new Date(now).toISOString(),
  games: [{ boardDate: tomorrow, boardTime: '08:00', away: game.away, home: game.home,
    marketStatus: 'open', fullTotal: { line: '220平', overWater: .94, underWater: .94 } }] };
const stale = { ...fresh, status: 'stale', observedAt: new Date(now - 180001).toISOString() };
const closed = buildNbaAnalysisBoard(today, { ...schedule, data: { games: [] } }, null, now);
const next = buildNbaAnalysisBoard(tomorrow, schedule, fresh, now);
const waiting = buildNbaAnalysisBoard(tomorrow, schedule, stale, now);

async function resolve({ selectedDate = today, manual = false, reader = stale, boards = { [today]: closed, [tomorrow]: next } } = {}) {
  const requests = [];
  const board = await loadNbaUpcomingBoard({ selectedDate, manual, now,
    loadReader: async () => { requests.push('reader'); return reader; },
    loadBoard: async date => { requests.push(date); if (boards[date] instanceof Error) throw boards[date]; return boards[date]; } });
  return { board, requests };
}
assert.equal((await resolve()).board.date, tomorrow, 'stale Reader must not strand completed today');
assert.deepEqual((await resolve()).requests, ['reader', today, tomorrow]);
assert.deepEqual((await resolve({ reader: fresh })).requests, ['reader', today, tomorrow]);
assert.deepEqual((await resolve({ reader: fresh, boards: { [today]: { ...next, date: today, emptyReason: null } } })).requests, ['reader', today], 'a fresh tomorrow pointer cannot skip today upcoming games');
assert.equal((await resolve({ reader: null })).board.date, tomorrow, 'missing Reader still follows the official upcoming slate');
assert.equal((await resolve({ selectedDate: '2026-10-07', reader: null })).board.date, tomorrow, 'automatic stale tab advances to the current Taipei slate first');
assert.deepEqual((await resolve({ manual: true })).requests, [today], 'manual history date remains authoritative');
assert.equal((await resolve({ boards: { [today]: closed, [tomorrow]: waiting } })).board.tasks.length, 0, 'date discovery cannot revive stale quotes');
assert.equal((await resolve({ boards: { [today]: closed, [tomorrow]: waiting } })).board.date, tomorrow);
assert.deepEqual((await resolve({ boards: { [today]: { ...next, date: today, emptyReason: 'no_open_markets' } } })).requests,
  ['reader', today], 'today with upcoming games stays on today even without prices');
assert.equal((await resolve({ boards: { [today]: closed, [tomorrow]: { ...waiting, rows: [], emptyReason: 'no_games' } } })).board.date, today);
assert.equal((await resolve({ boards: { [today]: closed, [tomorrow]: { ...waiting, rows: [{ game: { ...game, league: 'MLB' } }] } } })).board.date, today);
assert.equal((await resolve({ boards: { [today]: closed, [tomorrow]: { ...waiting, rows: [{ game: { ...game, timeConfirmed: false } }] } } })).board.date, today);
await assert.rejects(resolve({ boards: { [today]: closed, [tomorrow]: Error('schedule unavailable') } }), /schedule unavailable/);
for (const [stamp, date, nextDate] of [
  ['2026-10-08T16:01:00Z', '2026-10-09', '2026-10-10'], // Taipei midnight; do not use the UTC day.
  ['2026-12-31T06:30:00Z', '2026-12-31', '2027-01-01'],
  ['2028-02-28T06:30:00Z', '2028-02-28', '2028-02-29'],
]) {
  const board = await loadNbaUpcomingBoard({ selectedDate: date, now: Date.parse(stamp), loadReader: async () => null,
    loadBoard: async value => value === date ? { date, emptyReason: 'no_games' } : {
      date: value, rows: [{ game: { ...game, startTime: `${nextDate}T01:00:00Z` } }], tasks: [] } });
  assert.equal(board.date, nextDate);
}

// Execute the actual entry-point functions, with the same date-bound task used
// by the real board builder; no live analysis or ledger writes.
const read = path => fs.readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
function extract(source, name) {
  const start = source.indexOf(`  async function ${name}(`), end = source.indexOf('\n  }\n', start);
  assert.ok(start >= 0 && end > start); return source.slice(start, end + 4);
}
const calls = [], submissions = [], screen = [], saved = [];
const base = {
  Date, AbortController, readerWait: { current: null }, encodeURIComponent, crypto: globalThis.crypto,
  loadNbaUpcomingBoard: options => loadNbaUpcomingBoard({ ...options, now }),
  api: async (url, options) => {
    calls.push(url);
    if (url === '/api/nba/reader') return stale;
    if (url.includes('analysis-board')) return url.endsWith(today) ? closed : next;
    submissions.push(JSON.parse(options.body)); return { runId: 'test-nba-date' };
  },
  openScopeRef: { current: null }, requestRevision: { current: 0 }, dateRef: { current: today }, jobRef: { current: null },
  explicitDate: { current: false }, operation: { current: false }, notification: { current: null }, busy: false, nbaBatchLoaded: false,
  setDate: date => screen.push(date), onDateChange: date => screen.push(date), setRows: () => {}, setSelected: () => {},
  setReaderStatus: () => {}, setReadOnlyBoard: () => {}, setReaderCoverage: () => {}, setLoading: () => {}, setError: value => { if (value) throw Error(value); },
  setProgress: () => {}, setStarting: () => {}, setMessage: () => {}, setJob: value => saved.push(value),
  store: value => { saved.push(value); return true; }, prepareNbaNotification: () => {},
};
const single = vm.createContext(base), workspace = read('app/nba/main-workspace.js');
vm.runInContext(extract(workspace, 'load') + '\n' + extract(workspace, 'start'), single);
await single.start();
assert.equal(submissions[0].date, tomorrow); assert.equal(submissions[0].tasks[0].nbaQuery.date, tomorrow);
assert.equal(single.dateRef.current, tomorrow); assert.ok(screen.includes(tomorrow));
assert.equal(saved.at(-1).date, tomorrow);

const page = read('app/page.js');
const scopes = [];
const batch = vm.createContext({ ...base, requestJSON: base.api, nbaExplicitDateRef: { current: false },
  setNbaDate: date => screen.push(date), setNbaPreparedScope: scope => scopes.push(scope) });
vm.runInContext(extract(page, 'prepareNbaBatch'), batch);
const prepared = await batch.prepareNbaBatch(today);
assert.equal(prepared.date, tomorrow); assert.equal(prepared.tasks[0].nbaQuery.date, tomorrow);
assert.equal(scopes.at(-1).date, tomorrow, 'all-league preflight updates the NBA screen even with no analyzable prices');
const allSubmissions = [];
Object.assign(batch, {
  LEAGUE_IDS, ANALYSIS_LEAGUE_IDS, isSoccerAnalysisLeague, createAllLeagueAnalysisRun, updateAllLeagueAnalysisLeague, allLeagueStateForDisplay, allLeaguePreflightFailureState,
  nbaDate: today, nbaRunning: false, soccerRunning: false, league: 'MLB', date: today, allLeagueRun: null, allLeagueRunning: false,
  independentRunsRef: { current: new Map() }, manualDateSelectionRef: { current: new Set() },
  leagueDatesRef: { current: Object.fromEntries(LEAGUE_IDS.map(id => [id, today])) },
  currentLeagueRef: { current: 'MLB' }, currentDateRef: { current: today }, requestedRecoveryScopeRef: {},
  readerPollBusyRef: { current: false }, allLeagueBusyRef: { current: false }, operationBusyRef: { current: false },
  analysisGenerationRef: { current: 1 }, restoredBoardNeedsValidationRef: { current: false },
  manualAnalysisScopesRef: { current: new Set() }, submittedAllLeagueRunRef: { current: null },
  requestJSONWithTransientRetry: async () => ({ fresh: false }), loadAllLeagueAnalysisRun: () => null,
  clearAllLeagueBackgroundJobs: () => {}, clearBackgroundJob: () => {}, markAppOperationBusy: () => {},
  setAllLeaguePreparing: () => {}, setNotice: () => {}, setBackgroundJobRevision: () => {},
  publishAllLeagueRun: value => { batch.allLeagueRun = value; },
  prepareSoccerBatch: async (id, date) => ({ league: id, date, tasks: [], preparedBoard: [], emptyReason: 'no_games' }),
  prepareNhlBatch: async date => ({ league: 'NHL', date, tasks: [], preparedBoard: [], emptyReason: 'no_games' }),
  prepareAllLeagueBatch: async (league, date) => ({ league, date, tasks: [], preparedBoard: [], emptyReason: 'no_games' }),
  startBackgroundAnalysisJob: async payload => { allSubmissions.push(payload); return { runId: 'test-all-date' }; },
  saveBackgroundJob: () => true,
});
vm.runInContext(extract(page, 'allLeagueTargetDate') + '\n' + extract(page, 'oneClickAnalyzeAll'), batch);
assert.equal(await batch.oneClickAnalyzeAll(), true);
assert.equal(allSubmissions[0].batches.find(row => row.league === 'NBA').date, tomorrow);
assert.equal(allSubmissions[0].batches.find(row => row.league === 'NBA').tasks[0].nbaQuery.date, tomorrow);
assert.equal(batch.allLeagueRun.leagues.NBA.boardDate, tomorrow);
assert.equal(batch.leagueDatesRef.current.NBA, tomorrow);
assert.ok(batch.manualAnalysisScopesRef.current.has(`NBA:${tomorrow}`));
assert.ok(allSubmissions[0].batches.filter(row => row.league !== 'NBA').every(row => row.date === today));
const dated = [];
const singleGame = vm.createContext({ ...base, dateRef: { current: today }, operation: { current: false },
  load: async (value, options) => { dated.push([value, options.followLatest]); return null; } });
vm.runInContext(extract(workspace, 'start'), singleGame);
await singleGame.start('401999999');
assert.deepEqual(dated, [[today, false]], 'single-game selection stays on its own date');
console.log('NBA upcoming board date PASS: stale/missing/fresh Reader, official next-day slate, manual dates, midnight/year/leap boundaries, freshness and league isolation, real single-league submission and all-league preflight');

// Open mode must use all discovered dates, with one genuine signed task for
// each exact Reader board. A failed day cannot substitute today's prices.
const { loadNbaOpenBoards, nbaOpenRow, nbaDisplayRows, nbaPendingRecheck } = await import('../lib/nba/analysis-ui-policy.js');
const { selectOpenTasks } = await import('../lib/open-board-plan.js');
const { analyzeNbaPreseason } = await import('../lib/nba/preseason-model.js');
const { buildNbaShadowRanking, buildNbaPreviousRanking } = await import('../lib/nba/shadow-ranking.js');
const twoDays = [today, tomorrow];
function scopedBoard(day, id, startTime, boardTime, line) {
  const fixture = { ...game, id: `nba:espn:game:${id}`, sourceId: String(id), taipeiDate: day, startTime,
    seasonType: 'preseason', season: { year: 2027 }, home: { id: 'nba:espn:team:1', abbreviation: 'ATL' },
    away: { id: 'nba:espn:team:29', abbreviation: 'MEM' } };
  const quote = { ...fresh.games[0], league: 'NBA', boardDate: day, boardTime, away: fixture.away, home: fixture.home,
    fullTotal: { line, overWater: .94, underWater: .94 } };
  const board = buildNbaAnalysisBoard(day, { ...schedule, data: { games: [fixture] } },
    { ...fresh, boardDate: day, games: [quote] }, now);
  assert.deepEqual(selectOpenTasks(board, { league: 'NBA', date: day }, now), board.tasks);
  assert.equal(board.tasks.length, 1);
  board.rows[0].result = { ...analyzeNbaPreseason(fixture, { fullTotal: quote.fullTotal }),
    league: 'NBA', gameId: fixture.id, date: day, observedAt: fresh.observedAt };
  return board;
}
const byDay = {
  [today]: scopedBoard(today, 401999010, '2026-10-08T15:30:00Z', '23:30', '232.5'),
  [tomorrow]: scopedBoard(tomorrow, 401999020, '2026-10-08T16:30:00Z', '00:30', '232平'),
};
const requested = [];
const multiBoard = await loadNbaOpenBoards({ dates: [tomorrow, today, tomorrow], now: () => now,
  loadBoard: async d => { requested.push(d); return byDay[d]; } });
assert.deepEqual(requested, twoDays);
assert.deepEqual(multiBoard.rows.map(r => r.game.taipeiDate), twoDays);
assert.deepEqual(multiBoard.rows.map(r => r.quote.fullTotal.line), ['232.5', '232平']);
assert.deepEqual(multiBoard.readerCoverage.missingMarkets.map(r => r.boardDate), twoDays);
assert.equal(multiBoard.readerCoverage.missingMarkets[0].markets.length, 3);
const ranked = buildNbaShadowRanking(multiBoard.rows, twoDays, now);
assert.equal(ranked.currentGames, 2);
assert.equal(ranked.entries.length, 4);
assert.ok(ranked.entries.every((e, i, list) => (!i || list[i-1].score >= e.score)
  && e.line === byDay[e.game.taipeiDate].rows[0].quote.fullTotal.line));
assert.equal(buildNbaShadowRanking(multiBoard.rows, [tomorrow], now).currentGames, 1);
assert.equal(buildNbaShadowRanking([{ ...multiBoard.rows[0], result: multiBoard.rows[1].result }], twoDays, now).entries.length, 0);
const current = multiBoard.rows[0];
// Dec 26: the first read already had a new document compared with the
// persisted result. A later scan of the old source alone is insufficient.
const { waitForNbaReader } = await import('../lib/nba/reader-analysis-wait.js');
const ago = seconds => new Date(now - seconds * 1000).toISOString();
const priorResult = { ...current.result, game: current.game, observedAt: ago(900), generatedAt: ago(850),
  source: { quoteObservedAt:ago(900), quotePageActivityAt:ago(940) },
  persistence: { persisted:true, status:'saved', revision:'c'.repeat(64) } };
const changedSource = { ...current, result:priorResult, nbaSourceUpdatedAt:ago(101), pageActivityAt:ago(101),
  nbaSourceUpdateKind:'DOCUMENT_LOAD' };
const reread = async (row, patch={}, id='') => {
  const controller = new AbortController();
  return waitForNbaReader({ ...byDay[today], rows:[row], ...patch }, id, {
    signal:controller.signal, now:()=>now, delay:async()=>controller.abort(), read:()=>assert.fail('unexpected DB read')
  });
};
for (const kind of ['DOCUMENT_LOAD','NBA_MARKET_CHANGE','NBA_QUOTE_RENDER']) {
  for (const id of ['',current.game.sourceId]) {
    const immediate = await reread({ ...changedSource,nbaSourceUpdateKind:kind },{},id);
    assert.deepEqual(immediate.tasks,byDay[today].tasks);
  }
}
for (const patch of [
  { result:null }, { result:{ ...priorResult,persistence:null } }, { result:{ ...priorResult,generatedAt:ago(20) } },
  { result:{ ...priorResult,gameId:'wrong' } }, { result:{ ...priorResult,source:{ ...priorResult.source,quoteObservedAt:ago(30) } } },
  { nbaSourceUpdateKind:'SCAN' }, { nbaSourceUpdatedAt:null }, { pageActivityAt:ago(1) },
  { pageActivityAt:ago(181),nbaSourceUpdatedAt:ago(181) }, { nbaSourceUpdatedAt:ago(940), pageActivityAt:ago(940) },
  { pageActivityAt:ago(-1),nbaSourceUpdatedAt:ago(-1) }, { canAnalyze:false }, { readOnly:true },
  { result:{ ...priorResult, observedAt:ago(70), source:{quoteObservedAt:ago(70),quotePageActivityAt:ago(101)} } },
]) assert.equal((await reread({ ...changedSource,...patch })).tasks,undefined);
for (const patch of [{readerStatus:'stale'}, {readerUpdateRequired:true}, { rows:[changedSource,changedSource] },
  { tasks:[...byDay[today].tasks,...byDay[today].tasks] }, { tasks:byDay[tomorrow].tasks },
  { observedAt:ago(1) }, {league:'MLB'}, {date:tomorrow}]) assert.equal((await reread(changedSource,patch)).tasks,undefined);
console.log('PASS saved NBA analysis uses a verified replacement capture once, never a repeated scan of the same source');
assert.equal(nbaOpenRow(current, [tomorrow], now), false);
assert.equal(nbaOpenRow(current, twoDays, now + 180001), false);
for (const patch of [{ canAnalyze: false }, { readOnly: true }, { quote: null },
  { quote: { ...current.quote, marketStatus: 'locked' } }, { quote: { ...current.quote, boardDate: tomorrow } },
  { game: { ...current.game, startTime: fresh.observedAt } }, { game: { ...current.game, league: 'MLB' } }]) {
  assert.equal(nbaOpenRow({ ...current, ...patch }, twoDays, now), false);
}
for (const invalid of [null, { ...byDay[today], readOnly: true }, { ...byDay[today], readerStatus: 'stale' },
  { ...byDay[today], rows: [current, current] }, byDay[tomorrow]]) {
  const partial = await loadNbaOpenBoards({ dates: twoDays, now: () => now,
    loadBoard: async day => { if (day === tomorrow) return byDay[tomorrow]; if (invalid) return invalid; throw Error('outage'); } });
  assert.deepEqual(partial.rows.map(r => r.game.taipeiDate), [tomorrow]);
  if (invalid?.readerStatus === 'stale') {
    assert.deepEqual(partial.readerCoverage.staleDays, [{date:today,observedAt:invalid.observedAt}]);
    assert.equal(partial.readerStatus,'fresh');
    assert.equal(partial.readerCoverage.status,'PARTIAL');
  } else assert.ok(partial.readerCoverage.errors.length);
}
const staleOpen = await loadNbaOpenBoards({ dates: [today], now: () => now,
  loadBoard: async day => ({ ...byDay[day], readerStatus:'stale', observedAt:stale.observedAt }) });
assert.equal(staleOpen.readerStatus, 'stale');
assert.deepEqual(staleOpen.rows, []);
assert.equal(staleOpen.previousRows.length, 1);
const expired = nbaDisplayRows(multiBoard.rows, twoDays, now + 180001);
assert.deepEqual(expired.map(row => row.game.taipeiDate), twoDays);
assert.equal(buildNbaShadowRanking(expired, twoDays, now).entries.length, 0);
assert.deepEqual(buildNbaPreviousRanking(expired, twoDays, now + 180001).entries.map(e => [e.line, e.water, e.score]),
  ranked.entries.map(e => [e.line, e.water, e.score]));
assert.ok(expired.every(r => r.awaitingQuote && r.quote === null && r.canAnalyze === false && !nbaOpenRow(r, twoDays, now)));
assert.equal(nbaDisplayRows(expired, twoDays, Date.parse(current.game.startTime)).length, 1);
assert.ok(multiBoard.rows.every(r => r.quote && r.canAnalyze && !r.awaitingQuote));
const sourceExpired = { ...current, canAnalyze:false, pageActivityAt:stale.observedAt, nbaSourceUpdatedAt:stale.observedAt };
const refresh = rows => loadNbaOpenBoards({ dates: twoDays, now: () => now,
  loadBoard: async day => day === today ? { ...byDay[today], rows, readerStatus:'stale' } : byDay[tomorrow] });
const mixed = await refresh([sourceExpired]);
assert.deepEqual(mixed.rows.map(r => r.game.taipeiDate), [tomorrow]);
assert.equal(mixed.previousRows[0].result, current.result);
assert.deepEqual(mixed.previousRows.map(r => [r.quote,r.canAnalyze,r.awaitingQuote]), [[null,false,true]]);
assert.equal(buildNbaShadowRanking([...mixed.rows,...mixed.previousRows], twoDays, now).currentGames, 1);
for (const changed of [[sourceExpired, sourceExpired], ...[
  { quote: { ...current.quote, marketStatus:'locked' } }, { quote: { ...current.quote, league:'MLB' } },
  { quote: { ...current.quote, away:current.quote.home } }, { quote: { ...current.quote, boardDate:tomorrow } },
  { game: { ...current.game, completed:true } }, { scheduleVerified:false }, { readOnly:true },
].map(patch => [{ ...sourceExpired,...patch }])]) assert.deepEqual((await refresh(changed)).previousRows, []);
assert.deepEqual(staleOpen.readerCoverage.staleDays, [{ date:today, observedAt:stale.observedAt }]);
const openCtx = vm.createContext({ ...base, rowsRef:{current:[]}, setNow() {}, loadNbaOpenBoards: args => loadNbaOpenBoards({ ...args, now: () => now }),
  sameNbaAnalysisGame: (a, b) => a.id === b.id, openScopeRef: { current: { dates: twoDays } },
  dateRef: { current: today }, requestRevision: { current: 0 },
  api: async url => byDay[url.split('=')[1]], setRows: update => { openCtx.rows = update([]); } });
vm.runInContext(extract(workspace, 'load'), openCtx);
await openCtx.load(today);
assert.deepEqual(openCtx.rows.map(row => row.game.taipeiDate), twoDays);
const selectedGame = byDay[tomorrow].rows[0].game;
assert.equal((await openCtx.load(tomorrow, { selectedGame })).date, tomorrow);
assert.equal(openCtx.rows.length, 2, 'a single-game refresh must not replace the other date');
openCtx.openScopeRef.current.dates = [today];
await assert.rejects(openCtx.load(tomorrow, { selectedGame }), /盤口已關閉/);
await openCtx.load(today);
assert.deepEqual(openCtx.rows.map(row => row.game.taipeiDate), [today]);
console.log('PASS NBA open mode across midnight, partial lines, day failures, eligibility, ranking and single-game readback');

const awaitingCheck = nbaPendingRecheck(current);
assert.deepEqual(nbaDisplayRows([awaitingCheck], twoDays, now), [awaitingCheck]);
assert.equal(awaitingCheck.observedAt,null, 'recheck is not a stale-data event');
assert.equal(awaitingCheck.result,current.result);
assert.equal(awaitingCheck.quote,null);
assert.equal(nbaOpenRow(awaitingCheck,twoDays,now),false);
assert.equal(buildNbaShadowRanking([awaitingCheck],twoDays,now).entries.length,0);
assert.equal(buildNbaPreviousRanking([awaitingCheck],twoDays,now).entries.length,
  buildNbaShadowRanking([current],twoDays,now).entries.length);
const disrupted = (issue, previous = [awaitingCheck], time = now) => loadNbaOpenBoards({
  dates: twoDays, previous, now:()=>time, loadBoard: async day => {
    if (day === tomorrow) return byDay[day];
    if (issue instanceof Error) throw issue;
    return issue;
  },
});
for (const error of [new TypeError('network'), Object.assign(Error(), {status:503}), Object.assign(Error(),{name:'TimeoutError'})]) {
  const held = await disrupted(error);
  assert.deepEqual(held.rows.map(r=>r.game.taipeiDate),[tomorrow]);
  assert.deepEqual(held.previousRows.map(r=>[r.game.id,r.canAnalyze,r.quote]),[[current.game.id,false,null]]);
  assert.deepEqual(held.readerCoverage.staleDays,[]);
  assert.equal(held.previousRows[0].result,current.result);
}
for (const bad of [401,403,409]) assert.deepEqual((await disrupted(Object.assign(Error(),{status:bad}))).previousRows,[]);
assert.deepEqual((await disrupted(Object.assign(Error(),{status:503,code:'NBA_SCHEDULE_UNAVAILABLE'}))).previousRows,[]);
assert.deepEqual((await disrupted(new TypeError(),[awaitingCheck],Date.parse(current.game.startTime))).previousRows.map(r => r.game.taipeiDate),[tomorrow],
  "the first game must drop at tipoff, tomorrow remains as expired history");
assert.deepEqual((await disrupted({...byDay[today],rows:[]})).previousRows,[]);
assert.deepEqual((await disrupted(byDay[today])).previousRows,[]);
console.log('PASS NBA single-game recheck and temporary outage retain only verified history, never a live price');
