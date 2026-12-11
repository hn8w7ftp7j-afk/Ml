// Run offline with node scripts/nba-neutral-cup-final-replay.mjs.
// The captured source projections contain only game identity and final scores.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { ESPN_NBA_TEAMS, taipeiDate } from '../lib/nba/identity.js';
import { openingTraining } from '../lib/nba/opening-training.js';
import { OPENING_VARIABLES, fitOpening, openingBaseline } from '../lib/nba/opening-core.js';

const receipts = JSON.parse(await readFile(new URL('../research/nba/neutral-cup-final-receipts.json', import.meta.url)));
const { history, features, observations, priorWeight, ridgePenalty, validation } = openingTraining;
const officialCode = code => ({ SA: 'SAS', NY: 'NYK' }[code] ?? code);
const toTeamId = team => `nba:espn:team:${team.teamId}`;
const expectedIds = ['401607495', '401734908', '401809839'];
assert.deepEqual(receipts.map(row => row.gameId), expectedIds);
assert.equal(new Set(receipts.map(row => row.officialId)).size, receipts.length);

function verifyIdentity(row) {
  const { espn, nba, gameId, officialId, seasonYear } = row;
  assert.equal(espn.url, `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`);
  const slug = [nba.sides.away.code, nba.sides.home.code].join('-vs-').toLowerCase();
  assert.equal(nba.url, `https://www.nba.com/game/${slug}-${officialId}/box-score`);
  assert.equal(officialId, `006${String(seasonYear - 1).slice(-2)}00001`);
  assert.equal(nba.id, officialId);
  assert.equal(espn.id, gameId);
  assert.equal(new Date(espn.time).toISOString(), new Date(nba.time).toISOString());
  assert.ok(['NBA Cup Championship', 'NBA In-Season Tournament Championship'].includes(espn.label));
  assert.equal(nba.stage, 'Championship');
  assert.equal(nba.arena, 'T-Mobile Arena');
  assert.equal(nba.city, 'Las Vegas');
  for (const source of [espn, nba]) {
    assert.equal(source.final, true);
    assert.equal(typeof source.neutral, 'boolean');
    assert.match(source.responseSha256, /^[a-f0-9]{64}$/);
    assert.ok(Date.parse(source.retrievedAt) > Date.parse(source.time));
    assert.notEqual(source.sides.home.teamId, source.sides.away.teamId);
  }
  for (const side of ['home', 'away']) {
    const e = espn.sides[side], n = nba.sides[side];
    assert.equal(ESPN_NBA_TEAMS[e.teamId], e.code);
    assert.equal(officialCode(e.code), n.code);
    assert.deepEqual(n.periods, e.periods);
    assert.ok(n.periods.length >= 4 && n.periods.every(x => Number.isInteger(x) && x >= 0));
    assert.equal(n.points, e.points);
    assert.equal(n.points, n.periods.reduce((sum, score) => sum + score, 0));
  }
}

function marketValues(home, away) {
  const half = team => team.periods[0] + team.periods[1];
  return { fullTotal: home.points + away.points, fullMargin: home.points - away.points,
    halfTotal: half(home) + half(away), halfMargin: half(home) - half(away) };
}

function replay(row) {
  verifyIdentity(row);
  const { espn, nba, gameId, officialId, seasonYear } = row;
  const targetDate = taipeiDate(espn.time), targetId = `nba:espn:game:${gameId}`;
  const historicalRow = history.find(entry => entry.gameId === targetId);
  if (historicalRow) {
    assert.equal(historicalRow.year, seasonYear);
    assert.equal(historicalRow.date, targetDate);
    assert.equal(historicalRow.neutralSite, espn.neutral);
    for (const side of ['home', 'away']) {
      const team = espn.sides[side];
      assert.equal(historicalRow[side + 'Id'], toTeamId(team));
      assert.equal(historicalRow[side + 'Score'], team.points);
      assert.equal(historicalRow[side + 'Half'], team.periods[0] + team.periods[1]);
    }
  }
  const result = { gameId, officialId, targetDate, seasonYear, arena: nba.arena,
    neutralIdentity: espn.neutral && nba.neutral ? 'BOTH_SOURCES_NEUTRAL' : 'SOURCE_DISAGREEMENT',
    archivedInRegularCohort: Boolean(historicalRow), actual: marketValues(nba.sides.home, nba.sides.away) };
  const role = seasonYear < validation.developmentYear ? 'BEFORE_SELECTION_YEAR'
    : seasonYear === validation.developmentYear ? 'SEEN_DEVELOPMENT_YEAR' : 'LATER_FIXED_SPEC_RETROSPECTIVE';
  if (role === 'BEFORE_SELECTION_YEAR') return { ...result, role, prediction: null };
  const previous = history.filter(entry => entry.date < targetDate && entry.year <= seasonYear);
  const earlierSeasonFit = features.filter(entry => entry.date < targetDate && entry.year < seasonYear);
  assert.ok(earlierSeasonFit.length >= 30 && earlierSeasonFit.every(entry => entry.gameId !== targetId));
  const baseline = openingBaseline({ season: { year: seasonYear }, taipeiDate: targetDate,
    home: { id: toTeamId(espn.sides.home) }, away: { id: toTeamId(espn.sides.away) } }, previous, priorWeight);
  assert.ok(baseline && baseline.through < targetDate);
  const fit = fitOpening(earlierSeasonFit, baseline, ridgePenalty);
  const archived = observations.find(entry => entry.gameId === targetId);
  const variables = Object.fromEntries(OPENING_VARIABLES.map(key => {
    const prediction = fit[key].value, actual = result.actual[key];
    assert.ok([prediction, actual, baseline[key]].every(Number.isFinite));
    if (archived) {
      assert.equal(archived.actual[key], actual);
      assert.equal(archived.prediction[key], prediction);
      assert.equal(archived.baseline[key], baseline[key]);
    }
    return [key, { prediction, baseline: baseline[key], modelAbsoluteError: Math.abs(prediction - actual),
      baselineAbsoluteError: Math.abs(baseline[key] - actual) }];
  }));
  return { ...result, role, fitSamples: earlierSeasonFit.length, fitThrough: earlierSeasonFit.at(-1).date,
    teamFeaturesThrough: baseline.through, priorGames: [baseline.home.priorGames, baseline.away.priorGames],
    currentGames: [baseline.home.currentGames, baseline.away.currentGames], variables };
}

const rows = receipts.map(replay);
console.log(JSON.stringify({ model: openingTraining.modelVersion, selectionYear: validation.developmentYear,
  archiveHash: openingTraining.provenance.archiveHash, priorWeight, ridgePenalty,
  scope: 'Retrospective point predictions against earlier-season team baseline. Frozen specification evaluated after the games.',
  laterThanSelectionDoubleSourceNeutral: rows.filter(row => row.role === 'LATER_FIXED_SPEC_RETROSPECTIVE' && row.neutralIdentity === 'BOTH_SOURCES_NEUTRAL').length,
  actualBettingReturns: null, formalScores: null, rows }, null, 2));
