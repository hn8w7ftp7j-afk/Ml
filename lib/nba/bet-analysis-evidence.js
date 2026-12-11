import { createHash } from 'node:crypto';
import { canonicalNbaForwardCaptures, frozenNbaForwardSide, nbaTimestampMicros } from './forward-validation.js';
import { NBA_TEAM_LABELS } from './labels.js';
import { nbaManualContractHash } from './manual-bet-settlement.js';

const VERSION = 'nba-manual-bet-analysis-v1';
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

// Only the immutable bet identity and original contract are bound. Cancellation,
// restoration and settlement do not replace or invalidate the original observation.
function evidenceHash(record, data) {
  const entries = Object.keys(data).sort().map(key => [key, data[key]]);
  return createHash('sha256').update(JSON.stringify([record.id, record.recordedAt, entries])).digest('hex');
}

function validData(record, evidence) {
  const { W, R, S, observedAt, generatedAt, capturedAt } = evidence;
  if (!nonempty(record.id) || record.stake !== 10000 || !digest(record.analysisRevision) || record.analysisRevision !== evidence.revision
    || evidence.version !== VERSION || evidence.status !== 'VERIFIED'
    || evidence.contractHash !== nbaManualContractHash(record) || !digest(evidence.quoteHash)
    || ![evidence.modelVersion, evidence.engineVersion, evidence.formulaVersion, evidence.policyVersion].every(nonempty)
    || evidence.engineCommit !== null && (!nonempty(evidence.engineCommit) || !/^[a-f0-9]{40}$/.test(evidence.engineCommit))
    || !Number.isFinite(W) || R !== null && (!Number.isFinite(R) || R > W + 1e-8)
    || S !== null && (!Number.isFinite(S) || !Number.isInteger(S * 10) || S < 1 || S > 8.9 || R === null)
    || evidence.reason !== (S === null ? 'missing_valid_stress_score' : 'frozen_shadow_score')) return false;
  const times = [observedAt, generatedAt, capturedAt, record.recordedAt, record.startTime];
  if (!times.every(nonempty)) return false;
  const [observed, generated, captured, recorded, start] = times.map(nbaTimestampMicros);
  return [observed, generated, captured, recorded, start].every(t => t !== null)
    && observed <= generated && generated <= captured && captured <= recorded && recorded < start;
}

// DB read check, not a client credential. Never accept evidence from a POST body.
export function validNbaBetAnalysisEvidence(record, evidence = record?.analysisEvidence) {
  if (!record || !evidence || !digest(evidence.evidenceHash)) return false;
  const { evidenceHash: savedHash, ...data } = evidence;
  return validData(record, data) && evidenceHash(record, data) === savedHash;
}

// Exactly the server capture selected by the displayed revision. Never use a
// last-known price or recalculate S with a newer policy. A verified match does
// not establish when an external wager took place or grant PIT eligibility.
export function nbaBetAnalysisEvidence(record, capture) {
  const payload = capture?.payload, game = payload?.game;
  if (!record || !digest(record.analysisRevision) || record.analysisRevision !== capture?.revision
    || payload?.forwardCaptureHashVersion !== 'canonical-json-sha256-v1'
    || payload.gameId !== record.gameId || payload.date !== record.date
    || (record.league != null && record.league !== 'NBA') || game?.league !== 'NBA' || game.id !== 'nba:espn:game:' + game.sourceId
    || Date.parse(game.startTime) !== Date.parse(record.startTime)
    || !['away', 'home'].every(side => game[side]?.league === 'NBA' && nonempty(game[side].abbreviation) && nonempty(record[side])
      && [game[side].name, NBA_TEAM_LABELS[game[side].abbreviation]].includes(record[side]))) return null;
  const { marketKey, side } = record;
  // Reuse the forward archive's canonical JSON hash, team IDs, market
  // completeness, probabilities, original quote and strict pre-tipoff checks.
  const [match] = canonicalNbaForwardCaptures([{ ...capture, marketKey }], { now: Date.parse(record.recordedAt) });
  if (!match || match.marketKey !== marketKey) return null;
  const quote = payload.quotes[marketKey], total = marketKey.endsWith('Total');
  if (!(total ? ['over', 'under'] : ['away', 'home']).includes(side)
    || quote.line !== record.line || quote[side + 'Water'] !== record.water
    || (total ? null : quote.lineSide) !== record.lineSide) return null;

  const original = payload.marketAnalyses[marketKey].sides[side];
  if (original.robustExpectedNet != null && !Number.isFinite(original.robustExpectedNet)) return null;
  const frozen = frozenNbaForwardSide(payload, marketKey, side);
  if (!frozen.frozen || payload.forwardSelection.executable !== false || payload.forwardSelection.formalEligible !== false) return null;
  const data = {
    version: VERSION, status: 'VERIFIED', revision: match.revision,
    observedAt: payload.observedAt, generatedAt: payload.generatedAt, capturedAt: match.capturedAtExact,
    quoteHash: payload.quoteHash, contractHash: nbaManualContractHash(record),
    modelVersion: payload.modelVersion, engineVersion: payload.engineVersion, engineCommit: payload.engineCommit ?? null,
    formulaVersion: frozen.formulaVersion, policyVersion: frozen.policyVersion,
    W: frozen.W, R: frozen.R, S: frozen.S, reason: frozen.reason,
  };
  return validData(record, data) ? Object.freeze({ ...data, evidenceHash: evidenceHash(record, data) }) : null;
}
