import assert from 'node:assert/strict';
import { nbaBetAnalysisFixture } from './fixtures/nba-bet-analysis-evidence.mjs';
import { nbaBetAnalysisEvidence, validNbaBetAnalysisEvidence } from '../lib/nba/bet-analysis-evidence.js';
import { buildNbaAnalysisCapture } from '../lib/nba/analysis-journal.js';
import { nbaCaptureRevision, NBA_FORWARD_MARKETS } from '../lib/nba/forward-validation.js';
import { nbaManualContractHash } from '../lib/nba/manual-bet-settlement.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';

function extract({ record, capture }) {
  return nbaBetAnalysisEvidence(record, capture);
}
function rehash({ record, capture }) {
  capture.revision = nbaCaptureRevision(capture.payload);
  record.analysisRevision = capture.revision;
  return { record, capture };
}
function reorder(value) {
  return Array.isArray(value) ? value.map(reorder) : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).reverse().map(key => [key, reorder(value[key])])) : value;
}

for (const key of NBA_FORWARD_MARKETS) {
  for (const side of key.endsWith('Total') ? ['over', 'under'] : ['away', 'home']) {
    const fixture = nbaBetAnalysisFixture(key, side), original = structuredClone(fixture);
    const { record, capture } = fixture;
    const saved = extract(fixture), frozen = capture.payload.forwardSelection.markets[key][side];
    assert.equal(saved.status, 'VERIFIED');
    assert.ok(Object.isFrozen(saved));
    for (const field of ['W', 'R', 'S']) assert.equal(saved[field], frozen[field]);
    for (const field of ['engineVersion', 'modelVersion', 'quoteHash']) assert.equal(saved[field], capture.payload[field]);
    assert.equal(saved.capturedAt, capture.captured_at_exact);
    assert.equal(saved.revision, capture.revision);
    assert.equal(saved.contractHash, nbaManualContractHash(record));
    assert.equal(validNbaBetAnalysisEvidence(record, saved), true);
    assert.deepEqual(extract(reorder(fixture)), saved);
    assert.deepEqual(fixture, original);
    const hydrated = reorder({ ...record, analysisEvidence: saved, status: 'CANCELLED', recordHistory: [{ action: 'cancel' }] });
    assert.equal(validNbaBetAnalysisEvidence(hydrated), true);
    assert.equal(validNbaBetAnalysisEvidence({ ...hydrated, status: 'OPEN', settlementStatus: 'SETTLED' }), true);
    assert.equal(nbaManualContractHash(hydrated), nbaManualContractHash(record));
    assert.equal(validNbaBetAnalysisEvidence({ ...record, id: 'different' }, saved), false);
    assert.equal(validNbaBetAnalysisEvidence({ ...record, recordedAt: capture.captured_at_exact }, saved), false);
    assert.equal(validNbaBetAnalysisEvidence({ ...record, line: '99平' }, saved), false);
    assert.equal(validNbaBetAnalysisEvidence({ ...record, side: 'other' }, saved), false);
    for (const [field, value] of Object.entries({ contractHash: 'a'.repeat(64), revision: 'b'.repeat(64), W: 1, R: -123, S: 1.1,
      engineVersion: 'other', modelVersion: 'other', formulaVersion: 'other', evidenceHash: '0'.repeat(64) })) {
      assert.equal(validNbaBetAnalysisEvidence(record, { ...saved, [field]: value }), false, field);
    }
  }
}

const { record, capture } = nbaBetAnalysisFixture();
assert.equal(validNbaBetAnalysisEvidence(record), false);
assert.equal(nbaBetAnalysisEvidence(record, null), null);
assert.equal(nbaBetAnalysisEvidence(null, capture), null);
assert.equal(extract(nbaBetAnalysisFixture('fullRunline', 'home')).W < 0, true);
for (const patch of [
  { analysisRevision: null }, { analysisRevision: '1'.repeat(64) }, { gameId: 'nba:espn:game:12' }, { date: '2026-10-23' },
  { away: record.home, home: record.away }, { league: 'MLB' }, { startTime: null }, { startTime: record.recordedAt },
  { recordedAt: record.startTime }, { recordedAt: capture.captured_at }, { side: 'over' }, { marketKey: 'firstHalfRunline' },
  { line: '2+25' }, { lineSide: 'home' }, { water: .93 }, { stake: 9999 },
]) assert.equal(nbaBetAnalysisEvidence({ ...record, ...patch }, capture), null, JSON.stringify(patch));
assert.equal(nbaBetAnalysisEvidence(record, { ...capture, board_date: '2026-10-23' }), null);
assert.equal(nbaBetAnalysisEvidence(record, { ...capture, game_id: 'nba:espn:game:321' }), null);
assert.equal(nbaBetAnalysisEvidence(record, { ...capture, captured_at_exact: record.startTime }), null);

// The immutable DB revision, not a plausible score in the HTTP request, is authoritative.
const injected = { ...record, S: 8.9, W: 999, R: 987, analysisEvidence: { S: 8.9, status: 'VERIFIED' } };
assert.deepEqual(nbaBetAnalysisEvidence(injected, capture), extract({ record, capture }));
const edited = structuredClone(capture);
edited.payload.forwardSelection.markets.fullRunline.away.S = 8.1;
assert.equal(nbaBetAnalysisEvidence(record, edited), null);
for (const mutate of [
  p => { p.forwardCaptureHashVersion = null; }, p => { p.forwardSelection = null; }, p => { p.league = 'MLB'; },
  p => { p.game.home.league = 'EPL'; }, p => { p.game.away.abbreviation = 'LAL'; }, p => { p.game.sourceId = '99'; },
  p => { p.game.status = 'live'; }, p => { p.generatedAt = record.recordedAt; }, p => { p.observedAt = record.startTime; },
  p => { p.forwardSelection.markets.fullRunline.away.S = '8.0'; },
  p => { p.forwardSelection.markets.fullRunline.away.W = 0; }, p => { p.forwardSelection.markets.fullRunline.away.R = 0; },
  p => { p.forwardSelection.markets.fullRunline.away.selected = false; }, p => { p.forwardSelection.executable = true; },
  p => { p.marketAnalyses.fullRunline.sides.home.winProbability = 0; }, p => { p.marketAnalyses.fullRunline.status = 'blocked'; },
  p => { p.marketAnalyses.fullRunline.quote = { ...p.quotes.fullRunline, awayWater: .93 }; },
]) {
  const fixture = nbaBetAnalysisFixture();
  mutate(fixture.capture.payload);
  assert.equal(extract(rehash(fixture)), null, String(mutate));
}

// A valid observation without enough stress samples keeps its W, no zero or substitute score.
const unscored = nbaBetAnalysisFixture();
unscored.capture.payload.marketAnalyses.fullRunline.sides.away.robustExpectedNet = null;
Object.assign(unscored.capture, buildNbaAnalysisCapture(unscored.capture.payload));
const missing = extract(rehash(unscored));
assert.equal(missing.W, 4.57);
assert.equal(missing.R, null);
assert.equal(missing.S, null);
assert.equal(missing.reason, 'missing_valid_stress_score');
assert.equal(validNbaBetAnalysisEvidence(unscored.record, missing), true);
unscored.capture.payload.forwardSelection.markets.fullRunline.away.S = 3.1;
unscored.capture.payload.forwardSelection.markets.fullRunline.away.reason = 'frozen_shadow_score';
assert.equal(extract(rehash(unscored)), null);

// A different archived policy keeps its original selection and score. No re-rating.
const old = nbaBetAnalysisFixture();
old.capture.payload.forwardSelection.formulaVersion = 'previous-policy-fixture';
old.capture.payload.forwardSelection.markets.fullRunline.away.S = 7.4;
assert.equal(extract(rehash(old)).S, 7.4);

// Replay the actual cross-season model with a synthetic next-season date, then round-trip the full JSONB shape.
const liveShape = nbaBetAnalysisFixture();
const shift = text => text.replace('2025-', '2026-');
const p = liveShape.capture.payload;
const game = { ...p.game, neutralSite: false, season: { year: 2027, type: 'regular' }, taipeiDate: shift(p.date), startTime: shift(p.game.startTime) };
const opening = analyzeNbaOpening(game, p.quotes);
assert.equal(opening.status, 'ready');
const current = buildNbaAnalysisCapture({ ...opening, game, league: 'NBA', gameId: game.id, date: game.taipeiDate,
  generatedAt: shift(p.generatedAt), observedAt: shift(p.observedAt), quoteHash: p.quoteHash, captureKey: p.captureKey });
const replay = nbaBetAnalysisEvidence({ ...record, analysisRevision: current.revision, date: game.taipeiDate,
  startTime: game.startTime, recordedAt: shift(record.recordedAt) }, reorder(JSON.parse(JSON.stringify({ ...current, captured_at_exact: shift(capture.captured_at_exact) }))));
assert.equal(replay.S, current.payload.forwardSelection.markets.fullRunline.away.S);
assert.equal(replay.W, opening.marketAnalyses.fullRunline.sides.away.expectedNet);
console.log('PASS NBA saved analysis evidence: all eight directions, exact contract and revision, archive clock, null stress, stale/injected data excluded, JSONB order and cross-season model');
