import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { eplHandicapConfirmation, scoreSoccerReviewScenarios } from '../lib/soccer/epl-handicap-confirmation.js';
import { eplHandicapFits } from '../lib/soccer/epl-handicap-frozen.js';
import { fitScoreModel, predictScoreModel, validateTrainingRows } from '../lib/soccer/score-model.js';
import { soccerScoringHash } from '../lib/soccer/scoring-hash.js';

const game = { id: 'soccer:epl:1000001', sourceId: '1000001', league: 'epl',
  home: { sourceId: '359' }, away: { sourceId: '360' }, neutralSite: false,
  startTime: '2026-11-18T00:00:00.000Z', status: 'scheduled' };
const now = Date.parse(game.startTime) - 60_000;
const quote = { period: 'FT', kind: 'HANDICAP', side: 'home', lineSide: 'home', line: '0-50',
  water: .49, provenance: { observedAt: new Date(now).toISOString(), gameId: game.id } };
const original = structuredClone({ game, quote });
const review = params => eplHandicapConfirmation({ game, quote, now, ...params });
const active = review(), stressed = review({ water: .43 });
assert.equal(active.scenarioCount, 16);
assert.equal(active.eligiblePrediction, true);
assert.equal(active.executable, false);
assert.equal(active.formalEligible, false);
assert.equal(active.sourcePublicationVerified, false);
assert.equal(active.cutoff, '2026-11-11T00:00:00.000Z');
assert.equal(active.S, 7.8);
assert.ok(Math.abs(active.W - .07679650423975727) < 1e-12);
assert.ok(Math.abs(active.R_model - .016872207867124314) < 1e-12);
assert.equal(stressed.eligiblePrediction, false);
assert.equal(stressed.S, 6.9);
assert.ok(stressed.W < active.W && stressed.R_model < 0);
assert.equal(review({ quote: { ...quote, side: 'away', line: '1平', water: 1.45 } }).S, 7.5);
assert.equal(review({ quote: { ...quote, line: '0' } }).ok, true);
assert.deepEqual(review({ game: { ...game, score: [100, 0] } }), active);
assert.deepEqual({ game, quote }, original);
const earlier = review({ game: { ...game, startTime: '2026-11-17T23:59:59Z' }, water: .49 });
assert.equal(earlier.cutoff, '2026-10-18T00:00:00.000Z');
assert.notEqual(earlier.artifactHash, active.artifactHash);
assert.equal(earlier.eligiblePrediction, false);
for (const change of [
  { game: { ...game, league: 'ucl' } }, { game: { ...game, away: game.home } },
  { game: { ...game, home: { sourceId: '999999' } } }, { game: { ...game, status: 'final' } },
  { now: Date.parse(game.startTime) }, { now: now - 1 },
  { quote: { ...quote, provenance: { observedAt: active.cutoff } } },
  { quote: { ...quote, provenance: { gameId: 'soccer:ucl:1000001' } } },
  { quote: { ...quote, kind: 'TOTAL' } }, { quote: { ...quote, period: 'HT' } },
  { quote: { ...quote, line: '0.25' } }, { water: 0 }, { water: NaN },
]) {
  const result = review(change);
  assert.ok(!result.ok && !result.eligiblePrediction && !result.executable);
}
const fits = eplHandicapFits();
const scenarios = fits[1].models.map((model, i) => ({ id: 'test-' + i, weight: 1 / 16,
  distribution: predictScoreModel(model, { ...game, homeId: game.home.sourceId, awayId: game.away.sourceId }) }));
assert.equal(scoreSoccerReviewScenarios({ quote, scenarios }).W, active.W);
for (const invalid of [scenarios.slice(1), [scenarios[1], ...scenarios.slice(1)],
  [{ ...scenarios[0], weight: .1 }, ...scenarios.slice(1)],
  [{ ...scenarios[0], period: 'HT' }, ...scenarios.slice(1)]]) {
  assert.equal(scoreSoccerReviewScenarios({ quote, scenarios: invalid }).ok, false);
}
fits[1].models[0].coefficients['359'].attack = 10;
assert.deepEqual(review(), active);
console.log('EPL FT secondary score, trial price, source scope and scenario integrity checked');

// Public results supplement to the versioned EPL history, used only for the
// offline confirmation fit. Fields include the original normalized receipt
// hash, not a claim of contemporaneous publication or raw download evidence.
// Event, kickoff, home ID, away ID, FT goals, HT score, source and receipt.
const results = [
  ["401879260", "2026-10-18T13:00:00.000Z", "357", "360", 1, 1, [0, 1], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/leeds-united/manchester-united/591000", "abc9fd39935518daba6b51520427d59223942c85a43d48bf8bb6d712fc77825f"],
  ["401879261", "2026-10-18T13:00:00.000Z", "331", "384", 5, 0, [3, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/brighton-and-hove-albion/crystal-palace/590999", "3a4ff6f0f54209031b24d0377f5a73d47f883a8736a430725a0ea924207c8f62"],
  ["401879263", "2026-10-18T13:00:00.000Z", "349", "366", 2, 0, [1, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/afc-bournemouth/sunderland/590998", "1dad1043ee874efd665328b1ed84782b37524c6a084e6562491a56efe37e0016"],
  ["401878769", "2026-10-18T15:30:00.000Z", "393", "359", 0, 1, [0, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/nottingham-forest/arsenal/591001", "556cc5f9b5cfa50eae682be5d82e302c81be3436191c7a47cf0ae8a9f2c9253a"],
  ["401879257", "2026-10-19T19:00:00.000Z", "367", "388", 3, 1, [1, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/tottenham-hotspur/coventry-city/591002", "2e1d6aae68a64fcf705c329af72be5f5bf543f6d1f969e69d1f9c6691bbff1b0"],
  ["401879253", "2026-10-23T19:00:00.000Z", "373", "393", 1, 1, [1, 1], "https://www.premierleague.com/en/news/4744919/forest-earn-point-against-ipswich", "f1d9e27611f657752f157a59803505f8d26548ea7eee9deddfa95d6b781b977a"],
  ["401879256", "2026-10-24T11:30:00.000Z", "362", "382", 2, 1, [1, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/aston-villa/manchester-city/566612", "dd504e927cbdce102ecbadd79ecc058e1ea846abfd858c18377d02519ebca84f"],
  ["401878768", "2026-10-24T14:00:00.000Z", "359", "368", 2, 0, [1, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/arsenal/everton/566611", "37383b225bd5ff906be7a955c0beabfa1bd9524d8e3a5e38dea4d447ce2c7469"],
  ["401879255", "2026-10-24T14:00:00.000Z", "388", "370", 0, 1, [0, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/coventry-city/fulham/566614", "d6f1d47280ab7f238ff3285cdcf4f90b37947b1c141e51283a85e5c0c930a13a"],
  ["401878767", "2026-10-24T16:30:00.000Z", "363", "367", 0, 2, [0, 0], "https://www.footballwebpages.co.uk/match/2026-2027/premier-league/chelsea/tottenham-hotspur/566613", "b97671aba5d79d006dc282b2ecc601ed72ba899cfc8621d628bbb2aeb4866a5a"],
  ["401878765", "2026-10-25T14:00:00.000Z", "364", "331", 2, 0, [2, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261025", "e5abf89b5f72e1472a2a307b19298801859505bb7dd3240e6aef9662d44cb223"],
  ["401878766", "2026-10-25T14:00:00.000Z", "306", "337", 1, 1, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261025", "c605ab9265a621cb967727a35fbddee187b2d9c1e67b088e0ca890689e7f6db3"],
  ["401879252", "2026-10-25T14:00:00.000Z", "360", "349", 0, 3, [0, 2], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261025", "afff3a235486c9933fc6c4e9167f3d8d26148b69d09a165476130fcfd93f20f6"],
  ["401879254", "2026-10-25T14:00:00.000Z", "384", "361", 0, 2, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261025", "734edbf98156dbcb53c0bc16d0ba30b0cb276e4c3a5e6a31e7595cba39bac058"],
  ["401878764", "2026-10-25T16:30:00.000Z", "366", "357", 0, 0, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261025", "e8b4b10aad5e4b874c55f2e0988723ad3b96ec66a7fe7465faddb674e92eab28"],
  ["401879248", "2026-10-31T12:30:00.000Z", "363", "360", 2, 0, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "84c766ead14707ac249154e03ea43339c7ba0469d3de1478206e76093eb4be35"],
  ["401878763", "2026-10-31T15:00:00.000Z", "306", "373", 2, 2, [0, 1], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "2767988266055743a95a80fce0b740a7deb1a43b29a6e88f2c922e2078a0b1cf"],
  ["401879245", "2026-10-31T15:00:00.000Z", "382", "331", 0, 1, [0, 1], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "e83779a3032195d135135efff7d6a9aa6a57101ccfda15f1bb29bed8eb491ecd"],
  ["401879247", "2026-10-31T15:00:00.000Z", "388", "366", 3, 1, [2, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "91cb9be1494b05b2a337314d11a97d604d6f4d2e72dbc1af3a5159ab9c4ef4b9"],
  ["401879249", "2026-10-31T15:00:00.000Z", "337", "393", 2, 0, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "95d2b5b9a282522cf29418ce6ca320876d2e55d26afccea731467588cbb060ab"],
  ["401879251", "2026-10-31T15:00:00.000Z", "349", "357", 2, 0, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "823d17a2149fe3fcbce6720cdfdb98b496ce82c9cdcd9307d932cd49b49c1f3f"],
  ["401878761", "2026-10-31T17:30:00.000Z", "367", "384", 2, 0, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "949ae522fdfeeb74cb1537052e781c21235b0b84d8ed26f7850d7fe20109f160"],
  ["401879250", "2026-10-31T20:00:00.000Z", "362", "370", 1, 1, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261031", "0bd6a4af74ee22b0260ca1344036deace656a4a54bb8fc9b2e59983aa51f7a2a"],
  ["401879246", "2026-11-01T16:30:00.000Z", "364", "359", 0, 1, [0, 1], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261101", "b3355ceb5dbbf487b3ce072a091257d214becbcb00b6da10d68b53830156a48a"],
  ["401878762", "2026-11-02T20:00:00.000Z", "361", "368", 0, 1, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261102", "188c72b4fed9b76f4342895996c55ced839f7ab4f338a300728fc1cb338a883a"],
  ["401879242", "2026-11-06T20:00:00.000Z", "368", "388", 3, 1, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261106", "a8e235c7cb78a9d3335a580bdbd35cad2a1c8ca1a41365c8c23887c7c970a477"],
  ["401878758", "2026-11-07T12:30:00.000Z", "357", "367", 1, 0, [0, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261107", "42b5bf360cfc34c1b12b4f3e562d4fe423fbe37606a8f370215d6ca6d440304e"],
  ["401878760", "2026-11-07T15:00:00.000Z", "359", "306", 1, 0, [0, 0], "https://www.premierleague.com/en/news/4755237/match-report", "85080af18d4143a8c8059f8bd1f3f50e1ecfe80bb44bc165185588b0f3af2304"],
  ["401879241", "2026-11-07T15:00:00.000Z", "370", "361", 1, 1, [0, 0], "https://www.premierleague.com/en/news/4759045/fulham-1-1-newcastle-united", "b6cb5827d9726b6a17864778c82f7a766d93cda3396a5b8d1a38d0f5f03422c5"],
  ["401878757", "2026-11-07T17:30:00.000Z", "393", "382", 3, 1, [2, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261107", "4d1251bed4c2fa97626c7785a7899cf6cbd4aeeb61b28410d67bc8585b30fe9a"],
  ["401878759", "2026-11-08T14:00:00.000Z", "373", "349", 1, 2, [0, 1], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261108", "b8a92dcd01fb58afd488270e849841452bbb3d1ccad805074135efd199ac8fd4"],
  ["401879239", "2026-11-08T14:00:00.000Z", "366", "363", 1, 0, [1, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261108", "6a03d83bd38294360664c25ce64e02de4926f0579b392e9abf4be7fb3ca2e234"],
  ["401879243", "2026-11-08T14:00:00.000Z", "384", "364", 1, 3, [0, 1], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261108", "d69c38ace499f7e7aca684982aae1b4655703d68b9409767062658f808f27ff4"],
  ["401879244", "2026-11-08T14:00:00.000Z", "331", "337", 2, 0, [2, 0], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261108", "11319fb33ca7cce2d0b4d73fed89646dd931e050a847ff4b25b8f4027420b618"],
  ["401879240", "2026-11-08T16:30:00.000Z", "360", "362", 4, 4, [2, 2], "https://www.footballwebpages.co.uk/premier-league/vidiprinter/20261108", "8415f5e817bb471303e7c0802ce38c4a653e8ebed7afd9aa2a5aff21eb16cb6f"],
];
const protocol = JSON.parse(readFileSync('research/soccer/scenario-protocol.json'));
const history = JSON.parse(gunzipSync(readFileSync('research/soccer/epl-history.json.gz'))).rows;
const teams = new Map(history.filter(row => row.season === 2026).map(row => [row.homeId, row.homeName]));
for (const [eventId, startTime, homeId, awayId, homeGoals, awayGoals, ht, url, contentHash] of results) {
  assert.ok(teams.has(homeId) && teams.has(awayId) && !history.some(r => r.eventId === eventId));
  const source = { url, contentHash, hashBasis: 'NORMALIZED_SCORE_RECEIPT', status: 'RESEARCH_BACKFILL_NOT_ORIGINAL_DOWNLOAD' };
  history.push({ eventId, startTime, homeName: teams.get(homeId), awayName: teams.get(awayId),
    homeGoals, awayGoals, ht, url, league: 'epl', homeId, awayId, period: 'REGULATION_FT', neutralSite: false, source,
    halfTime: { home: ht[0], away: ht[1], period: 'REGULATION_HT', verified: true, source,
      evidence: 'Score source checked, backfilled' }, availability: 'HISTORICAL_ONLY' });
}
for (const { contentHash, ...fit } of eplHandicapFits()) {
  assert.equal(contentHash, soccerScoringHash(fit));
  assert.equal(fit.protocolHash, soccerScoringHash(protocol));
  assert.equal(fit.models.length, protocol.replicatesPerLeague);
  const rows = validateTrainingRows(history.filter(row => Date.parse(row.startTime)
    + protocol.resultLagHours * 3600000 < Date.parse(fit.cutoff)), 'epl', fit.cutoff);
  assert.equal(rows.length, fit.trainingCount);
  assert.equal(createHash('sha256').update(JSON.stringify(rows)).digest('hex'), fit.trainingHash);
  if (!process.argv.includes('--refit')) continue;
  for (const [index, model] of fit.models.entries()) {
    const observationWeights = Object.fromEntries(rows.map(row => {
      const key = JSON.stringify([protocol.seed, 'epl', index, row.eventId]);
      const word = createHash('sha256').update(key).digest().readUInt32BE(0);
      return [row.eventId, -Math.log((word + .5) / 4294967296)];
    }));
    const rebuilt = fitScoreModel(rows, { league: 'epl', cutoff: fit.cutoff, halfLifeDays: 365, penalty: .01,
      tolerance: protocol.tolerance, maxIterations: protocol.maxIterations, observationWeights });
    assert.deepEqual(rebuilt, model);
  }
  console.log(fit.cutoff, fit.trainingCount, 'games, all 16 confirmation fits rebuilt');
}
