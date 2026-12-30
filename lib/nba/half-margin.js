// Shared by the opening points engine and its browser-safe evidence reader.
// Both quantities are in home-minus-away coordinates, including the odds
// adjustment already made by projectPoints. Never round to the displayed line.
export const HALF_MARGIN_VERSION = 'nba-opening-half-margin-k100-v1';
const K = 100;
// Release identity of both 2027 points seed snapshots. The actual fit supplies
// n on the server. These pins let the browser check n without shipping training data.
const SEED_SHA = '71a3d831775d0e2d5942918a9213476f5f6118872cc835af1cd598cc742f3797';
const SEED_COUNT = 348;

function localWeight(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw Error('NBA_POINTS_HALF_COUNT');
  return n / (n + K);
}

export function shrinkHalfMargin(points, axis, localCount) {
  if (![points, axis].every(Number.isFinite)) throw Error('NBA_POINTS_HALF_CENTER');
  const center = axis + (points - axis) * localWeight(localCount);
  if (!Number.isFinite(center)) throw Error('NBA_POINTS_HALF_CENTER');
  return center;
}

export function adjustHalfMargin(projection, localCount) {
  const unshrunk = projection.quantity;
  return {
    ...projection,
    quantity: shrinkHalfMargin(unshrunk, projection.line, localCount),
    halfMargin: { version: HALF_MARGIN_VERSION, k: K, localCount, weight: localWeight(localCount), unshrunk },
  };
}

export function staleHalfMargin(key, market) {
  return key === 'firstHalfRunline' && market?.pointsAdjustment?.version === 'nba-points-v1'
    && !market.pointsAdjustment.halfMargin;
}

// Legacy immutable captures still satisfy their original equation. For new
// captures all three markers (release, market, both score proofs) must agree.
export function validPointsCenter(key, market, calibration) {
  const p = market.pointsAdjustment;
  const before = p.pooledCenter + p.pointsWeight * (p.localCenter - p.pooledCenter);
  if (!Number.isFinite(before)) return false;
  const version = calibration.halfMarginVersion;
  if (version !== undefined && version !== HALF_MARGIN_VERSION) return false;
  const active = key === 'firstHalfRunline' && version === HALF_MARGIN_VERSION;
  const sides = key.endsWith('Total') ? ['over', 'under'] : ['home', 'away'];
  if (!sides.every(side => market.sides?.[side]?.scoreEvidence?.halfMarginVersion === (active ? version : undefined))) return false;
  if (!active) return p.halfMargin === undefined && Math.abs(p.quantity - before) <= 1e-9;
  const h = p.halfMargin;
  const n = SEED_COUNT + p.priorCount;
  if (calibration.sha256 !== SEED_SHA || !Number.isSafeInteger(n) || n < SEED_COUNT
    || (calibration.history === 'seedOnly' && p.priorCount !== 0)
    || h?.version !== version || h.k !== K || h.localCount !== n || h.weight !== localWeight(n)
    || !Number.isFinite(h.unshrunk) || Math.abs(h.unshrunk - before) > 1e-9) return false;
  return Math.abs(p.quantity - (p.line + (before - p.line) * h.weight)) <= 1e-9;
}
