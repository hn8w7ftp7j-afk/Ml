import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { validDate } from '../lib/nba/identity.js';
import { nbaDisplayRows, nbaOpenRow } from '../lib/nba/analysis-ui-policy.js';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { NBA_TEAM_LABELS, nbaGameCompetitionLabel, nbaCupFinalLabel } from '../lib/nba/labels.js';
import { nbaResultQuoteCurrent, validNbaJob, isNbaOpeningModelVersion, sameNbaAnalysisGame, nbaAnalysisMatchesGame, mergeNbaAnalysisResults } from '../lib/nba/analysis-job-display.js';
import { nbaRowCanWaitForReader } from '../lib/nba/reader-analysis-wait.js';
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
const scope = { React, validDate, nbaDisplayRows, nbaOpenRow, nbaRowCanWaitForReader, NBA_TEAM_LABELS, nbaGameCompetitionLabel, nbaResultQuoteCurrent, nbaMarketDisplayState, nbaMarketScore, nbaMissingScoreReason, validNbaJob,
  taipeiDate: () => date, dynamic: () => () => null,
  useState: initial => { const index = stateIndex++; return [Object.hasOwn(stateOverrides, index)
    ? stateOverrides[index] : typeof initial === 'function' ? initial() : initial, () => {}]; },
  useEffect: () => {}, useMemo: callback => callback(), useRef: initial => ({ current: initial }),
  buildNbaBetReminder: () => ({ candidates: [], quotesCurrent: false, analysisGameCount: 0 }),
  nbaOpeningMarketCoverage: () => ({}),
  NbaBetRecordButton: ({ entry, allowNew = true }) => React.createElement('button', { 'data-test': 'record',
    'data-line': entry.line, 'data-side': entry.side, 'data-line-side': entry.lineSide, 'data-water': entry.water,
    'data-allow-new': allowNew, 'data-analysis-revision': entry.analysisRevision }, '紀錄實際下注'),
  NbaBetRecordProviders: ({ children }) => React.createElement(React.Fragment, null, children),
  NbaBetRecords: () => null, NbaShadowRanking: () => null, AnalysisNotificationControl: () => null,
  AllLeagueProgress: ({ run }) => run ? React.createElement('span', null, '分析批次 ' + run.runId) : null,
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
// Matching prices alone cannot make an expired or unconfirmed estimate live.
for (const state of [
  { pageActivityAt: new Date(now - 180000).toISOString() },
  { observedAt: new Date(now - 181000).toISOString() },
  { canAnalyze: false, reason: '分析後盤口待核對' },
  { jobState: 'failed', jobError: '最新分析失敗' },
  { readerUpdateRequired: true },
]) {
  const markup = card({ ...direct, ...state });
  assert.doesNotMatch(primaryMarket(markup, '全場讓分'), /估計勝率|>W |data-analysis-revision/);
  assert.match(primaryMarket(markup, '全場讓分'), /data-allow-new="true"/, 'manual record remains independent');
  assert.match(markup.split('<summary>上次分析｜2+25')[1], /估計勝率/);
  assert.equal(buildNbaShadowRanking([{ ...direct, ...state }], date, now).entries.length, 0);
}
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
assert.equal((missing.match(/data-allow-new="true"/g) || []).length, 2);
assert.match(missing, /data-line="2\+25" data-side="home" data-line-side="home" data-water="0.95"/);
assert.equal(card({ ...direct, quote: null }).split(`data-analysis-revision="${capture.revision}"`).length - 1, 2);
for(const gameState of [{timeConfirmed:false},{status:'postponed'},{completed:true},{startTime:at}]){
  assert.doesNotMatch(card({ ...direct, game:{ ...game, ...gameState },quote:null }), /data-allow-new="true"/);
}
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

const renderMain = (readOnly, props = {}, job = null, overrides = {}) => {
  stateIndex = 0; stateOverrides = { 0: date, 1: [{ ...row, ...(readOnly ? { readOnly: true, scheduleVerified: false, quote: null } : {}) }],
    7: game.sourceId, 8: job, 11: now, 12: readOnly ? 'unverified' : 'fresh', 13: readOnly, ...overrides };
  return renderToStaticMarkup(React.createElement(scope.Main, { active: true, otherBusy: false, ...props,
    onBusyChange: () => {}, onDateChange: () => {}, onAnalyzeAll: () => {} }));
};
const readonlyMain = renderMain(true), normalMain = renderMain(false);
const secondDate = '2026-10-30';
const displayed = [date, secondDate].map((day, index) => ({
  ...row, game: { ...game, id: 'nba:espn:game:40190988' + (index + 1), sourceId: '40190988' + (index + 1), taipeiDate: day,
    startTime: index ? '2026-10-29T23:00:00.000Z' : game.startTime },
  quote: { ...quote, league: 'NBA', marketStatus: 'open', boardDate: day, away: game.away, home: game.home },
  result: null, jobState: null,
}));
const allDays = renderMain(false, { openScope: { dates: [date, secondDate] } }, null, { 1: displayed });
assert.doesNotMatch(allDays, /type="date"|跟隨最新盤日|今日盤口/);
assert.match(allDays, /10\/29\s+07:00/);
assert.match(allDays, /10\/30\s+07:00/);
assert.equal((allDays.match(/data-nba-game=/g) || []).length, 2);
const tomorrowScope = { dates: [secondDate] };
const expiredScope = renderMain(false, { openScope: { dates:[date] } }, null, {
  1: [], 12:'stale', 14:{boardDate:date,staleDays:[{date, observedAt:'2026-10-28T18:30:00.000Z'}]},
});
assert.match(expiredScope, /盤口已過期｜最後讀盤.*02:30/);
assert.match(expiredScope, /等待 Reader 更新 NBA 盤口/);
assert.doesNotMatch(expiredScope, /data-test="record"|紀錄實際下注/);
// A saved mixed-day job previously put outdated no-game pills and two identical
// summaries above a green expired notice followed by a second failure notice.
const previousRun = { state: 'completed', runId: 'previous-batch', leagues: { NBA: { boardDate: '2026-10-27', total: 0 }, EPL: { boardDate: date } } };
const oldReceipt = { status: 'completed', date: '2026-10-27', runId: 'old-nba-receipt' };
const staleObserved = '2026-10-28T20:38:00.000Z';
const failure = { at: '2026-10-28T21:02:00.000Z', code: 'stale-nba-source-update', message: 'NBA 原盤已超過 3 分鐘沒有確認更新。在 Tai888 美籃標準盤開啟 Reader，按「修復讀取」。' };
const staleState = { 1: [], 6: 'NBA 已處理 10/10 場', 9: { summary: 'NBA 已處理 10/10 場' }, 12: 'stale',
  14: { boardDate: date, staleDays: [{ date, observedAt: staleObserved }] },
  15: { boardDate: date, observedAt: staleObserved, nbaSourceUpdatedAt: '2026-10-28T20:35:00.000Z', failure } };
const staleProps = { openScope: { dates:[date] }, allRun: previousRun };
const staleFailure = renderMain(false, staleProps, oldReceipt, staleState);
assert.doesNotMatch(staleFailure, /previous-batch|NBA 已處理|立即同步一次|data-test="record"/);
assert.match(staleFailure, /role="alert" aria-label="NBA 盤口已過期".*最後讀盤.*04:38.*最近 NBA 同步失敗.*05:02.*修復讀取/);
assert.equal((staleFailure.match(/href="\/reader-diagnostics"/g) || []).length, 1);
assert.equal((staleFailure.match(/按「修復讀取」/g) || []).length, 1);
const readerVersion = JSON.parse(fs.readFileSync(new URL('../reader/manifest.json', import.meta.url), 'utf8')).version;
assert.match(readerVersion, /^\d+\.\d+\.\d+$/);
const readerZip = '/downloads/Tai888-Reader-v' + readerVersion + '-EPL-UCL.zip';
assert.ok(fs.statSync(new URL('../public' + readerZip, import.meta.url)).size > 0, 'Reader link must target a packaged download');
const readerHref = 'href="' + readerZip + '"';
const recoveryDownload = staleFailure.match(/查看同步診斷紀錄.*?<a href="([^"]+)"[^>]*>在讀盤電腦下載 Reader v([^<]+)<\/a>/);
assert.equal(recoveryDownload?.[1], readerZip, 'The recovery link must point to the packaged Reader');
assert.equal(recoveryDownload?.[2], readerVersion);
assert.match(staleFailure, /最後讀盤.*04:38.*原盤最後更新.*04:35.*3 分鐘有效期/);
for (const mismatch of [{ boardDate: secondDate }, { observedAt: at }]) {
  const changed = renderMain(false, staleProps, oldReceipt, { ...staleState, 15: { ...staleState[15], ...mismatch } });
  assert.doesNotMatch(changed, /最近 NBA 同步失敗|超過 3 分鐘|原盤最後更新/);
  assert.match(changed, /最後讀盤.*04:38/);
}
const liveRun = renderMain(false, { ...staleProps, allRun: { ...previousRun, state:'running' } }, oldReceipt, staleState);
assert.match(liveRun, /分析批次 previous-batch/);
const recoveredScope = renderMain(false, staleProps, oldReceipt, { ...staleState, 1: displayed, 12: 'fresh', 14: { boardDate:date, staleDays:[] } });
assert.doesNotMatch(recoveredScope, /盤口已過期|同步失敗|修復讀取|NBA 已處理/);
assert.match(recoveredScope, /盤口已同步/);
const onlyNextDay = renderMain(false, { openScope: tomorrowScope }, null, { 1: displayed, 7: displayed[1].game.sourceId });
assert.equal((onlyNextDay.match(/data-nba-game=/g) || []).length, 1);
assert.match(onlyNextDay, /<button class="primary giant">分析全部 NBA<\/button>/);
assert.match(onlyNextDay, /<button class="primary">只分析這一場<\/button>/);
assert.match(renderMain(false, { openScope: tomorrowScope }, null, { 1: displayed }),
  /<button class="primary" disabled="">只分析這一場<\/button>/, 'a previous-day selection does not follow a different matchup');
assert.match(renderMain(false, { openScope: { dates: [], loading: true } }), /正在搜尋 NBA 賽前盤口/);
assert.match(renderMain(false, { openScope: { ...tomorrowScope, busy: true, analyzing: true } }),
  /<button class="primary giant" disabled="">分析中…<\/button>/);
assert.match(renderMain(false, { openScope: { dates: [], error: '讀取失敗' } }), /role="alert">讀取失敗</);
assert.match(renderMain(false, { openScope: { dates: [] } }, null, { 1: displayed }), /目前尚未讀到可核對的 NBA 賽前盤口/);
assert.match(renderMain(false, { openScope: { dates: [date] } }, null, { 2: 'records' }), /紀錄日期（台灣）<input type="date"/);
assert.match(readonlyMain, /<button class="primary giant" disabled="">分析全部 NBA<\/button>/);
assert.match(readonlyMain, /<button class="primary" disabled="">只分析這一場<\/button>/);
assert.match(readonlyMain, /已保存分析｜賽程暫時無法核對/);
assert.doesNotMatch(readonlyMain, /<strong>盤口已同步<\/strong>|data-test="record"/);
assert.match(readonlyMain, /<button class="secondary allLeagueAnalyzeButton">一鍵分析全部聯盟<\/button>/,
  'one unavailable league does not block independent leagues');
assert.match(normalMain, /<button class="primary giant">分析全部 NBA<\/button>/);
assert.match(normalMain, /<button class="primary">只分析這一場<\/button>/);
assert.match(normalMain, /data-test="record"/);
const updateMain = renderMain(false, {}, null, { 12: 'stale', 14: { boardDate: date, readerUpdateRequired: true } });
assert.equal(updateMain.match(/來源行情.*?「下載 Reader v([^」]+)」/)?.[1], readerVersion, 'Reader notice must name the packaged version');
assert.ok(updateMain.includes(readerHref), 'Reader update notice must point to the same ZIP');
assert.doesNotMatch(updateMain, /請同步 Reader|最後收到 NBA 盤口/);

// The global batch can be running another league after this NBA result loaded.
const allRun = { runId: 'batch-live', state: 'running', leagues: { NBA: { boardDate: date, resultLoaded: true } } };
const controls = renderMain(false, { allRun, otherBusy: true }, { runId: allRun.runId, date, status: 'completed' });
assert.match(controls, /<button class="secondary">讀取最新盤口<\/button>/);
assert.match(controls, /<button class="primary giant">分析全部 NBA<\/button>/);
assert.match(controls, /class="secondary allLeagueAnalyzeButton" disabled/);
const awaitingNba = renderMain(false, { allRun: { ...allRun, leagues: { NBA: { status: 'result_pending' } } } });
assert.match(awaitingNba, /<button class="secondary">讀取最新盤口<\/button>/);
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
const ctx = { openScopeRef: { current: null }, requestRevision: { current: 0 }, dateRef: { current: date }, explicitDate: { current: false }, jobRef: { current: null },
  sameNbaAnalysisGame, nbaAnalysisMatchesGame,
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
for (const correction of [
  { startTime: '2026-10-28T23:05:00.000Z' }, { away: team(2, 'BOS') }, { home: game.away, away: game.home },
]) {
  const corrected = { ...row, game: { ...game, ...correction }, result: null };
  state.rows = [row]; response = { date, readerStatus: 'fresh', rows: [corrected] };
  await ctx.loadBoard(date);
  assert.equal(state.rows[0].result, null, 'a schedule correction drops the previous result even for the same id and prices');
  const task = { game: { ...game, gamePk: Number(game.sourceId) }, nbaQuery: { date, id: game.sourceId, observedAt: at } };
  const batch = { league: 'NBA', date, results: [{ ok: true, task, payload: result }] };
  assert.equal(mergeNbaAnalysisResults(batch, [corrected], date)[0].result, null, 'late batch cannot restore the wrong matchup');
  assert.throws(() => mergeNbaAnalysisResults({ ...batch, results: [{ ok: true, task, payload: { ...result, game: corrected.game } }] }, [row], date), /身分不符/);
}

const startAction = source.indexOf('  async function start(id =');
const endAction = source.indexOf('\n  const changeDate =', startAction);
const actionSource = source.slice(startAction, endAction);
for (const flags of [{ readOnly: true }, { scheduleStatus: 'unavailable' }]) {
  const calls = [], action = { AbortController, readerWait: { current: null }, operation: { current: false }, busy: false, dateRef: { current: date }, notification: { current: null },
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

// An unchanged stale quote cannot promise a score even when a heartbeat was
// recent. Keep the published score display separate from pending source work.
const staleAt = new Date(now - 60 * 60000).toISOString();
const staleRow = { ...row, quote: { ...quote, marketStatus: 'open' }, canAnalyze: false, result: null, jobState: null,
  pageActivityAt: staleAt, observedAt: at, reason: 'Reader 盤口已過期，請重新同步' };
const staleCard = card(staleRow);
assert.match(staleCard, /盤口已過期/);
assert.match(staleCard, />等新盤後分析這一場</);
assert.doesNotMatch(staleCard, /待補分析|請按「分析全部 NBA」|估計勝率/);
const startedCard = card({ ...staleRow, game: { ...game, startTime: at } });
assert.match(startedCard, /賽前分析已截止/);
assert.doesNotMatch(startedCard, /等新盤後分析這一場|待補分析/);

const { waitForNbaReader } = await import('../lib/nba/reader-analysis-wait.js');
const boardWith = (value, state) => ({ date, league: 'NBA', rows: [value], readerStatus: state, tasks: value.canAnalyze
  ? [{ game: value.game, nbaQuery: { id: value.game.sourceId, date, observedAt: value.observedAt } }] : [] });
const staleBoard = boardWith(staleRow, 'stale');
const newAt = new Date(now + 5000).toISOString();
const freshRow = { ...staleRow, reason: '', canAnalyze: true, observedAt: newAt, pageActivityAt: newAt };
const freshBoard = boardWith(freshRow, 'fresh');
async function waitScenario(nextBoard, { cancel, id = game.sourceId, initial = staleBoard } = {}) {
  let clock = now, reads = 0;
  const controller = new AbortController();
  const answer = await waitForNbaReader(initial, id, { signal: controller.signal, now: () => clock,
    read: async (expectedDate, signal, remaining) => {
      assert.equal(expectedDate, date); assert.equal(signal, controller.signal); assert.ok(remaining > 0 && remaining < 75000);
      reads++;
      if (cancel === 'during_read') controller.abort();
      return typeof nextBoard === 'function' ? nextBoard(reads) : nextBoard;
    },
    delay: async ms => { clock += ms; if (cancel === 'during_wait') controller.abort(); },
  });
  return { answer, reads, elapsed: clock - now };
}
const recoveredWait = await waitScenario(i => i < 2 ? staleBoard : freshBoard);
assert.deepEqual(recoveredWait.answer.tasks, freshBoard.tasks);
assert.equal(recoveredWait.reads, 2);
const neverUpdated = await waitScenario(staleBoard);
assert.ok(neverUpdated.elapsed <= 75000);
assert.match(neverUpdated.answer.reason, /立即同步一次/);
for (const invalid of [
  null, { ...freshBoard, date: '2026-10-30' }, { ...freshBoard, readOnly: true }, { ...freshBoard, league: 'MLB' },
  boardWith({ ...freshRow, game: { ...game, home: game.away } }, 'fresh'),
  boardWith({ ...freshRow, game: { ...game, startTime: at } }, 'fresh'),
  boardWith({ ...freshRow, game: { ...game, completed: true } }, 'fresh'),
  boardWith({ ...freshRow, quote: { ...freshRow.quote, marketStatus: 'locked' } }, 'fresh'),
  boardWith({ ...freshRow, pageActivityAt: staleAt }, 'fresh'),
  { ...freshBoard, rows: [freshRow, freshRow] },
  { ...freshBoard, tasks: [...freshBoard.tasks, ...freshBoard.tasks] },
  { ...freshBoard, tasks: [{ game, nbaQuery: { date, id: '999', observedAt: at } }] },
  { ...freshBoard, tasks: [{ game, nbaQuery: { date: '2026-10-30', id: game.sourceId, observedAt: at } }] },
]) assert.equal((await waitScenario(invalid)).answer.tasks, undefined);
assert.equal((await waitScenario(freshBoard, { cancel: 'during_wait' })).reads, 0);
assert.equal((await waitScenario(freshBoard, { cancel: 'during_read' })).answer.tasks, undefined);
assert.equal((await waitScenario(freshBoard, { id: '999' })).reads, 0);
const afterReceipt = { ...direct.result, observedAt: newAt, generatedAt: newAt };
const reused = await waitScenario(boardWith({ ...freshRow, result: afterReceipt }, 'fresh'));
assert.match(reused.answer.reason, /已讀取這次新盤的分析結果/);
assert.equal(reused.answer.tasks, undefined);
// Reproduce the 12/17 incident: same DB response remains 'fresh' but cannot
// fulfill a manual request. A newer capture can have unchanged prices.
const initialFresh = boardWith({ ...freshRow, observedAt: at, pageActivityAt: at, result: direct.result }, 'fresh');
const repeatedFresh = await waitScenario(initialFresh, { initial: initialFresh });
assert.equal(repeatedFresh.answer.tasks, undefined);
assert.match(repeatedFresh.answer.reason, /未使用舊盤重算/);
const activityOnly = boardWith({ ...freshRow, observedAt: at }, 'fresh');
const observedOnly = boardWith({ ...freshRow, pageActivityAt: at }, 'fresh');
const older = boardWith({ ...freshRow, observedAt: new Date(now - 1000).toISOString(), pageActivityAt: new Date(now - 1000).toISOString() }, 'fresh');
const unchanged = await waitScenario(i => [initialFresh, activityOnly, observedOnly, older, freshBoard][Math.min(i - 1, 4)], { initial: initialFresh });
assert.equal(unchanged.reads, 5);
assert.deepEqual(unchanged.answer.tasks, freshBoard.tasks);
const changed = boardWith({ ...freshRow, quote: { ...freshRow.quote, fullRunline: { ...freshRow.quote.fullRunline, line: '2-50' } } }, 'fresh');
assert.deepEqual((await waitScenario(changed, { initial: initialFresh })).answer.tasks, changed.tasks);
const priorAnalysis = boardWith({ ...freshRow, result: { ...direct.result, observedAt: at, generatedAt: newAt } }, 'fresh');
assert.deepEqual((await waitScenario(priorAnalysis, { initial: initialFresh })).answer.tasks, priorAnalysis.tasks,
  'a recently generated score on a prior capture does not fulfill the new capture request');
console.log('PASS NBA stale and fresh-repeat requests: exact fixture, distinct observation and page time, unchanged/moved line, deadline, cancellation and prior analysis guard');
for (const ending of ['success', 'cancel', 'timeout', 'changed_date', 'leave_loading_stale', 'leave_loading_fresh', 'fresh_single', 'fresh_other_day', 'fresh_repeat', 'fresh_repeat_timeout', 'initial_fresh']) {
  let reads = 0, submissions = 0, waiting = false;
  const posted = [], messages = [], readerWait = { current: null }, dateRef = { current: date };
  const differentScope = ending === 'fresh_other_day';
  if (differentScope) dateRef.current = '2026-10-28';
  const action = {
    operation: { current: false }, busy: false, setStarting() {}, setProgress() {}, setError(message) { if (message) throw Error(message); },
    setMessage: value => messages.push(value), dateRef, readerWait, setWaitingForReader(value) { waiting = value; },
    notification: { current: null }, prepareNbaNotification() {}, setRows() {}, jobRef: { current: null },
    load: async (value, options) => {
      reads++; assert.equal(value, date);
      if (differentScope) assert.equal(options.selectedGame, game);
      if (reads === 1) {
        assert.equal(options.signal, readerWait.current.signal, 'scope cancellation must include the first pending board request');
        if (ending.startsWith('leave_loading_')) readerWait.current.abort();
        return ending === 'leave_loading_fresh' ? freshBoard : ending === 'fresh_single' || differentScope || ending === 'initial_fresh' ? boardWith({ ...freshRow, observedAt: at, pageActivityAt: at }, 'fresh') : ending.startsWith('fresh_repeat') ? initialFresh : staleBoard;
      }
      assert.equal(waiting, true); assert.equal(options.followLatest, false);
      assert.ok(options.signal instanceof AbortSignal);
      return ending === 'timeout' ? staleBoard : ending === 'fresh_repeat_timeout' ? initialFresh : freshBoard;
    },
    Date: class extends Date { static now() { return now; } }, nbaRowCanWaitForReader, AbortSignal, AbortController,
    waitForNbaReader: (board, id, options) => {
      let clock = now;
      return waitForNbaReader(board, id, { ...options, now: () => clock, delay: async ms => {
        clock += ms;
        if (ending === 'cancel') readerWait.current.abort();
        if (ending === 'changed_date') dateRef.current = '2026-10-30';
      }});
    },
    nbaBatchLoaded: false, crypto: { randomUUID: () => 'test-only-wait-request' }, store: () => true, setJob() {},
    api: async (url, options) => {
      assert.equal(url, '/api/analysis-jobs'); assert.equal(options.method, 'POST'); submissions++;
      posted.push(JSON.parse(options.body)); return { runId: 'test-only-wait-run' };
    },
  };
  vm.createContext(action); vm.runInContext(actionSource + '\nglobalThis.submit=start;', action);
  await action.submit(ending === 'fresh_single' || differentScope ? game.sourceId : '', differentScope ? game : null);
  if (ending.startsWith('leave_loading_') || ending === 'initial_fresh') {
    assert.equal(reads, 1);
    assert.doesNotMatch(messages.join(' '), /最多 75 秒/);
  } else assert.match(messages.join(' '), /最多 75 秒/);
  assert.equal(submissions, ['success', 'fresh_single', 'fresh_other_day', 'fresh_repeat', 'initial_fresh'].includes(ending) ? 1 : 0, ending);
  if (submissions) assert.deepEqual(posted[0], { league: 'NBA', date, tasks: ending === 'initial_fresh' ? boardWith({ ...freshRow, observedAt: at, pageActivityAt: at }, 'fresh').tasks : freshBoard.tasks });
  assert.equal(waiting, false); assert.equal(readerWait.current, null); assert.equal(action.operation.current, false);
}
console.log('PASS explicit NBA start consumes fresh server tasks exactly once, ends after expiry or cancellation and rejects changed scope');
