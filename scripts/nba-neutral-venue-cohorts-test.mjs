import assert from 'node:assert/strict';
import { buildNeutralVenueCohorts } from '../lib/nba/research-neutral-venues.js';
import { openingV6IndependentHistory } from '../lib/nba/opening-v6-independent-history.js';
import { openingIndependentHistory } from '../lib/nba/opening-independent-history.js';
import { openingResearchHistory } from '../lib/nba/opening-research-history.js';
import { openingTraining } from '../lib/nba/opening-training.js';

const games = [openingV6IndependentHistory, openingIndependentHistory, openingResearchHistory, openingTraining]
  .flatMap(archive => archive.history);
const result = buildNeutralVenueCohorts(games);
assert.equal(new Set(games.map(game => game.gameId)).size, games.length);
assert.equal(games.filter(game => game.neutralSite).length, 33);
assert.equal(result.bubbleGameIds.length, 88);
assert.equal(result.cupSemifinalGameIds.length, 6);
assert.deepEqual(result.cupFinalGameIds, ['nba:espn:game:401607495', 'nba:espn:game:401734908']);
assert.equal(result.venueCorrections.length, 5);
assert.deepEqual(result.neutralFlagConflictGameIds, ['nba:espn:game:401607495']);
const byId = new Map(games.map(row => [row.gameId, row]));
assert.ok(result.bubbleGameIds.every(id => byId.get(id).neutralSite === false));
assert.ok(result.venueCorrections.every(row => byId.get(row.gameId).neutralSite === false
  && row.providerNeutral === false && row.boxNeutral === false && row.cardNeutral === false
  && row.evidenceBasis === 'THIRD_CITY_VENUE_SENSITIVITY_ONLY' && row.city && row.arena));
assert.ok(result.bubbleGameIds.every(id => !result.cupFinalGameIds.includes(id)));
assert.ok(result.cupSemifinalGameIds.every(id => !result.cupFinalGameIds.includes(id)));
const first = byId.get(result.bubbleGameIds[0]);
const change = (old, next) => games.map(game => game.gameId === old.gameId ? { ...game, ...next } : game);
assert.throws(() => buildNeutralVenueCohorts(games.filter(game => game !== first)), /official date\/team schedule/);
assert.throws(() => buildNeutralVenueCohorts(change(first, { homeId: 'nba:espn:team:99' })), /official date\/team schedule/);
assert.throws(() => buildNeutralVenueCohorts([...games, first]), /Duplicate/);
assert.throws(() => buildNeutralVenueCohorts(change(first, { gameId: 'nba:espn:game:100' })), /reviewed archive/);
assert.throws(() => buildNeutralVenueCohorts(change(first, { homeHalf: first.homeHalf + 1 })), /reviewed archive/);
const corrected = byId.get(result.venueCorrections[0].gameId);
for (const conflict of [{ homeId: corrected.awayId }, { homeScore: -1 }, { date: '2011-03-28' }, { checkpointSha256: '' }]) {
  assert.throws(() => buildNeutralVenueCohorts(change(corrected, conflict)), /Conflicting official venue evidence/);
}
assert.deepEqual(buildNeutralVenueCohorts([]), { bubbleGameIds: [], venueCorrections: [], cupFinalGameIds: [], cupSemifinalGameIds: [], neutralFlagConflictGameIds: [] });
console.log('NBA neutral venue research PASS: separate 88 verified restart matchups, 5 separately documented third-city venues with concordant false flags, cup rounds, no mutation, strict identity/coverage.');
