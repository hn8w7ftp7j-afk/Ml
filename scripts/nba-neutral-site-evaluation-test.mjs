import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openingTraining } from '../lib/nba/opening-training.js';
import { evaluateNeutralMargins, evaluateNeutralSite } from './nba-neutral-site-evaluation.mjs';

const report = evaluateNeutralSite();
const saved = JSON.parse(readFileSync(new URL('../docs/nba-neutral-site-evaluation.json', import.meta.url)));
assert.deepEqual(report, saved, 'research report must replay from source and model artifacts');
assert.equal(report.archivedGames, 23050);
assert.equal(report.status, 'BLOCKED_NEUTRAL_VALIDATION');
assert.deepEqual(report.unresolvedNeutralFlagGameIds, ['nba:espn:game:401607495']);
assert.deepEqual(report.cupFinalIdsPresentInRegularArchive, ['nba:espn:game:401607495','nba:espn:game:401734908']);
assert.deepEqual(report.primaryCohortCupFinalIds, { spread: [], totals: [] });
assert.equal(report.anyOriginalHoldoutMarketPassed, false);
assert.equal(report.historicalBettingWinRate, null);
assert.equal(report.promotionEligible, false);

const { spreadHoldout, totalsHoldout, totalsOffHomeVenueSensitivity, recentTotals, restart } = report.cohorts;
assert.deepEqual(totalsHoldout.gameIds, []);
assert.deepEqual(totalsOffHomeVenueSensitivity.gameIds, ['nba:espn:game:310304017', 'nba:espn:game:310305017']);
assert.equal(report.affirmativeArchiveFlagsAfterKnownConflicts, report.providerNeutralGames - 1);
assert.equal(report.documentedThirdCityIdsWithBothNeutralFlagsFalse.length, 5);
assert.deepEqual(new Set(Object.values(spreadHoldout.targets).map(row => row.market)), new Set(['fullRunline','firstHalfRunline']));
assert.deepEqual(new Set(Object.values(totalsHoldout.targets).map(row => row.market)), new Set(['fullTotal','firstHalfTotal']));
assert.equal(recentTotals.role, 'viewed_v6_development_year_not_independent');
for (const [cohort, count] of [[spreadHoldout, 5], [recentTotals, 5], [totalsHoldout, 0], [totalsOffHomeVenueSensitivity, 2], [restart, 88]]) {
  assert.equal(new Set(cohort.gameIds).size, count);
  for (const evidence of Object.values(cohort.targets)) {
    assert.equal(evidence.historicalGatesPassed, false);
    assert.equal(evidence.missingTargetPredictions, 0);
    assert.equal(evidence.metrics.samples, count);
    assert.equal(evidence.metrics.probabilitySamples, count);
    assert.ok(evidence.failedChecks.length > 0);
    if (cohort === restart) {
      assert.equal(evidence.metrics.earlySamples, 0);
      assert.equal(evidence.metrics.earlyModelMAE, null);
    }
  }
}

// A future label and a different game from the same season do not change the
// reference probabilities or point errors of the five selected targets.
const chosen = new Set(spreadHoldout.gameIds);
const year = spreadHoldout.year;
const incidental = openingTraining.observations.find(row => row.year === year && !chosen.has(row.gameId));
const extras = [{...incidental, year: year + 1, actual: null}, {...incidental, actual: null}];
assert.deepEqual(evaluateNeutralMargins({observations: [...openingTraining.observations,...extras]}, year, chosen), spreadHoldout.targets);
const incomplete = evaluateNeutralMargins(openingTraining, year, new Set([...chosen,'nba:espn:game:999999999']));
assert.ok(incomplete.fullMargin.failedChecks.includes('incomplete_neutral_cohort'));
assert.equal(incomplete.fullMargin.missingTargetPredictions, 1);
const selectedRow = openingTraining.observations.find(row => chosen.has(row.gameId));
const futureFit = {...selectedRow, trainedThrough: selectedRow.date};
assert.throws(() => evaluateNeutralMargins({observations: [futureFit]}, year, chosen), /future V1 fit/);
assert.throws(() => evaluateNeutralMargins({observations: [selectedRow,selectedRow]}, year, chosen), /duplicate/);
console.log('PASS frozen NBA neutral holdouts, source-backed cohorts, exact game coverage, chronological fit, mature restart isolation and no promotion');
