import assert from 'node:assert/strict';
import { shrinkHalfMargin } from '../lib/nba/half-margin.js';
import { openingTraining } from '../lib/nba/opening-training.js';
import { openingMarket } from '../lib/nba/opening-model.js';
import { parseCreditLine, fractionFor } from '../lib/nba/analysis-core/credit-total.js';
import { freezeNbaForwardSelection } from '../lib/nba/forward-validation.js';

// Numeric fixtures from the offline K=100 replay. All margins are home minus away.
// The reference axis already incorporates an earlier equal-water quote or the
// implied water adjustment. Settlement always uses the actual quoted line.
// Each side is [W%, R%, S, probability of a win, selected, fraction, net per 10000].
// The expected values were summed independently over the original 2461 residuals.
const cases = [
  { n: 11, points: 8.773214029143, axis: 3.125, center: 3.684732921807,
    line: '3-25', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: -2,
    home: [1.110649112926, -1.977513959078, 6.8, 0.50117157064, false, -1, -9850],
    away: [-4.038059333976, -5.591624986414, 5.5, 0.49882842936, false, 1, 9550] },
  { n: 11, points: -14.973330264569, axis: -4.5, center: -5.537897593786,
    line: '4.5', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -8,
    home: [-8.377326645992, -11.582481545073, 4.3, 0.46454986265, false, -1, -9850],
    away: [5.377326645992, 3.769496037111, 8.2, 0.53545013735, true, 1, 9550] },
  { n: 11, points: -1.767535001044, axis: -1.038853482822, center: -1.111065164808,
    line: '1+50', lineSide: 'away', homeWater: 0.96, awayWater: 0.92, result: -12,
    home: [-3.104943185102, -6.833183093052, 5.6, 0.479213603675, false, -1, -9850],
    away: [0.096375797498, -1.733095045107, 6.7, 0.520786396325, false, 1, 9350] },
  { n: 11, points: 21.620303516985, axis: 6.5, center: 7.998408456638,
    line: '6.5', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: 14,
    home: [7.371479880121, 4.60863434307, 8.5, 0.545729277733, true, 1, 9550],
    away: [-10.371479880121, -11.7574308753, 3.9, 0.454270722267, false, -1, -9850] },
  { n: 13, points: -15.672174086263, axis: -7.75, center: -8.661400558597,
    line: '8+50', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -8,
    home: [-7.471796777594, -11.076714682285, 4.6, 0.460608538951, false, -0.5, -4925],
    away: [4.52266418874, 2.716133736599, 8, 0.539391461049, true, 0.5, 4775] },
  { n: 13, points: -7.071709180193, axis: -3.25, center: -3.689665657898,
    line: '3-50', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -3,
    home: [-4.479988959484, -8.442457142274, 5.3, 0.493224725135, false, 0.5, 4775],
    away: [1.532311021338, -0.452287407165, 6.9, 0.506775274865, false, -0.5, -4925] },
  { n: 13, points: 7.437970043056, axis: 4, center: 4.39551867752,
    line: '4平', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: 4,
    home: [0.182936767711, -3.076330018556, 6.7, 0.495584221521, false, 0, 0],
    away: [-3.105588611591, -4.744956292928, 5.7, 0.478633059772, false, 0, 0] },
  { n: 32, points: 3.620579582894, axis: -2.375, center: -0.921526161723,
    line: '2-75', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -11,
    home: [7.096843830068, 4.653518590096, 8.5, 0.548408344557, true, -1, -9850],
    away: [-10.071889641147, -11.299574747791, 4, 0.451591655443, false, 1, 9550] },
  { n: 32, points: -2.038687520487, axis: 0.5, center: -0.115439398906,
    line: '0.5', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: -6,
    home: [-5.532560887087, -9.054288091705, 5, 0.479213603675, false, -1, -9850],
    away: [2.532560887087, 0.765925272273, 7.4, 0.520786396325, true, 1, 9550] },
  { n: 101, points: -3.668100127713, axis: -2.5, center: -3.086955785567,
    line: '0.5', lineSide: 'home', homeWater: 1.37, awayWater: 0.51, result: -22,
    home: [-11.170373397424, -15.419662880729, 3.6, 0.368479437142, false, -1, -9850],
    away: [-3.140395008392, -4.49850889223, 5.7, 0.631520562858, false, 1, 5250] },
  { n: 198, points: 8.816501914498, axis: 9.599676791756, center: 9.079312275994,
    line: '8.5', lineSide: 'home', homeWater: 0.805, awayWater: 1.075, result: 3,
    home: [-5.517935274417, -8.640221001967, 5.1, 0.515136092663, false, -1, -9850],
    away: [2.109260772529, 0.308712339879, 7.3, 0.484863907337, true, 1, 10900] },
  { n: 251, points: 0.058928534507, axis: 0.375, center: 0.148977385075,
    line: '1+50', lineSide: 'away', homeWater: 0.95, awayWater: 0.93, result: 9,
    home: [3.913919248599, 0.907376486933, 7.5, 0.516296491369, true, 1, 9650],
    away: [-6.810824603661, -8.306989985983, 4.8, 0.483703508631, false, -1, -9850] },
  { n: 335, points: -1.265006222924, axis: 0.125, center: -0.945464562482,
    line: '0-25', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: 15,
    home: [-8.458883165601, -12.293501341783, 4.3, 0.450017699578, false, 1, 9550],
    away: [5.542264377266, 3.623775481105, 8.2, 0.549982300422, true, -1, -9850] },
  { n: 348, points: -3.32041130899, axis: -3, center: -3.248890927519,
    line: '3平', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -5,
    home: [-3.393528959182, -6.921558006057, 5.6, 0.476060059493, false, -1, -9850],
    away: [0.477310263728, -1.293090157044, 6.8, 0.496012838992, false, 1, 9550] },
  { n: 348, points: 0.433540892183, axis: 0.5, center: 0.448375514464,
    line: '0.5', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: -1,
    home: [-2.356661024881, -5.903422378409, 5.8, 0.495584221521, false, -1, -9850],
    away: [-0.643338975119, -2.42253269466, 6.4, 0.504415778479, false, 1, 9550] },
  { n: 348, points: -1.294480594795, axis: 0, center: -1.005534033457,
    line: '0', lineSide: 'home', homeWater: 0.94, awayWater: 0.94, result: 15,
    home: [-8.022493355096, -11.665498670973, 4.4, 0.448370602509, false, 1, 9550],
    away: [5.128897713213, 3.303108832217, 8.1, 0.516161278119, true, -1, -9850] },
  { n: 348, points: -1.391397545726, axis: -0.125, center: -1.108719522127,
    line: '0-25', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: 15,
    home: [-8.04509725196, -11.56385131012, 4.4, 0.479213603675, false, 1, 9550],
    away: [5.124025095883, 3.358927778912, 8.1, 0.520786396325, true, -1, -9850] },
  { n: 348, points: -3.126577407128, axis: -2.75, center: -3.042519950179,
    line: '3+50', lineSide: 'away', homeWater: 0.94, awayWater: 0.94, result: -5,
    home: [-3.348297640143, -7.176223964557, 5.6, 0.482955641614, false, -1, -9850],
    away: [0.392713108776, -1.526267009483, 6.8, 0.517044358386, false, 1, 9550] },
];

function near(actual, expected, label) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-8,
    label + ' expected ' + expected + ', got ' + actual);
}

near(shrinkHalfMargin(9, -2, 0), -2, 'no local observations');
near(shrinkHalfMargin(9, -2, 1), -191 / 101, 'one local observation');
near(shrinkHalfMargin(-5, 1, 100), -2, 'equal weights at n=100');
near(shrinkHalfMargin(0, 0, 348), 0, 'zero margin and axis');
for (const invalid of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1, '11', null]) {
  assert.throws(() => shrinkHalfMargin(1, -1, invalid), /NBA_POINTS_HALF_COUNT/);
}
for (const invalid of [NaN, Infinity, -Infinity, '0', null]) {
  assert.throws(() => shrinkHalfMargin(invalid, -1, 11), /NBA_POINTS_HALF_CENTER/);
  assert.throws(() => shrinkHalfMargin(1, invalid, 11), /NBA_POINTS_HALF_CENTER/);
}

// A common date after the training seasons gives the same normalized decay
// weights as every original observation date. No target outcomes enter pricing.
const residuals = openingTraining.observations.filter(r => r.year >= 2024 && r.year < 2027);
assert.equal(residuals.length, 2461);
const picks = new Set();
const payouts = new Set();
for (const [index, row] of cases.entries()) {
  const { n, points, axis, center, line, lineSide, homeWater, awayWater } = row;
  const label = 'case ' + (index + 1);
  const predicted = shrinkHalfMargin(points, axis, n);
  near(predicted, center, label + ' center');
  near(shrinkHalfMargin(-points, -axis, n), -center, label + ' mirror');
  const contract = parseCreditLine(line, 'spread');
  const sign = lineSide === 'home' ? 1 : -1;
  if (homeWater === awayWater) near(sign * contract.coordinate, axis, label + ' equal water');
  else assert.notEqual(sign * contract.coordinate, axis, label + ' adjusted axis');

  const quote = { line, lineSide, homeWater, awayWater };
  const market = openingMarket('firstHalfRunline', quote, { halfMargin: predicted },
    residuals, '2027-01-01', true, 2027);
  assert.equal(market.status, 'ready', label);
  const frozen = freezeNbaForwardSelection({ marketAnalyses: { firstHalfRunline: market } });
  for (const side of ['home', 'away']) {
    const key = label + ' ' + side;
    const [W, R, S, probability, selected, fraction, net] = row[side];
    const decision = frozen.markets.firstHalfRunline[side];
    near(decision.W, W, key + ' W');
    near(decision.R, R, key + ' R');
    assert.equal(decision.S, S, key + ' S');
    near(market.sides[side].winProbability, probability, key + ' probability');
    assert.equal(decision.selected, selected, key + ' selection');
    if (selected) picks.add(side + (side === lineSide ? 'Fav' : 'Dog'));

    const f = fractionFor(sign * row.result, contract, side === lineSide);
    near(f, fraction, key + ' settlement');
    const profit = f * (f > 0 ? quote[side + 'Water'] : 1) + frozen.rule.rebateRate * Math.abs(f);
    near(10000 * profit, net, key + ' net');
    payouts.add(f);
  }
}
assert.deepEqual([...picks].sort(), ['awayDog', 'awayFav', 'homeDog', 'homeFav']);
assert.deepEqual([...payouts].sort((a, b) => a - b), [-1, -0.5, 0, 0.5, 1]);
console.log('PASS NBA K100 replay: both half-margin sides, pricing, selection and settlement');
