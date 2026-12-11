import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { filterBetLedgerByPeriod, summarizeBetLedger } from '../lib/bet-stats.js';
import { nbaManualPerformanceBet } from '../lib/nba/performance-ledger.js';
import * as analysis from '../lib/nba/bet-score-breakdown.js';

// Native ticket adaptation, period filtering and the existing ledger math are
// production paths. Only the settlement and the evidence view are synthetic.
const ticket = (n, patch = {}) => nbaManualPerformanceBet({
  gameId: 'nba:espn:game:401999001', date: '2026-10-21',
  id: '11111111-1111-4111-8111-' + String(n).padStart(12, '0'),
  recordedAt: '2026-10-20T16:10:00Z', startTime: '2026-10-21T03:00:00Z',
  marketKey: 'fullRunline', side: 'away', lineSide: 'away', line: '3-50',
  stake: 10000, water: .95, away: 'Boston Celtics', home: 'Los Angeles Lakers', status: 'OPEN', ...patch,
});
const saved = S => ({ analysisLinkStatus: 'VERIFIED', analysisEvidence: {
  status: 'VERIFIED', S, W: 4.573, R: S === null ? null : 2.5,
  modelVersion: 'nba-test', engineVersion: '11.10.147', capturedAt: '2026-10-20T16:00:00Z',
} });
const settled = fraction => ({ status: 'SETTLED', settlement: {
  winFraction: Math.max(0, fraction), lossFraction: Math.max(0, -fraction),
} });
const win = { ...ticket(1), ...saved(8), ...settled(.5) };
const loss = { ...ticket(2, { side: 'home', lineSide: 'home' }), ...saved(8), ...settled(-1) };
const push = { ...ticket(3, { gameId: 'nba:espn:game:401999002' }), ...saved(8.7), ...settled(0) };
const pending = { ...ticket(4), ...saved(7.2) };
const noScore = { ...ticket(5), ...saved(null) };
const badLink = { ...ticket(6), ...saved(8.9), analysisLinkStatus: 'UNVERIFIED' };
const legacy = [{ ...ticket(7), ...settled(-.25), score: 8.9 }, ticket(8), ticket(9)];
const selected = [win, loss, push, pending, noScore, badLink, ...legacy];
const rows = [...selected, ticket(10, { line: '0+25' }), ticket(11, { side: 'home' }),
  ticket(12, { marketKey: 'firstHalfRunline' }), ticket(13, { status: 'CANCELLED' }),
  ticket(14, { recordedAt: '2026-10-20T15:59:00Z' }), { ...win, league: 'EPL' },
  { ...win, ledgerSource: 'SOCCER_MANUAL_V1' }, { ...win, performanceEligibility: 'EXCLUDED_LEGACY' }];
const original = structuredClone(rows);
const filtered = filterBetLedgerByPeriod(rows, 'TODAY', Date.parse('2026-10-20T17:00:00Z'));
const report = analysis.nbaGivingScoreReport(filtered);
assert.equal(report.total.winRate, summarizeBetLedger(selected).overall.winRate);
assert.deepEqual(report.total, { games: 2, bets: 9, settled: 4, winRate: .5 / 1.75 });
assert.deepEqual(report.rows.map(r => r.label), ['8.7', '8.0', '7.2', '未評分', '未核對']);
assert.equal(report.rows[0].winRate, null);
assert.deepEqual(report.rows[1], { label: '8.0', games: 1, bets: 2, settled: 2, winRate: 1 / 3 });
assert.equal(report.rows[2].winRate, null);
assert.equal(report.scoredBets, 4);
assert.deepEqual(report.legacyBets, legacy);
assert.equal(analysis.nbaGivingScoreReport([]).total.winRate, null);
const refs = new Map([[legacy[0].id, { S: 7.7 }], [legacy[1].id, { S: null }], [legacy[2].id, null]]);
const history = analysis.nbaGivingReferenceReport(legacy, refs);
assert.deepEqual(history.rows.map(r => r.label), ['7.7', '未評分', '無同盤']);
assert.equal(history.rows[0].winRate, 0);
assert.throws(() => analysis.nbaGivingReferenceReport(legacy, new Map()), /Incomplete/);
assert.throws(() => analysis.nbaGivingReferenceReport(legacy, new Map(refs).set(legacy[0].id, { S: '8' })), /Incomplete/);

// Execute shipped JSX with controlled reads, including errors and abort.
const source = readFileSync('app/nba/bet-analysis-evidence.js', 'utf8');
const { code } = await transform(source.replace(/^import .*;$/gm, '').replaceAll('export function ', 'function ')
  + '\nglobalThis.Breakdown=NbaGivingScoreBreakdown;globalThis.Evidence=NbaBetAnalysisEvidence;globalThis.History=LegacyScoreReferences;', {
  filename: 'nba-bet-analysis-evidence.jsx',
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  module: { type: 'commonjs' },
});
let result, cleanup, readCount = 0, response = refs;
const pendingRequest = { current: null };
const scope = { React, ...analysis, AbortController,
  useMemo: fn => fn(), useState: () => [result, next => { result = next; }],
  useEffect: fn => { cleanup = fn(); }, useRef: () => pendingRequest,
  loadNbaGivingReferences: async input => { readCount++; assert.deepEqual(input, legacy); return response; },
};
vm.runInNewContext(code, scope);
const render = (component, props) => renderToStaticMarkup(React.createElement(component, props));
const view = () => render(scope.Breakdown, { bets: filtered, scope: 'TODAY|NBA|ALL' });
const button = () => scope.History({ bets: legacy }).props.children.find(child => child?.type === 'button');
assert.match(render(scope.Evidence, { bet: win }), /登記時 S 8\.0｜W 4\.57%｜R 2\.50%.*nba-test.*11\.10\.147.*00:00/);
assert.match(render(scope.Evidence, { bet: noScore }), /S —｜W 4\.57%｜R —/);
assert.doesNotMatch(render(scope.Evidence, { bet: badLink }), /8\.9|4\.57/);
assert.match(view(), /<details class="nbaGivingScores"><summary>NBA 全場讓分隊/);
assert.match(view(), /33\.33%.*查詢舊紀錄（3 注）/);
assert.doesNotMatch(view(), /8\.9|7\.7/);
assert.equal(readCount, 0);
await button().props.onClick();
assert.match(view(), /無法證明.*有參考 S 1 注.*參考 S.*7\.7/);
assert.doesNotMatch(view().split('舊紀錄同盤參考')[0], /7\.7/);
assert.match(render(scope.History, { bets: [{ ...legacy[0], ...settled(1) }, ...legacy.slice(1)] }), /100\.00%/);
await button().props.onClick();
assert.doesNotMatch(view(), /7\.7/);
response = new Map();
await button().props.onClick();
assert.match(view(), /33\.33%.*重新查詢.*未能完整核對/);
assert.doesNotMatch(view(), /7\.7/);
let finish;
response = new Promise(resolve => { finish = resolve; });
const pendingRead = button().props.onClick();
assert.equal(button().props.disabled, true);
const signal = pendingRequest.current.signal;
cleanup();
assert.equal(signal.aborted, true);
finish(refs); await pendingRead;
assert.doesNotMatch(view(), /7\.7/);
assert.deepEqual(rows, original);
console.log('PASS NBA full-game giving scores: precision, distinct games, cancellations, native scope, weighted partial results, missing evidence, isolated historical lookup and UI');

// The NBA tab has a separate one-day provider. Its opt-in multi-date report
// must wait for complete pagination, and closing it must cancel the read.
const { loadNbaPerformanceLedger } = await import('../lib/performance-ledger-client.js');
const { BET_PERIODS } = await import('../lib/bet-stats.js');
const native = readFileSync('app/nba/giving-score-lookup.js', 'utf8');
const compiled = await transform(native.replace(/^import .*;$/gm, '').replaceAll('export function ', 'function ')
  + '\nglobalThis.Lookup=NbaGivingScoreLookup;globalThis.Result=LookupResult;', {
  filename: 'nba-giving-score-lookup.jsx',
  jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  module: { type: 'commonjs' },
});
const loaded = [];
const request = async (url, options) => {
  loaded.push([url, options.signal]);
  const first = !url.includes('cursor=');
  return { ok: true, bets: [first ? win : loss], pagination: {
    returnedRecords: 1, invalidRecordsOnPage: 0, totalRecords: 2,
    hasMore: first, nextCursor: first ? 'second' : null,
  } };
};
let read, nativeResult;
const lookup = { React, AbortController, setTimeout, clearTimeout, filterBetLedgerByPeriod,
  BET_PERIODS, loadNbaPerformanceLedger, NbaGivingScoreBreakdown: scope.Breakdown,
  useMemo: fn => fn(), useState: init => [nativeResult ?? init, next => { nativeResult = next; }],
  useEffect: fn => { read = fn; },
};
vm.runInNewContext(compiled.code, lookup);
assert.match(render(lookup.Lookup, { records: [], request }), /查看全場讓分隊 S 統計/);
assert.equal(loaded.length, 0);
const resultView = () => render(lookup.Result, { request, period: 'ALL' });
assert.match(resultView(), /讀取完整 NBA 帳本/);
const dispose = read();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(loaded.map(([url]) => url), ['/api/nba/performance?limit=500', '/api/nba/performance?limit=500&cursor=second']);
assert.match(resultView(), /1 場・2 注.*33\.33%/);
dispose();
assert.ok(loaded[0][1].aborted);
nativeResult = null;
render(lookup.Result, { request: async () => ({ ok: false }), period: 'ALL' });
read();
await new Promise(resolve => setImmediate(resolve));
assert.match(resultView(), /未能完整讀取/);
assert.doesNotMatch(resultView(), /0 場|33\.33%/);
console.log('PASS native NBA tab S lookup: explicit only, complete paginated reads, abort and truthful failure');
