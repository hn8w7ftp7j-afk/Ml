import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { loadOfficialNbaEvidence } from '../lib/nba/official.js';
import { canonicalNbaForwardCaptures, evaluateNbaForwardCapture, freezeNbaForwardSelection, nbaCaptureRevision } from '../lib/nba/forward-validation.js';
import { prepareNbaForwardSchema } from '../lib/nba/forward-store.js';
import { createNbaPointsComparison, pointsWeek } from '../lib/nba/points-comparison.js';
import { readNbaPointsComparison } from '../lib/nba/points-comparison-service.js';

const raw = JSON.parse(fs.readFileSync(new URL('./fixtures/nba-official-0022500003.json', import.meta.url)));
const game = JSON.parse(fs.readFileSync(new URL('./fixtures/nba-onoff-401809234.json', import.meta.url))).game;
const now = Date.parse('2026-10-06T20:00:00Z'), start = Date.parse(game.startTime), date = game.taipeiDate;
const official = await loadOfficialNbaEvidence(game, [], { now: () => now, fetchImpl: async url => new Response(
  '<script id="__NEXT_DATA__">' + JSON.stringify({ props: { pageProps: url.includes('/games?') ? raw.schedule : { game: raw.game } } }) + '</script>') });
const result = { data: { game }, sources: [{ provider: 'ESPN', url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=' + game.sourceId,
  status: 'ready', hash: 'a'.repeat(64), fetchedAt: new Date(now).toISOString() }] };
const total = game.away.score + game.home.score;
const half = game.away.periodScores.slice(0, 2).concat(game.home.periodScores.slice(0, 2)).reduce((n, q) => n + q.score, 0);
const margin = game.away.score - game.home.score;
const halfMargin = game.away.periodScores.slice(0, 2).reduce((n, q) => n + q.score, 0)
  - game.home.periodScores.slice(0, 2).reduce((n, q) => n + q.score, 0);
const value = selected => ({ expectedNet: selected ? 10 : -10, robustExpectedNet: selected ? 5 : -20,
  winProbability: selected ? .7 : .3, lossProbability: selected ? .3 : .7, pushProbability: 0,
  scoreEvidence: { version: 'nba-opening-regular-season-stress-v1', basis: 'minimum_prior_regular_season_expected_net',
    targetDate: date, targetSeasonYear: 2026, seasons: [2024, 2025].map(year => ({ year, samples: 40, expectedNet: selected ? 5 : -20 })) } });
const sides = (k, pick) => Object.fromEntries((k.endsWith('Total') ? ['over', 'under'] : ['away', 'home']).map(s => [s, value(s === pick)]));
function makeCapture(us, changes = {}) {
  const time = new Date(start - 15000).toISOString().replace('.000Z', '.' + String(us).padStart(6, '0') + 'Z');
  const runline = (v, suffix) => ({ line: Math.abs(v) + suffix, lineSide: v >= 0 ? 'away' : 'home', homeWater: .95, awayWater: .95 });
  const quotes = { fullTotal: { line: total + '+25', overWater: .94, underWater: .93 },
    firstHalfTotal: { line: String(half - 1), overWater: .94, underWater: .93 },
    fullRunline: runline(margin, '平'), firstHalfRunline: runline(halfMargin, '-50') };
  if (changes.line) quotes.fullTotal.line = changes.line;
  const marketAnalyses = {};
  for (const [key, quote] of Object.entries(quotes)) {
    const selected = key.endsWith('Total') ? 'over' : quote.lineSide;
    const baselineSides = sides(key, key === 'fullTotal' ? 'under' : selected);
    const baselineSelection = freezeNbaForwardSelection({ marketAnalyses: { [key]: { status: 'ready', sides: baselineSides } } }).markets[key];
    marketAnalyses[key] = { status: 'ready', quote, sides: sides(key, key === 'fullTotal' && changes.pick ? changes.pick : selected),
      pointsAdjustment: { version: 'nba-points-v1', baselineSides, baselineSelection } };
  }
  const payload = { status: 'ready', league: 'NBA', gameId: game.id, date, modelVersion: 'fixture-model-v1', engineVersion: 'fixture-engine-v1',
    forwardCaptureVersion: 'nba-analysis-forward-v1', forwardCaptureHashVersion: 'canonical-json-sha256-v1', captureScope: 'SERVER_PREDICTION_AND_ORIGINAL_QUOTES',
    game: { ...game, status: 'scheduled', completed: false, timeConfirmed: true }, executable: false,
    observedAt: time, quoteHash: 'b'.repeat(64), quotes, marketAnalyses };
  payload.forwardSelection = freezeNbaForwardSelection(payload);
  return { revision: nbaCaptureRevision(payload), game_id: game.id, board_date: date, captured_at_exact: time, payload };
}
const early = makeCapture(123100), changed = makeCapture(123500, { line: String(total + 7), pick: 'under' });
const latest = makeCapture(123900, { line: String(total + 1) });
const evaluations = canonicalNbaForwardCaptures([latest], { now }).map(c => {
  const e = evaluateNbaForwardCapture(c, result, official, now);
  assert.equal(e.status, 'EVALUATED');
  return { payload: e, game_id: e.gameId, market_key: e.marketKey, board_date: e.date, revision: e.revision, contract_hash: e.contractHash,
    observation_key: e.observationKey, evaluated_at: e.evaluatedAt };
});
const replay = (rows, evals = evaluations) => {
  const r = createNbaPointsComparison(date, now);
  rows.forEach(r.add);
  return r.finish(evals);
};
const rows = [latest, early, changed, early];
const expected = replay(rows);
assert.equal(expected.verifiedMarkets, 4);
assert.deepEqual(expected.week.current, { bets: 4, settled: 4, pending: 0, wins: 2, pushes: 1, rate: .5,
  net: 2387.5 + 9450 - 4925 });
assert.equal(expected.week.previous.net, -2462.5 - 4925);
assert.equal(expected.week.previous.bets, 3);
assert.equal(expected.week.observeCurrent.net, 9550);
assert.equal(expected.week.observePrevious.net, 9550);
assert.deepEqual(expected.days.find(d => d.date === date).current, expected.week.current);
assert.equal(expected.days.filter(d => d.current.bets).length, 1);
assert.equal(pointsWeek('2027-01-03').from, '2026-12-28');
assert.equal(pointsWeek('2027-01-04').through, '2027-01-10');
assert.throws(() => pointsWeek('2027-02-29'));
assert.equal(replay(rows, []).week.current.pending, 4);
assert.equal(replay(rows, []).week.current.net, null);
assert.equal(replay(rows, []).week.current.rate, null);
assert.equal(replay(rows, evaluations.map(e => ({ ...e, contract_hash: 'x' }))).verifiedMarkets, 0);
const corrupt = structuredClone(early);
corrupt.payload.quotes.fullTotal.line = '9.5';
assert.equal(replay([corrupt, ...rows]).week.current.bets, 0);
const noOld = structuredClone(early);
for (const market of Object.values(noOld.payload.marketAnalyses)) delete market.pointsAdjustment.baselineSelection;
noOld.revision = nbaCaptureRevision(noOld.payload);
assert.equal(replay([noOld]).pairedMarkets, 0);
const invalidOld = structuredClone(early);
invalidOld.payload.marketAnalyses.fullTotal.pointsAdjustment.baselineSides.over.winProbability = 1.1;
invalidOld.revision = nbaCaptureRevision(invalidOld.payload);
assert.equal(replay([invalidOld]).pairedMarkets, 3);
const late = { ...early, captured_at_exact: game.startTime };
assert.equal(replay([late]).week.current.bets, 0);
assert.equal(replay([{ ...early, payload: { ...early.payload, league: 'MLB' } }]).week.current.bets, 0);
assert.equal(replay(rows, evaluations.map(e => ({ ...e, payload: { ...e.payload, scores: null } }))).verifiedMarkets, 0);

// Exercise the real read-only SQL and keyset pagination against PostgreSQL.
const pg = new PGlite();
try {
  const db = async (strings, ...values) => (await pg.query(strings.reduce((sql, part, i) => sql + (i ? '$' + i : '') + part, ''), values)).rows;
  await prepareNbaForwardSchema(db);
  let pages = 0;
  const read = (strings, ...values) => {
    assert.match(strings[0], /^SELECT /);
    if (strings[0].includes('c.revision')) pages++;
    return db(strings, ...values);
  };
  assert.equal((await readNbaPointsComparison(date, { db: read, now })).pairedMarkets, 0);
  for (const row of [early, changed, latest, ...Array.from({ length: 63 }, (_, i) => makeCapture(i + 123200))]) {
    await db`INSERT INTO nba_analysis_forward_v1(revision,game_id,board_date,captured_at,payload)
      VALUES (${row.revision},${row.game_id},${date},${row.captured_at_exact}::timestamptz,${JSON.stringify(row.payload)}::jsonb)`;
  }
  for (const e of evaluations) {
    await db`INSERT INTO nba_forward_evaluations_v1(observation_key,revision,game_id,board_date,market_key,contract_hash,payload,evaluated_at)
      VALUES(${e.observation_key},${e.revision},${e.game_id},${e.board_date},${e.market_key},${e.contract_hash},${JSON.stringify(e.payload)}::jsonb,${e.evaluated_at}::timestamptz)`;
  }
  assert.deepEqual(await readNbaPointsComparison(date, { db: read, now }), expected);
  assert.equal(pages, 2);
} finally { await pg.close(); }
console.log('NBA points comparison PASS: paired first picks, verified full/half scores, watch-only, microsecond ordering, deduplication, partial/push fees, pending, week, DB pagination');
