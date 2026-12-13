import { deterministicScore } from '../deterministic-score.js';

// Ranking-only. Never change the original Reader quote or its S, W or R.
export const SOCCER_WATER_REVIEW_VERSION = 'EPL-UCL-PREDICTION-REVIEW-v1';
export function soccerWaterRule(league, quote) {
  const { period, kind, side, lineSide, line } = quote;
  if (kind === 'TOTAL') return league === 'epl' && period === 'FT' && side === 'over'
    ? { delta: .04, dual: false } : null;
  if (kind !== 'HANDICAP') return null;
  // A tied score on 0-50 costs the listed giver half. On 0+50 it is
  // the opposite team that surrenders half. Neither is level ball.
  const level = /^0+(?:\.0+)?(?:平|[+-]0+)?$/.test(line);
  const giving = !level && (side === lineSide) !== /^0+(?:\.0+)?\+/.test(line);
  if (league === 'ucl' && period === 'HT') return { delta: level ? .08 : .20, dual: false };
  if (league === 'epl' && period === 'FT') return { delta: giving ? .06 : 0, dual: true };
  if (league === 'epl' && period === 'HT' && giving) return { delta: .12, dual: false };
  return null;
}

export function passesReviewScore(value) {
  if (value?.scenarioCount !== 16 || ![value.S, value.W, value.R_model].every(Number.isFinite)
      || value.S < 7.2 || value.W <= 0 || value.R_model <= 0) return false;
  return deterministicScore({ weightedEV: value.W, robustEV: value.R_model,
    actualWater: true, qaPassed: true, executable: false }).score === value.S;
}

// Reselecting after a failed trial would silently promote a worse price.
// Only a failed original-price second model is excluded *before* selection.
export function soccerReviewState(game, quote) {
  const rule = soccerWaterRule(game.league, quote);
  if (!rule) return { basePassed: true, passed: true };
  const r = quote.waterReview;
  const valid = r?.version === SOCCER_WATER_REVIEW_VERSION && r.gameId === game.id
    && r.league === game.league && r.sourceQuoteKey === quote.key && r.originalWater === quote.water
    && r.delta === rule.delta && r.dual === rule.dual && r.formalEligible === false && r.executable === false;
  const basePassed = !rule.dual || Boolean(valid && r.basePassed === true && passesReviewScore(r.secondary));
  const passed = Boolean(valid && basePassed && r.passed === true && r.reason === null
    && r.trialWater > 0 && Math.abs(quote.water - rule.delta - r.trialWater) < 1e-12
    && (!rule.delta || (passesReviewScore(r.primary) && (!rule.dual || (passesReviewScore(r.secondaryTrial)
      && r.secondary.artifactHash === r.secondaryTrial.artifactHash)))));
  return { basePassed, passed };
}
