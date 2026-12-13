import assert from 'node:assert/strict';
import { loadNbaAnalysis } from '../lib/nba/analysis-service.js';
import { loadNbaAnalysisBoard } from '../lib/nba/analysis-board.js';
import { buildNbaAnalysisCapture, restoreNbaAnalysisBoard } from '../lib/nba/analysis-journal.js';
import { validOpeningResult, nbaResultQuoteCurrent } from '../lib/nba/analysis-job-display.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';
import { analyzeNbaOpeningTotalsV6Released } from '../lib/nba/opening-totals-v6-release.js';
import { mergeNbaOpeningTotals } from '../lib/nba/opening-totals-integration.js';
import { defaultTraining } from '../lib/nba/analysis-training.js';
import { quarterTraining } from '../lib/nba/quarter-training.js';
import { canonicalNbaForwardCaptures, freezeNbaForwardSelection, validNbaForwardCapture } from '../lib/nba/forward-validation.js';
import { nbaMarketScore } from '../lib/nba/market-score.js';
import { buildNbaShadowRanking } from '../lib/nba/shadow-ranking.js';
import { createNbaPointsComparison } from '../lib/nba/points-comparison.js';
import { ESPN_NBA_TEAMS, taipeiDate } from '../lib/nba/identity.js';

// Reader and game deliberately fall on different Taipei dates. No client
// timestamp or game-day snapshot may advance the training cutoff.
const date = '2026-12-14', observedAt = '2026-12-13T14:00:00.000Z', now = Date.parse(observedAt) + 2500;
const team = id => ({ id: 'nba:espn:team:' + id, sourceId: String(id), abbreviation: ESPN_NBA_TEAMS[id], league: 'NBA' });
const game = { league: 'NBA', id: 'nba:espn:game:401999001', sourceId: '401999001', gamePk: 401999001,
  taipeiDate: date, season: { year: 2027, type: 'regular' }, seasonType: 'regular', away: team(20), home: team(18),
  neutralSite: false, startTime: '2026-12-13T23:00:00Z', status: 'scheduled', completed: false, timeConfirmed: true };
const quotes = { fullTotal: { line: '216+50', overWater: .94, underWater: .94 },
  fullRunline: { line: '1.5', lineSide: 'away', awayWater: .95, homeWater: .95 },
  firstHalfTotal: { line: '103.5', overWater: .93, underWater: .93 },
  firstHalfRunline: { line: '2+50', lineSide: 'home', awayWater: .95, homeWater: .95 } };
const reader = { ...quotes, league: 'NBA', boardDate: date, boardTime: '07:00', captureKey: 'nba-points-service-test',
  marketStatus: 'open', away: game.away, home: game.home };
const snapshot = { league: 'NBA', boardDate: date, observedAt, pageActivityAt: observedAt, gameCount: 1, games: [reader] };
const schedule = { league: 'NBA', status: 'ready', sources: [{ status: 'ready' }], qa: { status: 'WARNING' }, data: { games: [game] } };
const history = { regularHistory: defaultTraining.history, halfHistory: quarterTraining.history };
const base = mergeNbaOpeningTotals(analyzeNbaOpening(game, quotes, history),
  analyzeNbaOpeningTotalsV6Released(game, quotes, history), game);
assert.ok(validOpeningResult(base, date));
const original = freezeNbaForwardSelection(base);
const reads = [], records = [];
const options = { now, loadSchedule: async () => schedule, loadReader: async () => snapshot,
  loadTraining: async () => ({ status: 'ready', trainingData: defaultTraining, halfTraining: quarterTraining }),
  loadPointsHistory: async args => { reads.push(args); return { status: 'ready', rows: [], anchors: {} }; },
  saveCapture: async analysis => {
    const saved = buildNbaAnalysisCapture(analysis), capturedAt = new Date(now).toISOString();
    records.push({ ...JSON.parse(JSON.stringify(saved)), game_id: game.id, board_date: date, captured_at: capturedAt });
    return { persisted: true, status: 'saved', revision: saved.revision, capturedAt };
  } };
const board = await loadNbaAnalysisBoard(date, options);
assert.equal(board.total, 1);
const query = board.tasks[0].nbaQuery;
const result = await loadNbaAnalysis(query, options);
assert.equal(result.status, 'ready', JSON.stringify(result.issues));
assert.equal(result.pointsVersion, 'nba-points-v1', JSON.stringify(result.issues));
assert.equal(reads.length, 1);
assert.equal(reads[0].observedAt, observedAt);
assert.equal(reads[0].day, taipeiDate(observedAt));
assert.equal(reads[0].day, '2026-12-13');
assert.equal(result.executable, false);
assert.equal(result.promotionEligible, false);
assert.ok(validOpeningResult(result, date));
assert.equal(result.persistence.persisted, true);
assert.equal(records.length, 1);
const record = records[0];
assert.ok(validNbaForwardCapture(record));
assert.equal(canonicalNbaForwardCaptures(records, { now }).length, 4);
assert.deepEqual(record.payload.forwardSelection, freezeNbaForwardSelection(result));
assert.equal(record.payload.pointsVersion, result.pointsVersion);
for (const [key, quote] of Object.entries(quotes)) {
  const m = record.payload.marketAnalyses[key], a = m.pointsAdjustment;
  assert.equal(m.status, 'ready', key);
  assert.deepEqual(m.quote, quote);
  assert.equal(a?.version, result.pointsVersion, key);
  assert.deepEqual(a.baselineSelection, original.markets[key], key);
  assert.deepEqual(a.baselineSides, base.marketAnalyses[key].sides, key);
  assert.equal(a.baselineQuantity, base.marketAnalyses[key].quantity, key);
  assert.notDeepEqual(m.sides, a.baselineSides, key);
  for (const [side, prob] of Object.entries(m.sides)) {
    assert.ok(Math.abs(prob.winProbability + prob.lossProbability + prob.pushProbability - 1) < 1e-8);
    const score = nbaMarketScore(prob)?.score;
    assert.ok(Number.isFinite(score), key + ':' + side);
    assert.equal(record.payload.forwardSelection.markets[key][side].S, score);
  }
}
const comparison = createNbaPointsComparison(date, now);
comparison.add(record);
const report = comparison.finish([]);
assert.equal(report.pairedMarkets, 4);
assert.equal(report.verifiedMarkets, 0);
assert.equal(report.week.current.rate, null);
for (const corrupt of [
  p => { p.marketAnalyses.fullTotal.pointsAdjustment.baselineQuantity += 1; },
  p => { p.marketAnalyses.firstHalfRunline.pointsAdjustment.baselineSelection.home.R += 1; },
  p => { p.marketAnalyses.fullRunline.pointsAdjustment.through = '2026-12-13'; },
  p => { p.marketAnalyses.firstHalfTotal.quantity += 1; },
  p => { p.source.quoteObservedAt = '2026-12-13T16:00:00.000Z'; },
]) {
  const changed = structuredClone(record.payload);
  corrupt(changed);
  assert.equal(validOpeningResult(changed, date), false, 'do not restore inconsistent pricing or cutoff evidence');
}
const restore = b => restoreNbaAnalysisBoard(b, { db: async () => records });
const restored = await restore(board);
assert.equal(restored.savedAnalysisStatus, 'ready');
assert.equal(restored.rows[0].result?.pointsVersion, result.pointsVersion);
assert.ok(nbaResultQuoteCurrent(restored.rows[0], now));
const ranking = buildNbaShadowRanking(restored.rows, date, now);
assert.equal(ranking.entries.length, 8);
assert.equal(ranking.entries.filter(x => x.observationOnly).length, 1);
for (const entry of ranking.entries) {
  const frozen = record.payload.forwardSelection.markets[entry.marketKey][entry.side];
  assert.equal(entry.score, frozen.S);
  assert.equal(entry.expectedNet, frozen.W);
  assert.equal(entry.robustExpectedNet, frozen.R);
}

// A stale page or a contract replacement cannot become a fresh forecast,
// even if the model finished while the old Reader page was still displayed.
const expired = now + 180000;
const stale = await loadNbaAnalysis(query, { ...options, now: expired });
assert.equal(stale.status, 'blocked');
assert.equal(stale.issues[0].code, 'NBA_ANALYSIS_QUOTE_EXPIRED');
assert.equal(reads.length, 1);
const changed = structuredClone(snapshot);
changed.games[0].fullTotal.line = '218.5';
let readerCalls = 0;
const moved = await loadNbaAnalysis(query, { ...options, loadReader: async () => ++readerCalls === 1 ? snapshot : changed });
assert.equal(moved.status, 'blocked');
assert.equal(moved.issues[0].code, 'NBA_ANALYSIS_QUOTE_CHANGED');
const changedBoard = await restore(await loadNbaAnalysisBoard(date, { ...options, loadReader: async () => changed }));
assert.equal(nbaResultQuoteCurrent(changedBoard.rows[0], now), false);
assert.equal(buildNbaShadowRanking(changedBoard.rows, date, now).entries.length, 0);
assert.equal(buildNbaShadowRanking(restored.rows, date, expired).entries.length, 0);
let clock = now, expiredReads = 0;
const timedOut = await loadNbaAnalysis(query, { ...options, now: () => clock,
  loadReader: async () => { if (++expiredReads === 2) clock = expired; return snapshot; } });
assert.equal(timedOut.status, 'blocked');
assert.equal(timedOut.issues[0].code, 'NBA_ANALYSIS_EXPIRED_DURING_REQUEST');
assert.equal(records.length, 1, 'stale and replaced quotes are not persisted');

// Identical prices on a fresh heartbeat are interchangeable within the
// training day. Reusing yesterday's task after Taipei midnight is unsafe.
const heartbeat = observedAt => ({ ...snapshot, observedAt, pageActivityAt: observedAt });
const before = '2026-12-13T15:59:58.000Z', after = '2026-12-13T16:00:01.000Z';
const yesterdayTask = { ...query, observedAt: before };
const acrossMidnight = { ...options, now: Date.parse(after) + 1000, loadReader: async () => heartbeat(after) };
const alreadyChanged = await loadNbaAnalysis(yesterdayTask, acrossMidnight);
assert.equal(alreadyChanged.issues[0].code, 'NBA_ANALYSIS_QUOTE_CHANGED');
assert.equal(alreadyChanged.status, 'blocked');
let midnightReads = 0;
const dayChanged = await loadNbaAnalysis(yesterdayTask, { ...acrossMidnight,
  now: () => midnightReads < 2 ? Date.parse(before) + 1000 : acrossMidnight.now,
  loadReader: async () => heartbeat(++midnightReads === 1 ? before : after) });
assert.equal(dayChanged.issues[0].code, 'NBA_ANALYSIS_QUOTE_CHANGED');
assert.equal(dayChanged.status, 'blocked');
assert.equal(records.length, 1);
const sameDay = await loadNbaAnalysis({ ...query, observedAt: '2026-12-13T13:59:58.000Z' }, options);
assert.equal(sameDay.status, 'ready');
assert.equal(sameDay.pointsCalibration.observedAt, observedAt);
assert.ok(validOpeningResult(sameDay, date));
assert.equal(records.length, 2);
console.log('NBA points service PASS: real four-market adjustments, original and current frozen decisions, pregame cutoff, archive, board restore, 8 scores, observation isolation, stale/changed contracts, midnight rollover');
