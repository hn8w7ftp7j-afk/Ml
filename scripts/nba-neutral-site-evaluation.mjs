import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { openingTraining } from '../lib/nba/opening-training.js';
import { openingResearchHistory } from '../lib/nba/opening-research-history.js';
import { openingIndependentHistory } from '../lib/nba/opening-independent-history.js';
import { openingV6IndependentHistory } from '../lib/nba/opening-v6-independent-history.js';
import { buildOpeningTraining, validateOpeningHistory, openingVariableAccepted } from '../lib/nba/opening-core.js';
import { openingValidation } from '../lib/nba/opening-validation.js';
import { nbaOpeningValidationDiagnostics } from '../lib/nba/opening-diagnostics.js';
import { buildOpeningResearchBaselineObservations, openingResearchReadiness } from '../lib/nba/opening-research.js';
import { buildTotalsV6Observations, totalsV6Metrics, totalsV6Probability, totalsV6Hash, totalsV6Candidate, TOTALS_V6_PROTOCOL_HASH } from '../lib/nba/opening-research-v6.js';
import { openingTotalsV6Independent, openingTotalsV6Development } from '../lib/nba/opening-totals-v6-evidence.js';
import { buildNeutralVenueCohorts } from '../lib/nba/research-neutral-venues.js';

const compareGames = (left, right) => left.date.localeCompare(right.date) || left.gameId.localeCompare(right.gameId);
const V1_OBSERVATIONS_HASH = '52943596ad456caab6ea19bd1553909ca0729cc06cabe955d0c51f3f0f2fa341';
const V1_TARGETS = ['fullMargin', 'halfMargin'];
const V6_TARGETS = ['fullTotal', 'halfTotal'];

// These markets have different published candidates, comparators and holdouts.
// A metric can only describe the source games actually predicted and graded.
const metricKeys = ['samples', 'earlySamples', 'probabilitySamples', 'modelMAE', 'baselineMAE',
  'earlyModelMAE', 'earlyBaselineMAE', 'modelBrier', 'baselineBrier', 'modelLogLoss', 'baselineLogLoss'];

function metricsForReport(metrics) {
  return Object.fromEntries(metricKeys.map(key => [key, Number.isFinite(metrics[key]) ? metrics[key] : null]));
}

export function evaluateNeutralMargins(training, year, targetIds) {
  const observations = training.observations.filter(row => row.year <= year &&
    (row.year < year || targetIds.has(row.gameId)));
  const targets = observations.filter(row => row.year === year);
  assert.equal(new Set(targets.map(row => row.gameId)).size, targets.length, 'duplicate V1 target');
  assert.ok(targets.every(row => row.trainedThrough < row.date), 'future V1 fit');

  // The established probability validation uses all eligible prior-year errors.
  // Restricting them to neutral games would silently change the candidate.
  const replay = openingValidation({ observations }, year);
  return Object.fromEntries(V1_TARGETS.map(key => {
    const metrics = metricsForReport(replay.metrics[key]);
    const market = key === 'fullMargin' ? 'fullRunline' : 'firstHalfRunline';
    const complete = targets.length === targetIds.size && metrics.probabilitySamples === targets.length;
    const passed = complete && openingVariableAccepted(metrics);
    const diagnostic = nbaOpeningValidationDiagnostics({ market, metrics, acceptance: passed, validationYear: year });
    return [key, { market, metrics, historicalGatesPassed: passed,
      failedChecks: [...diagnostic.failedChecks.filter(check => check !== 'acceptanceFlag'),
        ...(complete ? [] : ['incomplete_neutral_cohort'])],
      missingTargetPredictions: targetIds.size - targets.length }];
  }));
}

export function evaluateNeutralTotals(history, targetIds) {
  return Object.fromEntries(V6_TARGETS.map(target => {
    const observations = buildTotalsV6Observations(history, target);
    const baseline = buildOpeningResearchBaselineObservations(history, target);
    const targets = observations.filter(row => targetIds.has(row.gameId));
    assert.equal(new Set(targets.map(row => row.gameId)).size, targets.length, 'duplicate V6 target');
    const expected = openingTotalsV6Independent.targets[target].candidate.candidateId;
    assert.equal(expected, totalsV6Candidate(target).candidateId, 'frozen V6 candidate changed');
    assert.ok(targets.every(row => row.candidateId === expected), 'unexpected V6 candidate');
    const probabilities = targets.flatMap(row => {
      const result = totalsV6Probability(row, observations, target, baseline);
      if (!result) return [];
      assert.ok(result.through < row.date && result.baselineThrough < row.date, 'future V6 probability residual');
      return [result];
    });
    const metrics = metricsForReport(totalsV6Metrics(targets, probabilities));
    const readiness = openingResearchReadiness(metrics);
    const complete = targets.length === targetIds.size && probabilities.length === targets.length;
    return [target, { market: target === 'fullTotal' ? 'fullTotal' : 'firstHalfTotal',
      metrics, historicalGatesPassed: complete && readiness.readyForIndependentValidation,
      failedChecks: [...readiness.reasons, ...(complete ? [] : ['incomplete_neutral_cohort'])], missingTargetPredictions: targetIds.size - targets.length }];
  }));
}

function targetSet(history, ids, year) {
  const index = new Set(ids);
  const rows = history.filter(row => row.year === year && index.has(row.gameId));
  return new Set(rows.map(row => row.gameId));
}

export function evaluateNeutralSite() {
  const groups = [openingV6IndependentHistory, openingIndependentHistory, openingResearchHistory, openingTraining];
  const all = groups.flatMap(group => group.history).sort(compareGames);
  assert.ok(validateOpeningHistory(all), 'invalid or overlapping season archives');
  assert.equal(totalsV6Hash(openingTraining.observations), V1_OBSERVATIONS_HASH, 'frozen V1 observations changed');
  assert.equal(totalsV6Hash(openingV6IndependentHistory.history), openingTotalsV6Independent.sourceHistoryHash);
  assert.equal(openingTotalsV6Independent.protocolHash, TOTALS_V6_PROTOCOL_HASH);

  const venues = buildNeutralVenueCohorts(all);
  const providerNeutral = all.filter(row => row.neutralSite).map(row => row.gameId);
  const flaggedOrDocumented = new Set([...providerNeutral, ...venues.venueCorrections.map(row => row.gameId),
    ...venues.bubbleGameIds]);
  const coveredIds = new Set(all.map(row => row.gameId));
  assert.ok([...flaggedOrDocumented].every(id => coveredIds.has(id)), 'venue evidence points outside the archive');

  const conflictIds = new Set(venues.neutralFlagConflictGameIds);
  assert.ok([...conflictIds].every(id => flaggedOrDocumented.has(id)), 'unknown neutral flag conflict');
  // Official venue and home-city evidence describes the physical setting.
  // The original holdout checks only use affirmative archived site flags.
  const unconflictedFlags = providerNeutral.filter(id => !conflictIds.has(id));
  const offHomeVenueIds = venues.venueCorrections.map(row => row.gameId);

  const evidenceCounts = [...new Set(all.map(row => row.year))].sort((a, b) => a - b).map(year => ({
    year, providerFlagged: targetSet(all, providerNeutral, year).size,
    additionalDocumentedOffHome: targetSet(all, offHomeVenueIds, year).size,
    separateRestart: targetSet(all, venues.bubbleGameIds, year).size,
    disputedFlags: targetSet(all, conflictIds, year).size,
  }));
  const v1Year = openingTraining.validation.holdoutYear;
  const v6Year = openingTotalsV6Independent.holdoutYear;
  const v1Ids = targetSet(all, unconflictedFlags, v1Year);
  const v6Ids = targetSet(all, unconflictedFlags, v6Year);
  const v6OffHomeIds = targetSet(all, offHomeVenueIds, v6Year);
  const v6Development = [...openingResearchHistory.history, ...openingTraining.history].sort(compareGames);
  assert.equal(totalsV6Hash(v6Development), openingTotalsV6Development.historyHash, 'V6 development history changed');
  const cohorts = {
    spreadHoldout: { year: v1Year, role: 'affirmative_archived_flags_subgroup_of_original_v1_holdout', gameIds: [...v1Ids].sort(),
      targets: evaluateNeutralMargins(openingTraining, v1Year, v1Ids) },
    totalsHoldout: { year: v6Year, role: 'affirmative_archived_flags_subgroup_of_original_earlier_era_v6_holdout', gameIds: [...v6Ids].sort(),
      targets: evaluateNeutralTotals(openingV6IndependentHistory.history, v6Ids) },
    totalsOffHomeVenueSensitivity: { year: v6Year, role: 'documented_third_city_both_provider_and_nba_neutral_flags_false',
      gameIds: [...v6OffHomeIds].sort(), targets: evaluateNeutralTotals(openingV6IndependentHistory.history, v6OffHomeIds) },
    recentTotals: { year: v1Year, role: 'viewed_v6_development_year_not_independent', gameIds: [...v1Ids].sort(),
      targets: evaluateNeutralTotals(v6Development, v1Ids) },
  };

  // 2012 is not covered. Use the complete contiguous seasons from 2013 up to
  // the restart. Both model recipes retain their frozen parameters. The 2020
  // observations informed later model development; this is a sensitivity check.
  const restartHistory = all.filter(row => row.year >= 2013 && row.year <= 2020);
  const bubbleIds = targetSet(restartHistory, venues.bubbleGameIds, 2020);
  assert.equal(bubbleIds.size, venues.bubbleGameIds.length, 'restart identity mismatch');
  const transferTraining = buildOpeningTraining(restartHistory, {
    priorWeight: openingTraining.priorWeight, ridgePenalty: openingTraining.ridgePenalty,
  });
  cohorts.restart = { year: 2020, role: 'mature_single_site_restart_retrospective_transfer_not_a_cup_holdout',
    gameIds: [...bubbleIds].sort(), historySha256: totalsV6Hash(restartHistory),
    targets: { ...evaluateNeutralMargins(transferTraining, 2020, bubbleIds),
      ...evaluateNeutralTotals(restartHistory, bubbleIds) } };

  const verifiedHoldouts = [...Object.values(cohorts.spreadHoldout.targets), ...Object.values(cohorts.totalsHoldout.targets)];
  return { version: 'nba-neutral-site-replay-v1', sport: 'NBA', frozenSpreadModel: openingTraining.modelVersion,
    frozenSpreadObservationsSha256: V1_OBSERVATIONS_HASH, frozenTotalsProtocolSha256: TOTALS_V6_PROTOCOL_HASH,
    historySha256: groups.map(source => totalsV6Hash(source.history)), archivedGames: all.length,
    providerNeutralGames: providerNeutral.length, unionOfFlaggedAndDocumentedVenueGames: flaggedOrDocumented.size,
    unresolvedNeutralFlagGameIds: [...conflictIds].sort(), affirmativeArchiveFlagsAfterKnownConflicts: unconflictedFlags.length,
    documentedThirdCityIdsWithBothNeutralFlagsFalse: [...offHomeVenueIds].sort(),
    cupFinalIdsPresentInRegularArchive: venues.cupFinalGameIds,
    primaryCohortCupFinalIds: {
      spread: venues.cupFinalGameIds.filter(id => v1Ids.has(id)),
      totals: venues.cupFinalGameIds.filter(id => v6Ids.has(id)),
    },
    censusScope: 'provider_neutral_flags_physical_off_home_venues_and_restart_are_distinct_cohorts',
    neutralProbabilityCalibration: 'not_established_for_cup_finals',
    evidenceCounts, cohorts,
    anyOriginalHoldoutMarketPassed: verifiedHoldouts.some(row => row.historicalGatesPassed),
    status: verifiedHoldouts.some(row => row.historicalGatesPassed) ? 'REQUIRES_RELEASE_REVIEW' : 'BLOCKED_NEUTRAL_VALIDATION',
    probabilityEvent: 'frozen_pregame_reference_thresholds', historicalBettingWinRate: null,
    historicalReaderPricesEvaluated: false, strictPointInTime: false, promotionEligible: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 2) throw Error('This replay accepts only the versioned archives.');
  process.stdout.write(JSON.stringify(evaluateNeutralSite(), null, 2) + '\n');
}
