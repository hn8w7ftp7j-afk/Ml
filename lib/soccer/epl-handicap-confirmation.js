import { eplHandicapFits } from './epl-handicap-frozen.js';
import { evaluateSoccerQuote } from './market-payoff.js';
import { summarizeSoccerPredictionReturns } from './prediction-score.js';
import { predictScoreModel, SOCCER_MODEL_VERSION } from './score-model.js';
import { soccerScoringHash } from './scoring-hash.js';

export const EPL_HANDICAP_CONFIRMATION_VERSION = 'EPL-FT-DC-365D-P001-v1';
const count = 16;
const unavailable = reason => ({ ok: false, reason, eligiblePrediction: false,
  S: null, W: null, R_model: null, R: null, formalEligible: false, executable: false });

// Arithmetic only. Call after validation of the original Reader quote and its
// complete scenario family. The trial price must never enter a Reader receipt.
export function scoreSoccerReviewScenarios({ quote, water = quote?.water, scenarios } = {}) {
  const period = quote?.period, kind = quote?.kind;
  if (!Array.isArray(scenarios) || scenarios.length !== count)
    return unavailable('SOCCER_REVIEW_INCOMPLETE_SCENARIOS');
  if (!['FT', 'HT'].includes(period) || !Number.isFinite(water) || water <= 0
      || typeof quote.line !== 'string' || !(kind === 'HANDICAP'
        ? ['home', 'away'].includes(quote.side) && ['home', 'away'].includes(quote.lineSide)
        : kind === 'TOTAL' && ['over', 'under'].includes(quote.side) && quote.lineSide == null))
    return unavailable('SOCCER_REVIEW_QUOTE_INVALID');
  const trial = { period, kind, direction: quote.side.toUpperCase(), sourceLine: quote.line,
    lineSide: quote.lineSide ?? null, water, waterFormat: 'PROFIT_PER_UNIT' };
  const contract = { type: 'CREDIT_BOUNDARY', period, labelMapping: { home: '主隊', away: '客隊' },
    rebate: { rate: .01, basis: 'SETTLED_PRINCIPAL' },
    provenance: { status: 'ASSUMPTION', note: 'Hypothetical price for prediction screening only' } };
  const rows = [];
  for (const scenario of scenarios) {
    if (scenario?.weight !== 1 / count || (scenario.period != null && scenario.period !== period))
      return unavailable('SOCCER_REVIEW_SCENARIO_MISMATCH');
    const payoff = evaluateSoccerQuote({ quote: trial, distribution: scenario.distribution, contract });
    if (!payoff.ok) return unavailable(payoff.code);
    const cert = payoff.certifiedDifferencePayoff;
    const certified = kind === 'HANDICAP' && cert?.status === 'CERTIFIED_NUMERICAL_MODEL_LAW_INTERVAL'
      && cert.sourceVerification === 'RECOMPUTED_GENERATOR_PMF_AND_COMPLETE_RECTANGLE'
      && cert.infiniteSeriesRemainderIncluded === true && cert.arithmeticRoundingIncluded === true;
    const bounds = certified ? cert.evBounds.net : payoff.evBounds.net;
    rows.push({ id: scenario.id, weight: scenario.weight, lower: bounds.lower, upper: bounds.upper });
  }
  return summarizeSoccerPredictionReturns({ rows, expectedCount: count });
}

// Same deterministic likelihood draws as the published prediction family,
// refitted offline with a 365-day half-life and 0.01 penalty. The model
// cutoffs constrain training only. Original availability remains unverified.
const snapshots = eplHandicapFits().map(({ contentHash, ...fit }) => {
  const valid = contentHash === soccerScoringHash(fit)
    && Date.parse(fit.trainedThrough) + 86400000 < Date.parse(fit.cutoff)
    && fit.models.length === count
    && new Set(fit.models.map(model => model.observationWeighting?.weightsHash)).size === count
    && fit.models.every(model => model.league === 'epl' && model.period === 'REGULATION_FT'
      && model.version === SOCCER_MODEL_VERSION && model.halfLifeDays === 365 && model.penalty === .01
      && model.fit.converged && model.cutoff === fit.cutoff && model.trainingHash === fit.trainingHash
      && model.trainingCount === fit.trainingCount && model.trainedThrough === fit.trainedThrough
      && model.status === 'RESEARCH_ONLY' && model.executable === false);
  return valid ? { ...fit, contentHash } : null;
});

export function eplHandicapConfirmation({ game, quote, water = quote?.water, now = Date.now() } = {}) {
  if (game?.league !== 'epl' || quote?.period !== 'FT' || quote.kind !== 'HANDICAP')
    return unavailable('EPL_HANDICAP_SCOPE_INVALID');
  const homeId = game.home?.sourceId, awayId = game.away?.sourceId;
  if (![homeId, awayId, game.sourceId].every(id => typeof id === 'string' && /^\d{1,16}$/.test(id))
      || homeId === awayId || game.id !== 'soccer:epl:' + game.sourceId
      || (quote.provenance?.gameId != null && quote.provenance.gameId !== game.id))
    return unavailable('EPL_HANDICAP_IDENTITY_MISMATCH');
  const kickoff = Date.parse(game.startTime);
  // Retain the exact evaluation boundary of the two-window comparison.
  const fit = snapshots[kickoff >= Date.parse('2026-11-18T00:00:00Z') ? 1 : 0];
  if (!fit) return unavailable('EPL_HANDICAP_FIT_INVALID');
  const observed = quote.provenance?.observedAt == null ? now : Date.parse(quote.provenance.observedAt);
  if (game.status !== 'scheduled' || !Number.isFinite(now)
      || !(Date.parse(fit.cutoff) < observed && observed <= now && now < kickoff))
    return unavailable('EPL_HANDICAP_TIME_SCOPE_INVALID');
  const input = { league: game.league, startTime: game.startTime, homeId, awayId, neutralSite: game.neutralSite };
  try {
    const scenarios = fit.models.map((model, i) => ({
      id: 'epl-exp-likelihood-' + String(i).padStart(2, '0'), weight: 1 / count,
      distribution: predictScoreModel(model, input),
    }));
    const summary = scoreSoccerReviewScenarios({ quote, water, scenarios });
    return { ...summary, confirmationVersion: EPL_HANDICAP_CONFIRMATION_VERSION, cutoff: fit.cutoff,
      artifactHash: fit.contentHash, trainingHash: fit.trainingHash, trainedThrough: fit.trainedThrough,
      sourcePublicationVerified: false };
  } catch (error) {
    return unavailable(error.message || 'EPL_HANDICAP_REPRICING_UNAVAILABLE');
  }
}
