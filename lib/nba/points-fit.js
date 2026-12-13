// Each training row is a single pre-game observation. The caller owns the
// league, market, identity, result availability, and Taipei-day cutoffs.
// [team estimate - reference, reference, actual - reference, odds offset,
//  settlement sign from the home (or over) perspective]
const finite = Number.isFinite;
const sum = xs => xs.reduce((a, b) => a + b, 0);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const median = xs => {
  const a = [...xs].sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1] + a[a.length >> 1]) / 2;
};
function check(ok, cause) {
  if (!ok) throw new Error('NBA_POINTS_' + cause);
}
function checkTraining(t, distributions) {
  check(Array.isArray(t?.current) && t.current.length > 3 && Array.isArray(t.prior), 'TRAINING_MISSING');
  for (const group of [t.current, t.prior]) {
    for (const row of group) {
      check(Array.isArray(row) && row.length === 5 && [...row].every(finite)
        && [-1, 0, 1].includes(row[4]), 'TRAINING_ROW_INVALID');
    }
  }
  for (const scores of [t.logs?.pooled, t.logs?.local]) {
    check(Array.isArray(scores) && scores.length === 5
      && [...scores].every(x => finite(x) && x <= 0), 'LOG_SCORES_INVALID');
  }
  const p = t.points;
  const validCount = n => Number.isInteger(n) && n >= 0 && n <= t.current.length;
  check(validCount(t.dynamicCount) && validCount(p?.n)
    && finite(p.numerator) && finite(p.denominator) && p.denominator >= 0
    && (p.denominator > 0 ? p.n > 0 : p.numerator === 0), 'PAIRED_SCORES_INVALID');
  for (const phase of ['early', 'mature']) {
    const samples = distributions?.[phase];
    check(Array.isArray(samples) && samples.length, 'DISTRIBUTION_MISSING');
    let total = 0;
    for (const row of samples) {
      check(finite(row?.error) && finite(row.weight) && row.weight > 0, 'DISTRIBUTION_INVALID');
      total += row.weight;
    }
    check(Math.abs(total - 1) < 1e-9, 'WEIGHTS_NOT_NORMALIZED');
  }
}

// Cholesky solve of the three-dimensional standardized normal equations.
// Reject a singular system rather than injecting a numerical ridge penalty.
function solve(matrix, rhs) {
  const L = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const result = [...rhs];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j <= i; j++) {
      let v = matrix[i][j];
      for (let k = 0; k < j; k++) v -= L[i][k] * L[j][k];
      if (i === j) {
        check(finite(v) && v > 3 * Number.EPSILON * matrix[i][i], 'SINGULAR_MATRIX');
        L[i][i] = Math.sqrt(v);
      } else L[i][j] = v / L[j][j];
    }
    for (let j = 0; j < i; j++) result[i] -= L[i][j] * result[j];
    result[i] /= L[i][i];
  }
  for (let i = 2; i >= 0; i--) {
    for (let j = i + 1; j < 3; j++) result[i] -= L[j][i] * result[j];
    result[i] /= L[i][i];
  }
  check(result.every(finite), 'NONFINITE_SOLUTION');
  return result;
}

function step(X, penalty, rhs, contribution) {
  const matrix = [[penalty, 0, 0], [0, penalty, 0], [0, 0, penalty]];
  for (let r = 0; r < X.length; r++) {
    const x = X[r], [weight, response] = contribution(x, r);
    for (let i = 0; i < 3; i++) {
      rhs[i] += x[i] * response;
      for (let j = 0; j <= i; j++) matrix[i][j] += weight * x[i] * x[j];
    }
  }
  return solve(matrix, rhs);
}

const huberWeight = (error, delta) => delta / Math.max(delta, Math.abs(error));
function residualBias(samples, delta) {
  let center = sum(samples.map(s => s.weight * s.error));
  for (let i = 0; i < 200; i++) {
    let mass = 0, total = 0;
    for (const { error, weight } of samples) {
      const w = weight * huberWeight(error - center, delta);
      mass += w;
      total += w * error;
    }
    const next = total / mass;
    if (Math.abs(next - center) < 1e-9) return next;
    center = next;
  }
  throw new Error('NBA_POINTS_BIAS_NOT_CONVERGED');
}
function fitHuber(X, Y, ols, penalty, delta) {
  let b = ols;
  for (let i = 0; i < 300; i++) {
    const next = step(X, penalty, [0, 0, 0], (x, r) => {
      const w = huberWeight(Y[r] - dot(x, b), delta);
      return [w, w * Y[r]];
    });
    if (next.every((v, j) => Math.abs(v - b[j]) < 1e-8)) return next;
    b = next;
  }
  throw new Error('NBA_POINTS_HUBER_NOT_CONVERGED');
}

function fitHit(X, rows) {
  const labels = rows.map(r => (1 + r[4]) / 2);
  const logit = (b, i) => dot(X[i], b) + rows[i][3];
  function loss(b) {
    let value = dot(b, b) / 2;
    for (let r = 0; r < rows.length; r++) {
      const z = logit(b, r);
      value += Math.max(z, 0) - labels[r] * z + Math.log1p(Math.exp(-Math.abs(z)));
    }
    return value;
  }
  let b = [0, 0, 0];
  for (let i = 0; i < 80; i++) {
    const direction = step(X, 1, [...b], (_, r) => {
      const p = 1 / (1 + Math.exp(-logit(b, r)));
      return [p * (1 - p), p - labels[r]];
    });
    if (direction.every(v => Math.abs(v) < 1e-8)) return b;
    const current = loss(b);
    check(finite(current), 'LOGISTIC_LOSS_INVALID');
    let alpha = 1;
    for (;;) {
      const next = b.map((v, j) => v - alpha * direction[j]);
      if (loss(next) <= current + 1e-11) { b = next; break; }
      alpha /= 2;
      check(alpha > 1e-12, 'LOGISTIC_SEARCH_FAILED');
    }
  }
  throw new Error('NBA_POINTS_LOGISTIC_NOT_CONVERGED');
}

function dynamicWeights(scores, pooled) {
  // Local training has only four distinct experts. Treat the final slot
  // as absent, not as a perfect forecaster with zero cumulative log loss.
  const active = pooled ? scores : scores.slice(0, 4);
  const max = Math.max(...active);
  const weights = active.map(score => Math.exp(score - max));
  const total = sum(weights);
  const normalized = weights.map(w => w / total);
  return pooled ? normalized : [...normalized, 0];
}

function estimate(rows, distributions, dynamic) {
  const n = rows.length;
  const mu = [0, 1].map(i => sum(rows.map(r => r[i])) / n);
  const sd = mu.map((m, i) => Math.sqrt(sum(rows.map(r => (r[i] - m) ** 2)) / n));
  check(sd.every(x => finite(x) && x > 0), 'INVALID_FEATURE_VARIANCE');
  const X = rows.map(r => [1, (r[0] - mu[0]) / sd[0], (r[1] - mu[1]) / sd[1]]);
  const Y = rows.map(r => r[2]);
  const ols = step(X, 0, [0, 0, 0], (_, r) => [1, Y[r]]);
  const errors = X.map((x, r) => Y[r] - dot(x, ols));
  const squares = sum(errors.map(e => e * e));
  const med = median(errors);
  let scale = median(errors.map(e => Math.abs(e - med))) / .6744897501960817;
  if (scale < 1e-9) scale = Math.sqrt(squares / n);
  check(finite(scale) && scale >= 1e-9, 'INVALID_RESIDUAL_SCALE');
  const delta = 1.345 * scale;
  const penalty = (3 * squares / (n - 3)) / dot(ols, ols);
  check(finite(penalty) && penalty >= 0, 'RIDGE_UNIDENTIFIED');
  function unscale(b) {
    const x = b[1] / sd[0], y = b[2] / sd[1];
    const coeff = [b[0] - (x * mu[0] + y * mu[1]), x, y];
    check(coeff.every(finite), 'NONFINITE_COEFFICIENT');
    return coeff;
  }
  return {
    coef: unscale(step(X, penalty, [0, 0, 0], (_, r) => [1, Y[r]])),
    robust: unscale(fitHuber(X, Y, ols, penalty, delta)),
    hit: unscale(fitHit(X, rows)),
    delta,
    bias: {
      early: residualBias(distributions.early, delta),
      mature: residualBias(distributions.mature, delta)
    },
    dynamic
  };
}

export function fitPointsParameters(training, distributions) {
  checkTraining(training, distributions);
  const { current, prior, points, logs } = training;
  const old = sum(current.map(r => r[0] * r[2])) / sum(current.map(r => r[0] ** 2));
  check(finite(old), 'PROPORTIONAL_FIT_INVALID');
  const local = estimate(current, distributions, dynamicWeights(logs.local, false));
  const pooled = prior.length
    ? estimate(current.concat(prior), distributions, dynamicWeights(logs.pooled, true))
    : local;
  // Minimize the sum of squared forecast errors over convex combinations.
  // The two boundary solutions are exactly the pooled and local forecasts.
  let pointsWeight = 1;
  if (prior.length) {
    if (points.numerator <= 0 || !points.denominator) pointsWeight = 0;
    else if (points.numerator < points.denominator) pointsWeight = points.numerator / points.denominator;
  }
  return { localCount: current.length, priorCount: prior.length, old, pointsWeight, pooled, local };
}
