import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import * as ranking from '../lib/nba/shadow-ranking.js';
import * as labels from '../lib/nba/labels.js';
import * as display from '../lib/nba/analysis-job-display.js';
import * as review from '../lib/nba/favorite-review.js';
import { regularMarket } from '../lib/nba/regular-markets.js';
import { nbaMarketDisplayState } from '../lib/nba/market-display-state.js';
import { nbaRowCanWaitForReader } from '../lib/nba/reader-analysis-wait.js';
import { nbaMarketScore, nbaMissingScoreReason } from '../lib/nba/market-score.js';
import { nbaManualRecordStats } from '../lib/nba/manual-bet-stats.js';
import { freezeNbaForwardSelection } from '../lib/nba/forward-validation.js';

const date = '2027-01-02', observedAt = '2027-01-01T21:00:00.000Z', now = Date.parse(observedAt);
const game = {
  league: 'NBA', id: 'nba:espn:game:401999123', sourceId: '401999123', seasonType: 'regular',
  season: { year: 2027, type: 'regular' }, neutralSite: false, taipeiDate: date, status: 'scheduled',
  completed: false, timeConfirmed: true, startTime: '2027-01-02T01:00:00.000Z',
  away: { id: 'nba:espn:team:2', abbreviation: 'BOS' }, home: { id: 'nba:espn:team:18', abbreviation: 'NY' },
};
const history = ['2026-11-01', '2026-11-24', '2026-12-24'].flatMap(day =>
  Array.from({ length: 30 }, (_, i) => ({ date: day, error: i % 15 - 7 })));

function fixture({ homeDate = '2026-12-31', awayDate = '2026-12-31', lineSide = 'home', margin = 6 } = {}) {
  const schedule = review.favoriteSchedule(game, [
    { date: homeDate, year: 2027, seasonType: 'regular', gameId: 'nba:espn:game:401999101',
      homeId: 'nba:espn:team:15', awayId: game.home.id },
    { date: awayDate, year: 2027, seasonType: 'regular', gameId: 'nba:espn:game:401999102',
      homeId: game.away.id, awayId: 'nba:espn:team:27' },
  ]);
  const quotes = {
    fullTotal: { line: '217.5', overWater: .95, underWater: .95 },
    fullRunline: { line: '3-25', lineSide, homeWater: .95, awayWater: .95 },
    firstHalfTotal: { line: '108.5', overWater: .95, underWater: .95 },
    firstHalfRunline: { line: '1.5', lineSide: 'home', homeWater: .95, awayWater: .95 },
  };
  const centers = { fullTotal: 220, fullRunline: margin, firstHalfTotal: 111, firstHalfRunline: 4 };
  const marketAnalyses = Object.fromEntries(Object.entries(quotes).map(([key, price]) =>
    [key, regularMarket(key, price, centers[key], history, date)]));
  const result = {
    status: 'ready', executable: false, strictPointInTime: false, promotionEligible: false,
    league: 'NBA', game, gameId: game.id, date, observedAt, modelVersion: 'nba-regular-four-market-v1',
    regularAnalysis: { fullTotal: 220, fullMargin: margin, halfTotal: 111, halfMargin: 4,
      through: history.at(-1).date, fullSamples: history.length, halfSamples: history.length, limitations: [] },
    quotes, marketAnalyses,
  };
  assert.ok(display.validRegularResult(result, date));
  return { game, result, favoriteSchedule: schedule, quote: structuredClone(quotes),
    observedAt, pageActivityAt: observedAt, canAnalyze: true, jobState: 'ready' };
}

const watched = fixture(), original = structuredClone(watched);
const retained = fixture({ homeDate: '2026-12-30' });
const reversed = fixture({ lineSide: 'away', margin: -6 });
const dog = fixture({ margin: -2 });
const current = row => ranking.buildNbaShadowRanking([row], date, now).entries;
const order = entries => ranking.buildNbaShadowOrder(entries).flatMap(group => group.entries);
const full = e => e.marketKey === 'fullRunline';
const home = e => full(e) && e.side === 'home';
const away = e => full(e) && e.side === 'away';
const entry = current(watched).find(home);
assert.ok(entry.score >= 7.2 && entry.expectedNet > 0 && entry.robustExpectedNet > 0);
assert.ok(freezeNbaForwardSelection(watched.result).markets.fullRunline.home.selected,
  'The independent high-score evidence must survive the candidate review.');
assert.equal(current(watched).length, 8);
assert.equal(current(watched).find(away).observationOnly, false);
assert.deepEqual(current(watched).filter(e => !home(e)), current(retained).filter(e => !home(e)));
assert.equal(entry.observationOnly, true);
assert.match(entry.favoriteReview.label, /賽程複核未通過/);
assert.equal(current(retained).find(home).observationOnly, false);
assert.ok(!order(current(watched)).some(full), 'An observed favorite cannot be replaced by an unqualified dog.');
assert.ok(order(current(retained)).some(home));
assert.ok(order(current(reversed)).some(away), 'Equal rest may retain the road favorite.');
assert.ok(order(current(dog)).some(away), 'A separately qualified underdog is unaffected.');
assert.ok(order(current(watched)).some(e => e.marketKey === 'firstHalfRunline' && e.side === 'home'));
assert.ok(!order(current(watched)).some(e => e.marketKey === 'firstHalfTotal' && e.side === 'over'));
const restored = structuredClone(watched);
restored.result.favoriteSchedule = restored.favoriteSchedule;
delete restored.favoriteSchedule;
assert.ok(!order(current(restored)).some(home));
assert.equal(current(restored).find(home).favoriteReview.label, entry.favoriteReview.label);
const moved = structuredClone(watched);
moved.quote.fullRunline.lineSide = 'away';
assert.equal(current(moved).length, 0);
const previous = ranking.buildNbaPreviousRanking([moved], date, now).entries;
assert.equal(previous.find(home).observationOnly, true);
assert.equal(previous.find(away).observationOnly, false);
assert.ok(!order(previous).some(full));
for (const scope of [date, [date]]) {
  const candidates = (row, clock = now) => ranking.buildNbaBetReminder([row], scope, clock).candidates;
  assert.ok(!candidates(watched).some(full));
  assert.ok(!candidates(watched, now + 180001).some(full));
  assert.ok(!candidates(moved).some(full));
  assert.ok(candidates(retained).some(home));
  assert.ok(candidates(dog).some(away));
}

// Exercise the shipped card and rankings in both views without posting to a live ledger.
let view = 'ranking';
const ledger = { records: [] };
async function renderModule(file, name) {
  const src = readFileSync(new URL('../app/nba/' + file, import.meta.url), 'utf8')
    .replace(/^import .*;\n/gm, '').replaceAll('export default function ', 'function ').replaceAll('export function ', 'function ');
  const { code } = await transform(src + '\nglobalThis.component = ' + name + ';', {
    filename: file, module: { type: 'commonjs' },
    jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } },
  });
  const scope = { React, ...labels, ...display, ...ranking, ...review, nbaMarketDisplayState, nbaRowCanWaitForReader,
    nbaMarketScore, nbaMissingScoreReason, dynamic: () => () => null, useNbaBetLedger: () => ledger,
    useState: initial => [initial === 'ranking' ? view : initial, () => {}],
    NbaBetRecordButton: ({ entry, allowNew = true }) => React.createElement('button', {
      'data-direction': entry.marketKey + '/' + entry.side, 'data-allow-new': allowNew,
    }),
  };
  vm.runInNewContext(code, scope);
  return (row, clock = now) => renderToStaticMarkup(React.createElement(scope.component, {
    row, rows: [row], date, now: clock, onAnalyze: () => {}, busy: false,
  }));
}
const card = await renderModule('main-workspace.js', 'NbaGameCard');
const panel = await renderModule('shadow-ranking.js', 'NbaShadowRanking');
for (const html of [card(watched), panel(watched), panel(watched, now + 180001)]) {
  assert.ok(html.includes(entry.favoriteReview.label));
  assert.match(html, /觀察中｜不列入候選或提醒/);
  assert.match(html, /data-direction="fullRunline\/home" data-allow-new="true"/);
  assert.ok(html.includes(entry.score.toFixed(1)) && html.includes(entry.expectedNet.toFixed(2))
    && html.includes(entry.robustExpectedNet.toFixed(2)));
}
for (const render of [card, panel]) {
  assert.doesNotMatch(render(retained), /賽程複核未通過/);
  assert.doesNotMatch(render(reversed), /賽程複核未通過/);
  assert.ok(render(moved).includes(entry.favoriteReview.label), 'Changing the live favorite cannot rewrite the previous quote.');
}
view = 'order';
for (const row of [watched, moved, restored]) assert.doesNotMatch(panel(row), /fullRunline[:/]home/);
assert.match(panel(retained), /fullRunline:home/);
assert.match(panel(dog), /fullRunline:away/);
const record = { id: 'existing', date, gameId: game.id, marketKey: 'fullRunline', side: 'home',
  lineSide: 'home', line: '3-25', status: 'OPEN', water: .95, stake: 10000,
  settlement: { status: 'SETTLED', fraction: 1, profit: 9650 } };
for (const status of ['OPEN', 'CANCELLED', 'OPEN']) {
  ledger.records = [{ ...record, status }];
  const html = panel(watched);
  assert.doesNotMatch(html, /data-nba-rank-key="[^"]*:fullRunline:home"/);
  assert.equal(html.includes('data-direction="fullRunline/home" data-allow-new="false"'), status === 'OPEN');
  assert.equal(nbaManualRecordStats(ledger.records).profit, status === 'OPEN' ? 9650 : 0);
}
assert.deepEqual(watched, original);
console.log('PASS NBA favorite schedule card, current/previous rankings, line-side changes, reminders and archived manual records');
