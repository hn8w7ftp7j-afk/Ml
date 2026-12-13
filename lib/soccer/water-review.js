import Decimal from 'decimal.js';
import { eplHandicapConfirmation, scoreSoccerReviewScenarios } from './epl-handicap-confirmation.js';
import { passesReviewScore, soccerWaterRule, SOCCER_WATER_REVIEW_VERSION } from './water-review-policy.js';

function compact(result) {
  if (!result?.ok) return null;
  const { S, W, R_model, scenarioCount, confirmationVersion, cutoff, artifactHash } = result;
  return { S, W, R_model, scenarioCount, ...(confirmationVersion ? { confirmationVersion, cutoff, artifactHash } : {}) };
}

// Called only with validated publisher inputs. No hypothetical price is ever
// signed, forwarded as a real price, written to the ledger or used to settle.
export function reviewSoccerPrediction({ game, quote, research, now }) {
  const rule = soccerWaterRule(game.league, quote);
  if (!rule) return null;
  const { delta, dual } = rule;
  const trialWater = new Decimal(quote.water).minus(delta).toNumber();
  const review = { version: SOCCER_WATER_REVIEW_VERSION, league: game.league, gameId: game.id,
    sourceQuoteKey: quote.key, originalWater: quote.water, delta, dual, trialWater,
    basePassed: !dual, passed: false, primary: null, secondary: null, secondaryTrial: null,
    scenarioArtifactHash: research?.artifactHash ?? null, formalEligible: false, executable: false };
  const fail = reason => ({ ...review, reason });
  try {
    if (dual) {
      const second = eplHandicapConfirmation({ game, quote, now });
      review.secondary = compact(second);
      if (!passesReviewScore(review.secondary)) return fail(second.reason || 'SECONDARY_BELOW_THRESHOLD');
      review.basePassed = true;
    }
    if (delta) {
      if (!(trialWater > 0)) return fail('NONPOSITIVE_TRIAL_WATER');
      const period = research?.periods?.[quote.period];
      if (research?.status !== 'RESEARCH_ONLY' || period?.status !== 'RESEARCH_SCENARIOS_AVAILABLE'
          || period.failed !== 0 || period.attempted !== 16 || period.count !== 16 || period.weightsRenormalized !== false
          || !period.scenarios.every(s => s.gameId === game.id && s.league === game.league && s.period === quote.period))
        return fail('REVIEW_SCENARIOS_UNAVAILABLE');
      const primary = scoreSoccerReviewScenarios({ quote, water: trialWater, scenarios: period.scenarios });
      review.primary = compact(primary);
      if (!passesReviewScore(review.primary)) return fail(primary.reason || 'TRIAL_BELOW_THRESHOLD');
      if (dual) {
        const other = eplHandicapConfirmation({ game, quote, water: trialWater, now });
        review.secondaryTrial = compact(other);
        if (!passesReviewScore(review.secondaryTrial)) return fail(other.reason || 'SECONDARY_TRIAL_BELOW_THRESHOLD');
      }
    }
    return { ...review, reason: null, passed: true };
  } catch {
    // A failed trial excludes this prediction only. Keep its original score.
    return fail('REVIEW_CALCULATION_UNAVAILABLE');
  }
}
