import assert from 'node:assert/strict';
import { summarizeTiming } from '../lib/review/timing.js';

const start = '2027-01-02T14:00:00.000Z';
const quote = (net, water = 0.9, extra = {}) => ({ market: '全場大小', side: 'over',
  status: 'REVIEWED', line: '2.5', water, net, ...extra });
const snap = (game_id, mins, bucket, directions, league = 'EPL') => ({ league, game_id,
  observed: new Date(Date.parse(start) - mins * 60000).toISOString(), start_time: start, bucket, directions });
const rows = [
  snap('a', 1500, 1440, [quote(-0.99, 0.95)]),
  snap('b', 720, 720, [quote(0.96, 0.95)]),
  snap('c', 360, 360, null),
  snap('d', 180, 180, [quote(null), quote(0.9, 0.9, { side: 'under' })]),
  snap('e', 60, 60, [quote(0.91), quote(-0.99, 0.9, { line: '3.5', status: 'UNVERIFIED' })]),
  snap('a', 31, 30, [quote(0.91, 0.90, { line: '2' })]),
  snap('b', 30, 30, [quote(0.91)]),
  snap('c', 30, 30, [quote(-0.99, 0.85)]),
  snap('d', 30, 30, [quote(0, 0.80)]),
  snap('e', 30, 30, [quote(-0.99, 1)]),
  snap('a', 30, 30, [quote(-0.99)]), // later in the same window, never selected
  snap('a', 30, 30, [quote(-0.99)], 'UCL'), // same provider id in a separate league
  snap('c', 15, 15, [quote(0.91)]), // cannot replace a missing baseline
];
const before = structuredClone(rows);
const output = summarizeTiming(rows);
assert.deepEqual(rows, before);
assert.deepEqual(output, summarizeTiming(rows.toReversed()));
const find = (bucket, league = 'EPL') => output.groups.find(g => g.league === league && g.bucket === bucket && g.side === 'over');
const window = find(30);
assert.equal(window.games, 5);
assert.equal(window.meanNet, -0.032);
assert.equal(window.meanWater, 0.89);
assert.equal(window.paired, 2);
assert.equal(window.meanDelta, 0.925); // (1.90 - .05)/2
assert.equal(window.deltaSE, 0.975);
assert.equal(find(15).meanDelta, null);
assert.equal(find(30, 'UCL').meanDelta, null);
assert.equal(find(1440).paired, 0);
assert.equal(find(60), undefined);
const bands = output.waterGroups.filter(g => g.league === 'EPL' && g.bucket === 30);
assert.deepEqual(bands.map(g => [g.waterBand, g.games, g.paired]), [
  ['<0.85', 1, 0], ['0.85–<0.90', 1, 0], ['0.90–<0.95', 2, 2], ['≥1.00', 1, 0],
]);
assert.ok(output.waterGroups.some(g => g.waterBand === '0.95–<1.00'));
const empty = { groups: [], waterGroups: [] };
assert.deepEqual(summarizeTiming([]), empty);
assert.deepEqual(summarizeTiming([
  snap('x', 10, 5, [quote(0, 1, { status: 'UNVERIFIED' }), quote(1, 1, { market: '全場勝平負', side: 'home' })]),
  snap('y', 3, 0, [quote(0), quote(1)]), snap('z', 0, 0, [quote(1)]), snap('w', -1, 0, [quote(1)]),
  snap('n', 20, 15, [quote(NaN)]), snap('p', 20, 15, [quote(0, null)]),
  snap('a', 4, 5, [quote(1)]), snap('b', 30, 30, [quote(0, 1, { side: 'away' })]),
  snap('q', 30, 30, [quote(-1)]), snap('q', 30, 30, [quote(1)]),
  { ...snap('t', 5, 5, [quote(1)]), observed: 'bad' },
  snap('bad', 30, 30, [quote(1)], 'NOT_A_LEAGUE'),
  snap('m', 5, 5, [quote(1)]), { ...snap('m', 4, 0, [quote(1)]), start_time: '2027-01-02T13:59:00.000Z' },
]), empty);
const alt = quote(0.95, 0.94, { market: '上半讓分', side: 'away', line: 0 });
const paired = summarizeTiming([snap('1', 15, 15, [alt]), snap('1', 5, 5, [alt])]);
assert.equal(paired.groups[1].meanDelta, 0);
assert.equal(paired.groups[1].deltaSE, null);
assert.ok(!JSON.stringify(paired).includes('game_id'));
console.log('PASS timing cohorts: pregame only, first observation including gaps, paired game differences, water bands, alternatives and league isolation');
