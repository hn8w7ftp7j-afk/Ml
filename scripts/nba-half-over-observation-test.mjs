import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { analyzeNbaPreseason } from '../lib/nba/preseason-model.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';
import { analyzeNbaOpeningTotalsV6Released } from '../lib/nba/opening-totals-v6-release.js';
import { mergeNbaOpeningTotals } from '../lib/nba/opening-totals-integration.js';
import { defaultTraining } from '../lib/nba/analysis-training.js';
import { quarterTraining } from '../lib/nba/quarter-training.js';
import * as ranking from '../lib/nba/shadow-ranking.js';
import * as labels from '../lib/nba/labels.js';
import * as display from '../lib/nba/analysis-job-display.js';
import { nbaRowCanWaitForReader } from '../lib/nba/reader-analysis-wait.js';
import { nbaMarketDisplayState } from '../lib/nba/market-display-state.js';
import { nbaMarketScore, nbaMissingScoreReason } from '../lib/nba/market-score.js';
import { freezeNbaForwardSelection } from '../lib/nba/forward-validation.js';
import { nbaManualRecordStats } from '../lib/nba/manual-bet-stats.js';

const date = '2026-10-06', observedAt = '2026-10-05T19:50:00Z', now = Date.parse(observedAt);
const game = {
  league: 'NBA', id: 'nba:espn:game:401999001', sourceId: '401999001', seasonType: 'preseason',
  season: { year: 2027 }, taipeiDate: date, status: 'scheduled', completed: false, timeConfirmed: true,
  startTime: '2026-10-05T23:00:00Z', away: { id: 'nba:espn:team:29' }, home: { id: 'nba:espn:team:1' },
};
function fixture(line) {
  const quote = {
    fullTotal: { line: '192.5', overWater: .94, underWater: .94 },
    fullRunline: { line: '3平', lineSide: 'home', homeWater: .95, awayWater: .95 },
    firstHalfTotal: { line, overWater: .94, underWater: .94 },
    firstHalfRunline: { line: '2-25', lineSide: 'away', homeWater: .95, awayWater: .95 },
  };
  const result = { ...analyzeNbaPreseason(game, quote), game, gameId: game.id, league: 'NBA', date, observedAt };
  return { game, quote, canAnalyze: true, observedAt, pageActivityAt: observedAt, result, jobState: 'ready' };
}
const row = fixture('88.5'), original = structuredClone(row);
const halfOver = entry => entry.marketKey === 'firstHalfTotal' && entry.side === 'over';
const inOrder = entries => ranking.buildNbaShadowOrder(entries).flatMap(group => group.entries);
const fresh = ranking.buildNbaShadowRanking([row], date, now).entries;
const over = fresh.find(halfOver);
assert.equal(fresh.length, 8);
assert.deepEqual(fresh.filter(entry => entry.observationOnly), [over]);
assert.ok(over.score >= 7.2 && over.expectedNet > 0 && over.robustExpectedNet > 0);
assert.equal(freezeNbaForwardSelection(row.result).markets.firstHalfTotal.over.selected, true,
  'observation must not erase high-score evidence from the independent forward record');
assert.ok(inOrder(fresh).some(e => e.marketKey === 'fullTotal' && e.side === 'over'));
assert.ok(inOrder(ranking.buildNbaShadowRanking([fixture('140.5')], date, now).entries)
  .some(e => e.marketKey === 'firstHalfTotal' && e.side === 'under'));
assert.equal(ranking.buildNbaShadowRanking([{ ...row, game: { ...game, league: 'MLB' } }], date, now).entries.length, 0);
for (const modelVersion of ['nba-regular-four-market-v1', 'nba-regular-cross-season-v1', row.result.modelVersion]) {
  const historical = { ...over, modelVersion };
  delete historical.observationOnly;
  assert.deepEqual(inOrder([historical]), []);
  assert.deepEqual(inOrder([{ ...historical, observationOnly: false }]), []);
}
const repriced = { ...row, quote: { ...row.quote, firstHalfTotal: { ...row.quote.firstHalfTotal, line: '100.5' } } };
for (const [board, clock] of [[row, now], [row, now + 180001], [repriced, now], [{ ...row, readOnly: true }, now]]) {
  const entries = [...ranking.buildNbaShadowRanking([board], date, clock).entries,
    ...ranking.buildNbaPreviousRanking([board], date, clock).entries];
  assert.equal(entries.length, 8);
  assert.equal(entries.find(halfOver).score, over.score);
  assert.equal(inOrder(entries).some(halfOver), false);
  const reminder = ranking.buildNbaBetReminder([board], date, clock);
  assert.ok(reminder.candidates.length);
  assert.equal(reminder.candidates.some(halfOver), false);
}

// Use the shipped JSX and ranking functions. Substitute only the ledger and
// hooks so fresh quotes, retained prices and saved tickets render deterministically.
let view = 'ranking';
const ledger = { records: [] };
async function renderModule(file, name) {
  const src = readFileSync(new URL('../app/nba/' + file, import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replaceAll('export default function ', 'function ').replaceAll('export function ', 'function ');
  const { code } = await transform(src + '\nglobalThis.component = ' + name + ';', {
    filename: file, module: { type: 'commonjs' },
    jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  });
  const scope = { React, ...labels, ...display, ...ranking, nbaMarketDisplayState, nbaRowCanWaitForReader,
    nbaMarketScore, nbaMissingScoreReason, dynamic: () => () => null, useNbaBetLedger: () => ledger,
    useState: initial => [initial === 'ranking' ? view : initial, () => {}],
    NbaBetRecordButton: ({ entry, allowNew = true }) => React.createElement('button', {
      'data-test': entry.marketKey + '/' + entry.side, 'data-allow-new': allowNew,
    }),
  };
  vm.runInNewContext(code, scope);
  return (source, clock = now) => renderToStaticMarkup(React.createElement(scope.component, {
    row: source, rows: [source], date, now: clock, onAnalyze: () => {}, busy: false,
  }));
}
const card = await renderModule('main-workspace.js', 'NbaGameCard');
const panel = await renderModule('shadow-ranking.js', 'NbaShadowRanking');
for (const html of [card(row), panel(row), panel(row, now + 180001)]) {
  assert.match(html, /觀察中｜不列入候選或提醒/);
  assert.match(html, /data-test="firstHalfTotal\/over"/);
  assert.ok(html.includes(over.score.toFixed(1)));
  assert.ok(html.includes(over.expectedNet.toFixed(2)) && html.includes(over.robustExpectedNet.toFixed(2)));
}
assert.match(card(row), /data-test="firstHalfTotal\/over" data-allow-new="true"/);
assert.match(panel(row, now + 180001), /data-test="firstHalfTotal\/over" data-allow-new="true"/);
view = 'order';
for (const board of [row, repriced]) assert.doesNotMatch(panel(board), /firstHalfTotal[:/]over/);
const bet = { id: 'stored', date, gameId: game.id, marketKey: 'firstHalfTotal', side: 'over', status: 'OPEN',
  line: '88.5', water: .94, stake: 10000, settlement: { status: 'SETTLED', fraction: 1, profit: 9550 } };
const originalBet = structuredClone(bet);
for (const saved of [bet, { ...bet, status: 'CANCELLED' }, bet]) {
  ledger.records = [saved];
  const html = panel(row);
  assert.doesNotMatch(html, /data-nba-rank-key="[^"]*:firstHalfTotal:over"/);
  assert.equal(html.includes('data-test="firstHalfTotal/over" data-allow-new="false"'), saved.status === 'OPEN');
  assert.equal(nbaManualRecordStats(ledger.records).profit, saved.status === 'OPEN' ? 9550 : 0);
}
assert.deepEqual(row, original);
assert.deepEqual(bet, originalBet);

// A calibrated value belongs to its original market and quote. Never attach it
// to the new price while a fresh analysis is still pending.
assert.doesNotMatch(card(row), /跨季比分誤差加權|本季校正｜預估/);
const openingGame = { ...game, seasonType: 'regular', taipeiDate: '2026-10-23', neutralSite: false,
  season: { year: 2027, type: 'regular' }, startTime: '2026-10-22T23:00:00Z',
  home: { id: 'nba:espn:team:18' }, away: { id: 'nba:espn:team:20' } };
const history = { regularHistory: defaultTraining.history, halfHistory: quarterTraining.history };
const opening = mergeNbaOpeningTotals(analyzeNbaOpening(openingGame, row.quote, history),
  analyzeNbaOpeningTotalsV6Released(openingGame, row.quote, history), openingGame);
const adjusted = { ...row, game: openingGame, result: { ...opening, game: openingGame, gameId: game.id,
  league: 'NBA', date: openingGame.taipeiDate, observedAt } };
assert.doesNotMatch(card(adjusted), /跨季比分誤差加權|本季校正｜預估/);
for (const [key, market] of Object.entries(adjusted.result.marketAnalyses)) {
  market.pointsAdjustment = { version: 'nba-points-v1', baselineQuantity: market.quantity };
  market.quantity = { fullTotal: 220.22, fullRunline: -4.25, firstHalfTotal: 110.11, firstHalfRunline: 2.75 }[key];
}
const html = card(adjusted);
assert.doesNotMatch(html, /開季校正 K=100/);
const updated = structuredClone(adjusted);
const spread = updated.result.marketAnalyses.firstHalfRunline;
spread.pointsAdjustment.line = 2;
spread.pointsAdjustment.halfMargin = { version: 'nba-opening-half-margin-k100-v1', k: 100,
  unshrunk: 3, localCount: 348, weight: 348 / 448 };
spread.quantity = 2 + 348 / 448;
const k100Card = card(updated);
assert.equal(k100Card.match(/開季校正 K=100/g)?.length, 1);
assert.match(k100Card, /開季校正 K=100｜預估分差（主減客）[^<]*<strong>2\.78/);
assert.match(k100Card, /348 場校正樣本.*77\.68%/);
assert.doesNotMatch(k100Card, /例行賽模型｜使用本季/);
assert.match(html, /跨季比分誤差加權｜預估總分[^<]*<strong>220\.22/);
assert.match(html, /跨季比分誤差加權｜預估分差（主減客）[^<]*<strong>-4\.25/);
assert.match(html, /本季校正｜預估總分[^<]*<strong>110\.11/);
assert.match(html, /本季校正｜預估分差（主減客）[^<]*<strong>2\.75/);
const changed = card({ ...adjusted, quote: repriced.quote }).split('<summary>上次分析｜88.5</summary>');
assert.equal(changed.length, 2);
assert.doesNotMatch(changed[0], /110\.11/);
assert.match(changed[1], /110\.11/);
const halfOnly = structuredClone(adjusted);
delete halfOnly.result.marketAnalyses.fullTotal.pointsAdjustment;
halfOnly.result.marketAnalyses.fullRunline.pointsAdjustment.version = 'unverified';
assert.doesNotMatch(card(halfOnly), /跨季比分誤差加權|全場依較早比賽/);
console.log('PASS NBA observation-only first-half over, all-direction scores, current and stale orders, reminders, manual records, per-market calibration display and repricing');
