import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { NBA_TEAM_LABELS, nbaGameCompetitionLabel, nbaCupFinalLabel } from '../lib/nba/labels.js';
import { nbaResultQuoteCurrent, validNbaJob, isNbaOpeningModelVersion } from '../lib/nba/analysis-job-display.js';
import { nbaMarketDisplayState } from '../lib/nba/market-display-state.js';
import { buildNbaAnalysisCapture, restoreNbaAnalysisBoard } from '../lib/nba/analysis-journal.js';
import { nbaMarketScore, nbaMissingScoreReason } from '../lib/nba/market-score.js';
import { matchNbaReaderGame, nbaReaderDisplayStatus } from '../lib/nba/reader-display.js';
import { regularMarket } from '../lib/nba/regular-markets.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';
import { buildNbaShadowRanking, buildNbaPreviousRanking, buildNbaShadowOrder, NBA_RANK_MARKETS } from '../lib/nba/shadow-ranking.js';
import { ALL_LEAGUE_TERMINAL_STATUSES, allLeaguePreflightFailureState } from '../lib/all-league-analysis-v117.js';

const source = fs.readFileSync('app/nba/main-workspace.js', 'utf8');
const compiled = await transform(source.replace(/^import .*;\n/gm, '')
  .replace('export function NbaGameCard', 'function NbaGameCard')
  .replace('export default function NbaMainWorkspace', 'function NbaMainWorkspace')
  + '\nglobalThis.Card=NbaGameCard;globalThis.Main=NbaMainWorkspace;', {
  filename: 'nba-schedule-readonly-shipped.jsx',
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  module: { type: 'commonjs' },
});
const date = '2026-10-29', now = Date.parse('2026-10-28T21:20:00Z'), at = new Date(now).toISOString();
const team = (id, abbreviation) => ({ id: `nba:espn:team:${id}`, sourceId: String(id), abbreviation, league: 'NBA' });
const game = { id: 'nba:espn:game:401909881', sourceId: '401909881', league: 'NBA', taipeiDate: date,
  season: { year: 2027, type: 'regular' }, seasonType: 'regular', neutralSite: false,
  startTime: '2026-10-28T23:00:00.000Z', status: 'scheduled', completed: false, timeConfirmed: true,
  away: team(14, 'MIA'), home: team(1, 'ATL') };
const quote = { fullRunline: { line: '2+25', lineSide: 'home', homeWater: .95, awayWater: .95 } };
const result = { ...analyzeNbaOpening(game, quote), league: 'NBA', gameId: game.id, date,
  game, observedAt: at, generatedAt: at, persistence: { persisted: true } };
const row = { game, quote, canAnalyze: true, observedAt: at, pageActivityAt: at, result, jobState: 'ready' };
const original = JSON.stringify(result);
let stateOverrides = {}, stateIndex = 0;
const scope = { React, NBA_TEAM_LABELS, nbaGameCompetitionLabel, nbaResultQuoteCurrent, nbaMarketDisplayState, nbaMarketScore, nbaMissingScoreReason, validNbaJob,
  taipeiDate: () => date, dynamic: () => () => null,
  useState: initial => { const index = stateIndex++; return [Object.hasOwn(stateOverrides, index)
    ? stateOverrides[index] : typeof initial === 'function' ? initial() : initial, () => {}]; },
  useEffect: () => {}, useMemo: callback => callback(), useRef: initial => ({ current: initial }),
  buildNbaBetReminder: () => ({ candidates: [], quotesCurrent: false, analysisGameCount: 0 }),
  nbaOpeningMarketCoverage: () => ({}),
  NbaBetRecordButton: ({ entry, allowNew = true }) => React.createElement('button', { 'data-test': 'record',
    'data-line': entry.line, 'data-side': entry.side, 'data-line-side': entry.lineSide, 'data-water': entry.water,
    'data-allow-new': allowNew, 'data-analysis-revision': entry.analysisRevision }, '紀錄實際下注'),
  NbaBetRecordProvider: ({ children }) => React.createElement(React.Fragment, null, children),
  NbaBetRecords: () => null, NbaShadowRanking: () => null, AnalysisNotificationControl: () => null, AllLeagueProgress: () => null,
};
vm.createContext(scope); vm.runInContext(compiled.code, scope);
const card = value => renderToStaticMarkup(React.createElement(scope.Card, { row: value, now, busy: false, onAnalyze: () => {} }));
const freshMarkup = card(row);
assert.match(freshMarkup, /data-test="record"/);
assert.doesNotMatch(freshMarkup, /已保存分析｜賽程待核對/);
assert.match(freshMarkup, /<button class="secondary">重新分析這一場<\/button>/);
assert.doesNotMatch(freshMarkup, /data-analysis-revision/, 'an analysis without a receipt must not invent a revision');

// The original save receipt and the database-restored view identify the same
// market. Neither an unrelated quote change nor a re-render can reassign it.
const { persistence: ignored, ...analysis } = result;
const capture = buildNbaAnalysisCapture({ ...analysis, quoteHash: 'a'.repeat(64) });
const capturedAt = new Date(now + 1000).toISOString();
const direct = { ...row, result: { ...analysis, persistence: { persisted: true, status: 'saved', capturedAt, revision: capture.revision } } };
const recovered = await restoreNbaAnalysisBoard({ date, league: 'NBA', rows: [{ ...row, result: null }] },
  { db: async () => [{ ...capture, captured_at: capturedAt }] });
assert.equal(recovered.savedAnalysisStatus, 'ready');
for (const sourceRow of [direct, recovered.rows[0]]) {
  assert.equal(card(sourceRow).split(`data-analysis-revision="${capture.revision}"`).length - 1, 2);
  const entries = buildNbaShadowRanking([sourceRow], date, now).entries;
  assert.equal(entries.length, 2);
  assert.ok(entries.every(e => e.analysisRevision === capture.revision));
  const retained = { ...sourceRow, scheduleVerified: false, readOnly: true };
  assert.doesNotMatch(card(retained), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, quote: { fullRunline: { ...quote.fullRunline, homeWater: .971 } } }), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, quote: { fullRunline: { ...quote.fullRunline, lineSide: 'away' } } }), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, game: { ...game, startTime: '2026-10-28T23:01:00Z' } }), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, game: { ...game, home: game.away, away: game.home } }), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, result: { ...sourceRow.result, date: '2026-10-30' } }), /data-analysis-revision/);
  assert.doesNotMatch(card({ ...sourceRow, result: { ...sourceRow.result, game: { ...game, league: 'MLB' } } }), /data-analysis-revision/);
}
assert.doesNotMatch(card({ ...direct, result: { ...direct.result, persistence: { ...direct.result.persistence, persisted: false } } }), /data-analysis-revision/);

// A newer Reader price owns the headline and the manual record contract. The
// previous estimates must stay attached to the earlier price in a closed detail.
const changedMargin = { line: '3-50', lineSide: 'away', homeWater: .937, awayWater: .945 };
const primaryMarket = (markup, label) => markup.split(`<h3>${label}｜`)[1].split('<h3>')[0].split('<summary>上次分析｜')[0];
const moved = card({ ...row, quote: { fullRunline: changedMargin } });
const primary = primaryMarket(moved, '全場讓分');
assert.match(primary, /^3-50｜客隊讓分/);
assert.match(primary, /水位 0\.945/);
assert.match(primary, /水位 0\.937/);
assert.doesNotMatch(primary, /2\+25|估計勝率|>W /);
assert.match(primary, /data-line="3-50" data-side="away" data-line-side="away" data-water="0.945" data-allow-new="true"/);
assert.match(moved, /<details class="rankingDetails"><summary>上次分析｜2\+25｜主隊讓分<\/summary>/);
assert.match(moved.split('<summary>上次分析｜')[1], /估計勝率/);
assert.match(moved.split('<summary>上次分析｜')[1], /水位 0\.950/);
const changedWater = card({ ...row, quote: { fullRunline: { ...quote.fullRunline, homeWater: .951 } } });
assert.doesNotMatch(primaryMarket(changedWater, '全場讓分'), /估計勝率/);
assert.match(primaryMarket(changedWater, '全場讓分'), /水位 0\.951/);
const missing = card({ ...row, quote: null });
assert.match(primaryMarket(missing, '全場讓分'), /^—/);
assert.doesNotMatch(missing, /data-allow-new="true"/);
assert.match(missing, /data-allow-new="false"/);
const legacyQuote = { line: '213平', overWater: .915, underWater: .955 };
const legacy = { status: 'ready', quote: legacyQuote, observedAt: at, assessment: { positiveExpectedNet: 5, negativeExpectedNet: -4 } };
const liveTotal = { line: '214+25', overWater: .885, underWater: .995 };
const changedTotal = card({ ...row, result: legacy, quote: { fullTotal: liveTotal } });
assert.match(primaryMarket(changedTotal, '全場大小'), /^214\+25/);
assert.match(primaryMarket(changedTotal, '全場大小'), /data-line="214\+25" data-side="under" data-water="0.995" data-allow-new="true"/);
assert.doesNotMatch(primaryMarket(changedTotal, '全場大小'), /每 100 元淨額/);
assert.match(changedTotal.split('<summary>上次分析｜213平')[1], /每 100 元淨額 5.00 元/);
assert.match(primaryMarket(card({ ...row, result: legacy, quote: { fullTotal: legacyQuote } }), '全場大小'), /每 100 元淨額 5.00 元/);

// The persisted market owns a quote even when the current board has none.
// Read-only behavior must gate those archived prices, not just row.quote.
for (const flags of [{ readOnly: true }, { scheduleVerified: false }, { readOnly: true, scheduleVerified: false }]) {
  for (const currentQuote of [null, quote]) {
    const markup = card({ ...row, ...flags, quote: currentQuote, canAnalyze: true });
    assert.match(markup, /已保存分析｜賽程待核對/);
    assert.match(markup, /目前賽程與盤口尚未核對/);
    assert.match(markup, /全場讓分｜2\+25/);
    assert.match(markup, /水位 0\.95/);
    assert.doesNotMatch(markup, /data-test="record"|紀錄實際下注/);
    assert.match(markup, /<button class="secondary" disabled="">重新分析這一場<\/button>/);
    assert.doesNotMatch(markup, /state done|請按「分析全部 NBA」|目前 Reader 盤口：等待開盤/);
  }
}
assert.equal(JSON.stringify(result), original, 'retained presentation cannot mutate saved analysis or prices');
assert.match(card({ ...row, canAnalyze: false }), /data-test="record"/,
  'ordinary manually recorded completed bets retain the existing independent ledger flow');

const renderMain = (readOnly, props = {}, job = null) => {
  stateIndex = 0; stateOverrides = { 0: date, 1: [{ ...row, ...(readOnly ? { readOnly: true, scheduleVerified: false, quote: null } : {}) }],
    7: game.sourceId, 8: job, 11: now, 12: readOnly ? 'unverified' : 'fresh', 13: readOnly };
  return renderToStaticMarkup(React.createElement(scope.Main, { active: true, otherBusy: false, ...props,
    onBusyChange: () => {}, onDateChange: () => {}, onAnalyzeAll: () => {} }));
};
const readonlyMain = renderMain(true), normalMain = renderMain(false);
assert.match(readonlyMain, /<button class="primary giant" disabled="">分析全部 NBA<\/button>/);
assert.match(readonlyMain, /<button class="primary" disabled="">只分析這一場<\/button>/);
assert.match(readonlyMain, /已保存分析｜賽程暫時無法核對/);
assert.doesNotMatch(readonlyMain, /<strong>盤口已同步<\/strong>|data-test="record"/);
assert.match(readonlyMain, /<button class="secondary allLeagueAnalyzeButton">一鍵分析全部聯盟<\/button>/,
  'one unavailable league does not block independent leagues');
assert.match(normalMain, /<button class="primary giant">分析全部 NBA<\/button>/);
assert.match(normalMain, /<button class="primary">只分析這一場<\/button>/);
assert.match(normalMain, /data-test="record"/);

// The global batch can be running another league after this NBA result loaded.
const allRun = { runId: 'batch-live', state: 'running', leagues: { NBA: { boardDate: date, resultLoaded: true } } };
const controls = renderMain(false, { allRun, otherBusy: true }, { runId: allRun.runId, date, status: 'completed' });
assert.match(controls, /<button class="secondary">更新盤口<\/button>/);
assert.match(controls, /<button class="primary giant">分析全部 NBA<\/button>/);
assert.match(controls, /class="secondary allLeagueAnalyzeButton" disabled/);
const awaitingNba = renderMain(false, { allRun: { ...allRun, leagues: { NBA: { status: 'result_pending' } } } });
assert.match(awaitingNba, /<button class="secondary">更新盤口<\/button>/);
assert.match(awaitingNba, /<button class="primary giant" disabled/);
const staleReceipt = renderMain(false, { allRun, otherBusy: true }, { runId: 'older-job', date, status: 'completed' });
assert.match(staleReceipt, /<button class="primary giant" disabled/);
const priorBatch = { runId: 'independent-job', date, supersedesBatchRunId: allRun.runId };
const resumedLocal = renderMain(false, { allRun, otherBusy: true }, { ...priorBatch, status: 'completed' });
assert.match(resumedLocal, /<button class="primary giant">分析全部 NBA<\/button>/);
const secondJob = renderMain(false, { allRun, otherBusy: true }, { ...priorBatch, status: 'running' });
assert.match(secondJob, /<button class="primary giant" disabled/);

// Execute the actual load boundary. A no-fallback source error must mark a
// currently displayed earlier row read-only; recovery must restore fresh data.
const startLoad = source.indexOf('  async function load(target =');
const endLoad = source.indexOf('\n  useEffect(() => { if (trackBoard', startLoad);
const loadSource = source.slice(startLoad, endLoad);
const state = { rows: [row], readOnly: false, reader: 'fresh', error: '' };
let response = Object.assign(Error('schedule unavailable'), { code: 'NBA_SCHEDULE_UNAVAILABLE' });
const ctx = { requestRevision: { current: 0 }, dateRef: { current: date }, explicitDate: { current: false }, jobRef: { current: null },
  setLoading: () => {}, setError: value => { state.error = value; }, setReadOnlyBoard: value => { state.readOnly = value; },
  setReaderStatus: value => { state.reader = value; }, setReaderCoverage: () => {}, setRows: value => { state.rows = typeof value === 'function' ? value(state.rows) : value; },
  loadNbaUpcomingBoard: async () => { if (response instanceof Error) throw response; return response; },
  api: () => { throw Error('unexpected transport'); }, setDate: () => {}, onDateChange: () => {}, setProgress: () => {}, setSelected: () => {},
};
vm.createContext(ctx); vm.runInContext(loadSource + '\nglobalThis.loadBoard=load;', ctx);
await ctx.loadBoard(date);
assert.equal(state.readOnly, true); assert.equal(state.reader, 'unverified');
assert.equal(state.rows[0].readOnly, true); assert.equal(state.rows[0].scheduleVerified, false);
assert.equal(state.rows[0].quote, null); assert.equal(state.rows[0].result, result);
response = { date, readerStatus: 'unverified', readOnly: true, scheduleStatus: 'unavailable', rows: [{ ...row, readOnly: true, scheduleVerified: false, quote: null }] };
await ctx.loadBoard(date); assert.equal(state.readOnly, true);
response = { date, readerStatus: 'fresh', rows: [{ ...row, result: null }] };
await ctx.loadBoard(date);
assert.equal(state.readOnly, false); assert.equal(state.reader, 'fresh');
assert.equal(state.rows[0].readOnly, undefined); assert.equal(state.rows[0].scheduleVerified, undefined);
assert.equal(state.rows[0].quote, quote); assert.equal(state.rows[0].result, result);

const startAction = source.indexOf('  async function start(id =');
const endAction = source.indexOf('\n  const changeDate =', startAction);
const actionSource = source.slice(startAction, endAction);
for (const flags of [{ readOnly: true }, { scheduleStatus: 'unavailable' }]) {
  const calls = [], action = { operation: { current: false }, busy: false, dateRef: { current: date }, notification: { current: null },
    setStarting: () => {}, setError: () => {}, setProgress: () => {}, setMessage: value => calls.push(value),
    prepareNbaNotification: () => {}, load: async () => ({ ...flags, tasks: [{ nbaQuery: { id: game.sourceId } }] }),
    api: async () => { throw Error('a read-only board must never POST a model job'); },
  };
  vm.createContext(action); vm.runInContext(actionSource + '\nglobalThis.startBoard=start;', action);
  await action.startBoard();
  assert.ok(calls.includes('NBA 賽程暫時無法核對，已保存分析僅供查閱。'));
  assert.equal(action.operation.current, false);
}

// The previous-analysis ranking is a separate action entry point. Render its
// shipped JSX with the actual current/previous ranking builders and quotes.
const rankingSource = fs.readFileSync('app/nba/shadow-ranking.js', 'utf8');
const rankingCompiled = await transform(rankingSource.replace(/^import .*;\n/gm, '')
  .replace('export default function NbaShadowRanking', 'function NbaShadowRanking')
  + '\nglobalThis.Ranking=NbaShadowRanking;', {
  filename: 'nba-schedule-readonly-ranking.jsx',
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  module: { type: 'commonjs' },
});
let rankingView = 'ranking';
const rankingScope = { React, NBA_TEAM_LABELS, nbaCupFinalLabel, buildNbaShadowRanking, buildNbaPreviousRanking, buildNbaShadowOrder,
  useNbaBetLedger: () => ({ status: 'ready', records: [] }),
  NBA_RANK_MARKETS, isNbaOpeningModelVersion,
  NbaBetRecordButton: props => props.readOnly
    ? React.createElement('span', { 'data-test': 'record-lookup', 'data-game': props.entry.game.id })
    : scope.NbaBetRecordButton(props),
  useState: initial => [initial === 'ranking' ? rankingView : initial, () => {}],
};
vm.createContext(rankingScope); vm.runInContext(rankingCompiled.code, rankingScope);
const rank = (value, boardReadOnly = false) => renderToStaticMarkup(React.createElement(rankingScope.Ranking,
  { rows: [value], date, now, busy: false, readOnly: boardReadOnly, onAnalyze: () => {} }));
assert.ok(buildNbaShadowRanking([row], date, now).entries.length > 0, 'accepted saved spread must exercise real ranking entries');
assert.match(rank(row), /data-test="record"/);
assert.match(rank(row), /<button class="mini secondary">重新分析<\/button>/);
for (rankingView of ['ranking', 'order']) {
  for (const [value, boardReadOnly] of [
    [{ ...row, readOnly: true }, false], [{ ...row, scheduleVerified: false }, false], [row, true],
  ]) {
    const markup = rank(value, boardReadOnly);
    assert.match(markup, /賽程待核對的賽事僅供查閱已保存分析/);
    assert.match(markup, /0 場分析/);
    assert.doesNotMatch(markup, /data-test="record"|rankActionStack|<button[^>]*>重新分析<\/button>/);
    if (rankingView === 'ranking') assert.ok(markup.includes(`data-test="record-lookup" data-game="${game.id}"`),
      'a read-only historical rank must request the original ledger status for the exact game');
    assert.ok(buildNbaPreviousRanking([{ ...value, readOnly: true }], date, now).entries.length > 0);
  }
}
rankingView = 'ranking';
assert.match(rank({ ...row, readOnly: true }), /已保存分析｜賽程待核對/);
assert.match(rank({ ...row, readOnly: true }), /全場讓分/);
assert.match(rank({ ...row, readOnly: true }), /水位 0\.95/);
assert.equal(JSON.stringify(result), original);

// All-league preflight must finish this league with a source failure, while the
// orchestration's existing per-league catch can continue the healthy leagues.
const page = fs.readFileSync('app/page.js', 'utf8');
const batchStart = page.indexOf('  async function prepareNbaBatch(');
const batchEnd = page.indexOf('\n  async function prepareNhlBatch(', batchStart);
const prepareSource = page.slice(batchStart, batchEnd);
for (const flags of [{ readOnly: true }, { scheduleStatus: 'unavailable' }]) {
  const scopes = [], batchScope = {
    nbaExplicitDateRef: { current: false },
    loadNbaUpcomingBoard: async () => ({ date, ...flags, emptyReason: 'schedule_unavailable', tasks: [] }),
    setNbaDate: value => scopes.push(value), setNbaPreparedScope: value => scopes.push(value),
  };
  vm.createContext(batchScope); vm.runInContext(prepareSource + '\nglobalThis.prepare=prepareNbaBatch;', batchScope);
  let failure;
  try { await batchScope.prepare(date); } catch (cause) { failure = cause; }
  assert.equal(failure?.code, 'NBA_SCHEDULE_UNAVAILABLE');
  const display = allLeaguePreflightFailureState(failure);
  assert.equal(display.status, 'failed');
  assert.ok(ALL_LEAGUE_TERMINAL_STATUSES.includes(display.status), 'source unavailability cannot leave an unknown nonterminal league');
  assert.match(display.message, /已保存分析可查看/);
  assert.equal(scopes.length, 0, 'failed preflight cannot overwrite a valid prepared date scope');
}
const normalScopes = [], normalBatch = {
  nbaExplicitDateRef: { current: false }, loadNbaUpcomingBoard: async () => ({ date, tasks: [{ id: 'actual-task' }], readerStatus: 'fresh', emptyReason: null }),
  setNbaDate: value => normalScopes.push(value), setNbaPreparedScope: value => normalScopes.push(value),
};
vm.createContext(normalBatch); vm.runInContext(prepareSource + '\nglobalThis.prepare=prepareNbaBatch;', normalBatch);
assert.equal((await normalBatch.prepare(date)).tasks[0].id, 'actual-task');
assert.equal(normalScopes.length, 2);
console.log('PASS shipped NBA retained-board, ranking JSX/actions, load/start and all-league preflight: saved quotes stay visible, read-only labels, no manual record/current claim/analysis actions, fresh recovery and league isolation; source failure preserves original analysis and reaches an explicit terminal state.');

// Render the real game card with W but only two dated stress periods.
const dec='2026-12-12', timeDec='2026-12-11T17:43:53Z';
const neutralGame={...game,taipeiDate:dec,neutralSite:true,startTime:'2026-12-12T01:00:00Z'};
const actualQuote={line:'2平',lineSide:'away',awayWater:.95,homeWater:.95};
const dates=['2026-10-24','2026-11-24'].flatMap(d=>Array.from({length:30},(_,i)=>({date:d,error:i%9-4})));
const market=regularMarket('fullRunline',actualQuote,3,dates,dec);
const partial={modelVersion:'nba-regular-four-market-v1',league:'NBA',gameId:game.id,game:neutralGame,date:dec,observedAt:timeDec,status:'ready',executable:false,
  regularAnalysis:{fullTotal:215,fullMargin:3,through:'2026-11-24',fullSamples:60,limitations:[]},quotes:{fullRunline:actualQuote},
  issues:[{code:'NBA_OPENING_NEUTRAL_UNVERIFIED',message:'中立場的跨季開季模型尚未獨立驗證'}],marketAnalyses:{fullRunline:market}};
const neutralCard=renderToStaticMarkup(React.createElement(scope.Card,{row:{...row,game:neutralGame,result:partial,quote:partial.quotes,
  observedAt:timeDec,pageActivityAt:timeDec},now:Date.parse(timeDec),onAnalyze:()=>{}}));
assert.equal((neutralCard.match(/達標的 30 天區間有 2／3 個/g)||[]).length,2);
assert.match(neutralCard,/W -?[0-9.]+%｜R —/);
assert.match(neutralCard,/每個至少需 30 筆誤差樣本。中立場的跨季開季模型尚未獨立驗證。/);
assert.doesNotMatch(neutralCard,/需重新分析以產生|—%/);
console.log('PASS NBA game card explains the same withheld S and measured W as ranking for both sides.');

// Render the shipped labels. Display text is driven by the normalized
// competition identity, independently of the season code used by filters.
const cupGame={...neutralGame,competitionType:'NBA_CUP_CHAMPIONSHIP',seasonType:'regular'};
const cupLabel='NBA 盃決賽（中立場）';
for(const [g,label] of [[cupGame,cupLabel],[{...cupGame,neutralSite:null},'NBA 盃決賽'],
  [{...neutralGame,name:'NBA Cup Championship'},'例行賽（中立場）'],
  [{...game,neutralSite:false,seasonType:'preseason'},'季前賽'],[{...game,neutralSite:false,seasonType:'postseason'},'季後賽']])
  assert.equal(nbaGameCompetitionLabel(g),label);
assert.equal(nbaCupFinalLabel({...cupGame,league:'NHL'}),null);
const cupMarkup=renderToStaticMarkup(React.createElement(scope.Card,{row:{...row,game:cupGame,result:null},now:Date.parse(timeDec),onAnalyze:()=>{}}));
assert.ok(cupMarkup.includes(cupLabel) && !cupMarkup.includes('｜例行賽'));
rankingView='ranking';
assert.ok(rank({...row,game:{...game,competitionType:'NBA_CUP_CHAMPIONSHIP',neutralSite:true}}).includes(cupLabel));

async function importLabelViews(path, exposed, bindings) {
  const source=fs.readFileSync(path,'utf8').replace(/^import .*;\n/gm,'').replace('export default function','function');
  const compiled=await transform(source+'\nObject.assign(globalThis,{'+exposed.join(',')+'});',{
    filename:path,jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}},module:{type:'commonjs'}});
  const context={React,NBA_TEAM_LABELS,nbaGameCompetitionLabel,styles:{},...bindings};
  vm.createContext(context);vm.runInContext(compiled.code,context); return context;
}
const noopPanel=()=>null;
const views=await importLabelViews('app/nba/workspace.js',['GameCard','GameDetails'],{OnOffPanel:noopPanel,OfficialPanel:noopPanel,PregamePanel:noopPanel});
for(const element of [React.createElement(views.GameCard,{game:cupGame}),React.createElement(views.GameDetails,{data:{game:cupGame}})])
  assert.ok(renderToStaticMarkup(element).includes(cupLabel));
const readerBoard={boardDate:dec,status:'fresh',observedAt:timeDec,games:[{...cupGame,boardDate:dec,boardTime:'09:00'}]};
let readerHook=0;
const readerView=await importLabelViews('app/nba/reader-panel.js',['NbaReaderPanel'],{matchNbaReaderGame,nbaReaderDisplayStatus,
  useEffect:()=>{},useState:()=>[[{date:dec,board:readerBoard},0,Date.parse(timeDec)][readerHook++],()=>{}]});
function readerLabel(games){
  readerHook=0;return renderToStaticMarkup(React.createElement(readerView.NbaReaderPanel,{date:dec,scheduleResult:{league:'NBA',status:'ready',data:{games}}}));
}
assert.ok(readerLabel([cupGame]).includes(cupLabel));
assert.ok(!readerLabel([]).includes('盃決賽'), 'raw Reader names and a missing schedule match never establish a Cup final');
console.log('PASS NBA Cup labels across analysis, ranking, Reader, schedule and details with unchanged season categories and identity gates.');
