import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadOfficialNbaEvidence } from '../lib/nba/official.js';
import { buildMarketLineHistoryRows } from '../lib/market-line-history-v1.js';
import { expandMarketLineHistoryRow } from '../lib/market-line-history-query.js';
import * as nba from '../lib/review/nba.js';
import * as baseball from '../lib/review/baseball.js';

const archive = snapshot => expandMarketLineHistoryRow(buildMarketLineHistoryRows(snapshot)[0]);
const fixture = name => JSON.parse(fs.readFileSync(new URL('./fixtures/' + name + '.json', import.meta.url)));
const now = Date.parse('2026-10-06T20:00:00Z');
const raw = fixture('nba-official-0022500003');
const game = fixture('nba-onoff-401809234').game;
const snapshot = { league: 'NBA', boardDate: game.taipeiDate, observedAt: '2025-10-22T22:00:00.000Z', games: [{
  boardTime: '07:00', awayCode: 'CLE', homeCode: 'NYK',
  fullRunline: { line: '8+25', lineSide: 'home', awayWater: .95, homeWater: .94 },
  fullTotal: { line: '230+35.5', overWater: .94, underWater: .99 },
  firstHalfRunline: { line: '15平', lineSide: 'home', awayWater: .95, homeWater: .95 },
  firstHalfTotal: { line: '115.5', overWater: .99, underWater: .93 }
}] };
const row = archive(snapshot);
let nbaFetches = 0, officialFetches = 0;
const schedule = { league: 'NBA', status: 'ready', qa: { status: 'PASS' }, data: { games: [game] } };
const summary = { data: { game }, sources: [{ provider: 'ESPN', status: 'ready', hash: 'a'.repeat(64),
  url: 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=' + game.sourceId,
  fetchedAt: new Date(now).toISOString() }] };
const context = { now, clock: () => now, cache: new Map(),
  loadNbaData: async ({ view }) => { nbaFetches++; return view === 'schedule' ? schedule : summary; },
  officialNba: async (game, players, options) => {
    officialFetches++;
    return loadOfficialNbaEvidence(game, players, { ...options, now: () => now, fetchImpl: async url =>
      new Response('<script id="__NEXT_DATA__">' + JSON.stringify({ props: {
        pageProps: url.includes('/games?') ? raw.schedule : { game: raw.game }
      } }) + '</script>') });
  } };
const [result] = await Promise.all([nba.resolve(row, context), nba.resolve(row, context)]);
assert.equal(result.status, 'FINAL', JSON.stringify(result));
assert.deepEqual([nbaFetches, officialFetches], [2, 1]);
const graded = nba.grade(row, JSON.parse(JSON.stringify(result)));
assert.equal(graded.length, 8);
assert.deepEqual(graded.map(d => d.net), [-.24625, .23875, .339025, -.349675, 0, 0, -.985, .945]);
assert.equal(graded[2].outcome, 'PARTIAL_WIN');
assert.equal(graded[4].score, '50：65');
const late = nba.grade({ ...row, observedAt: result.startTime }, result);
assert(late.every(d => d.status === 'UNVERIFIED' && d.net == null));
assert(nba.grade({ ...row, gameKey: '07:00|NYK|CLE' }, result).every(d => d.status === 'UNVERIFIED'));
assert.equal((await nba.resolve({ ...row, league: 'MLB' }, context)).status, 'UNVERIFIED');
const noSource = await nba.resolve(row, { ...context, cache: new Map(), officialNba: async () => null });
assert.equal(noSource.status, 'UNVERIFIED');
assert(nba.grade(row, noSource).every(d => d.net == null));
const changed = structuredClone(snapshot);
changed.observedAt = '2025-10-22T22:59:00Z';
changed.games[0].fullTotal.overWater = .84;
changed.games[0].firstHalfTotal = null;
const moved = nba.grade(archive(changed), result);
assert.equal(moved[2].net, .303525);
assert.equal(moved.length, 7);
assert.equal(moved.at(-1).reason, 'NOT_CAPTURED');
assert.equal(moved.at(-1).net, undefined);
const pending = await nba.resolve(row, { ...context, now: Date.parse(row.observedAt) });
assert(nba.grade(row, pending).every(d => d.status === 'PENDING' && d.net == null));
const boardOffset = { ...row, gameKey: '07:05|CLE|NYK' };
const matched = await nba.resolve(boardOffset, context);
assert.equal(matched.status, 'FINAL');
assert.equal(matched.startTime, game.startTime);
assert(nba.grade(boardOffset, matched).every(d => d.status === 'REVIEWED'));
assert(nba.grade({ ...boardOffset, observedAt: game.startTime }, matched).every(d => d.net == null));
assert.equal((await nba.resolve({ ...row, gameKey: '07:06|CLE|NYK' }, context)).status, 'UNVERIFIED');

const cache = new Map();
let slates = 0, finals = 0;
for (const league of ['MLB', 'KBO', 'CPBL', 'NPB']) {
  const boardDate = '2026-08-10';
  const game = { league, gamePk: 9876, gameNumber: 2, gameDate: '2026-08-10T10:00:00Z', taipeiDate: boardDate,
    officialDate: league === 'MLB' ? '2026-08-09' : boardDate, statusCode: 'F', away: '客隊', home: '主隊',
    awayTeamId: 20, homeTeamId: 30, awayScore: 5, homeScore: 4,
    ...(league === 'MLB' ? { awayEnglish: 'Away', homeEnglish: 'Home' } : { providerGameId: '1234' }) };
  const proof = { ...game, away: game.awayEnglish || game.away, home: game.homeEnglish || game.home,
    provider: league + '_TEST', sourceRecord: 'test', final: true, innings: 9,
    awayRuns: 5, homeRuns: 4, awayFirst5: 0, homeFirst5: 3, first5Complete: true };
  const markets = [['全場讓分', '客隊讓1+50', '主隊受讓1+50'], ['全場大小', '大9平', '小9平'],
    ['上半讓分', '客隊受讓2.5', '主隊讓2.5'], ['上半大小', '大2.5/3', '小2.5/3']]
    .flatMap(([market, a, b]) => [{ market, pick: a, water: .95 }, { market, pick: b, water: .96 }]);
  const snapshot = { league, boardDate, observedAt: '2026-08-10T09:58:00Z', games: [{ gamePk: game.gamePk, markets }] };
  const row = archive(snapshot);
  const ctx = { cache, now, fetchSlate: async () => { slates++; return [game]; },
    fetchFinal: async (league, pk, opts) => { finals++; assert.equal(opts.date, game.officialDate); return proof; } };
  const [result] = await Promise.all([baseball.resolve(row, ctx), baseball.resolve(row, ctx)]);
  assert.equal(result.status, 'FINAL', JSON.stringify(result));
  const grades = baseball.grade(row, JSON.parse(JSON.stringify(result)));
  assert.equal(grades.length, 8);
  assert(grades.every(d => d.status === 'REVIEWED'));
  const lookup = pick => grades.find(g => g.pick === pick);
  assert.equal(lookup('客隊讓1+50').net, .4825);
  assert.equal(lookup('主隊受讓1+50').net, -.4925);
  assert.equal(lookup('大9平').outcome, 'PUSH');
  assert.equal(lookup('主隊讓2.5').outcome, 'WIN');
  assert.equal(lookup('大2.5/3').net, .4825);
  assert.equal(lookup('小2.5/3').score, '0：3');
  assert.equal(lookup('主隊讓2.5').side, 'home');
  const testFinal = patch => baseball.resolve(row, { ...ctx, cache: new Map(), fetchSlate: async () => [game],
    fetchFinal: async () => ({ ...proof, ...patch }) });
  assert.equal((await testFinal({ gameNumber: 1 })).status, 'UNVERIFIED');
  assert.equal((await testFinal({ awayTeamId: 777 })).status, 'UNVERIFIED');
  assert.equal((await testFinal({ homeRuns: 2 })).status, 'UNVERIFIED');
  assert.equal((await testFinal({ innings: 4 })).status, 'UNVERIFIED');
  assert.equal((await testFinal({ statusEnglish: 'Postponed' })).status, 'UNVERIFIED');
  const partial = await testFinal({ first5Complete: false, awayFirst5: null, homeFirst5: null });
  assert.equal(partial.partial, true);
  assert.equal(baseball.grade(row, partial).filter(g => g.status === 'REVIEWED').length, 4);
  assert(baseball.grade(row, partial).filter(g => g.market.startsWith('上半')).every(g => g.net == null));
  for (const fail of [{ league: 'NBA' }, { observedAt: result.startTime }, { gamePk: 9999 }, { integrity: { ok: false } }]) {
    assert(baseball.grade({ ...row, ...fail }, result).every(g => g.net == null && g.status === 'UNVERIFIED'));
  }
  markets[0].pick = '別隊讓1+50';
  assert(baseball.grade(archive(snapshot), result).slice(0, 2).every(g => g.status === 'UNVERIFIED'));
}
assert.deepEqual([slates, finals], [4, 4]);
console.log('Market history fixture review PASS: NBA + 4 baseball leagues, both sides, timestamps, source/identity isolation, changed water, missing first-five, no bet records');
