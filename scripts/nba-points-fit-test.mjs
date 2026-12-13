import assert from 'node:assert/strict';
import { fitPointsParameters } from '../lib/nba/points-fit.js';
import { pointsCalibrationData } from '../lib/nba/points-calibration-data.js';
import { pointsDistributions } from '../lib/nba/points-distribution.js';

let maxError = 0;
function near(actual, expected, path) {
  if (typeof expected === 'number') {
    const error = Math.abs(actual - expected);
    assert.ok(Number.isFinite(actual) && error < 1e-9, `${path} expected ${expected}, got ${actual}`);
    maxError = Math.max(maxError, error);
  } else {
    if (Array.isArray(expected)) assert.equal(actual.length, expected.length);
    for (const [k, value] of Object.entries(expected)) near(actual[k], value, path + '.' + k);
  }
}

// Independent NumPy reference. Includes uneven water, a push, and an outlying score.
const sample = {
  current: [
    [.2, 104, 6, 0, 1], [-.9, 102.25, 23.75, 0, 1],
    [1.2, 99.3, .7, 0, 1], [-4.2, 110, 5, 0, 1],
    [0, 104, 1, 0, 1], [.3, 110, -9, 0, -1],
    [4.9, 112.1, -4.1, 0, -1], [5, 113.78, -3.78, 0, -1],
  ],
  prior: [
    [.7, 113.1, -3.1, .003, -1], [-.9, 120, -15, 0, -1],
    [0, 114, -9, -.031, -1], [.8, 119, 0, 0, 0],
  ],
  points: {n: 3, numerator: 1, denominator: 3},
  logs: {pooled: [-4, -4, -4, -4, -4], local: [-4, -4, -4, -4, 0]},
  dynamicCount: 3
};
const shapes = {
  early: [{error: -1, weight: .5}, {error: 3, weight: .5}],
  mature: [{error: -1, weight: .75}, {error: 30, weight: .25}]
};
const copy = structuredClone(sample);
const fit = fitPointsParameters(sample, shapes);
assert.deepEqual(sample, copy);
near(fit, {
  old: -1.188251484861654, pointsWeight: 1 / 3, priorCount: 4, localCount: 8,
  pooled: {
    coef: [70.92129845997583, -.5425029381946986, -.64502329387358],
    hit: [20.350834288419932, -.3102380057934694, -.1846464885125433],
    robust: [59.09542937553718, -.42392046966411434, -.5430666218187766],
    delta: 10.660022999488875, dynamic: [.2,.2,.2,.2,.2],
    bias: {early: 1, mature: -1 + 10.660022999488875 / 3}
  },
  local: {
    coef: [47.65045807790985, -.5970616702979202, -.4301823326259059],
    hit: [23.15325329071442, -.29503253275135577, -.21121677763025823],
    robust: [31.239721744939462, -.47857526356951563, -.28450424967106724],
    delta: 8.14328157580302, dynamic: [.25,.25,.25,.25,0],
    bias: {early: 1, mature: -1 + 8.14328157580302 / 3}
  }
}, 'synthetic');
const noPairs = {n: 0, numerator: 0, denominator: 0};
const half = fitPointsParameters({...sample, prior: [], points: noPairs}, shapes);
assert.deepEqual(half.pooled, half.local);
assert.equal(half.pointsWeight, 1);
for (const [points, expected] of [
  [noPairs, 0], [{...sample.points, numerator: -2}, 0], [{...sample.points, numerator: 4}, 1]
]) assert.equal(fitPointsParameters({...sample, points}, shapes).pointsWeight, expected);

for (const mutate of [
  t => t.current.splice(3),
  t => t.current[0].pop(),
  t => { t.current[0][1] = Infinity; },
  t => { t.prior[0][3] = NaN; },
  t => { t.current[0][4] = .5; },
  t => { t.current.forEach(row => {row[1] = 2 * row[0];}); },
  t => { t.current.forEach(row => {row[0] = 1;}); },
  t => { t.points.denominator = -1; },
  t => { t.logs.local[0] = .01; },
  t => { t.dynamicCount = 99; },
  (_, d) => {d.early = [];},
  (_, d) => {d.mature[0].weight = .35;},
  (_, d) => {d.mature[1].weight = 0;},
  (_, d) => {d.early[0].error = NaN;},
]) {
  const t = structuredClone(sample), d = structuredClone(shapes);
  mutate(t, d);
  assert.throws(() => fitPointsParameters(t, d), /NBA_POINTS_/);
}

for (const k of ['FR','FT','HR','HT']) {
  const t = pointsCalibrationData.training[k], d = pointsDistributions(k);
  const expected = pointsCalibrationData.snapshots['2026-12-13'].markets[k];
  const market = fitPointsParameters(t, d);
  near(market, expected, k);
  const extended = {...t, current: [...t.current, [1.25, k.endsWith('T') ? 115 : 3, 6, 0, 1]]};
  const updated = fitPointsParameters(extended, d);
  assert.notDeepEqual(updated.local.coef, market.local.coef);
  assert.equal(updated.localCount, market.localCount + 1);
  assert.equal(updated.priorCount, market.priorCount);
  assert.deepEqual(fitPointsParameters(t, d), market);
}
console.log('NBA points refit verified for four markets, maximum error', maxError);
