// Retrospective source annotations for neutral-site validation. Keep the archived
// provider flags and scores intact. Neither training nor live scoring imports this.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const BUBBLE_SCHEDULE_URL = 'https://www.nba.com/news/nba-comeback-schedule-2019-20-seeding-games';
// SHA-256 of the 88 unique ET-day / sorted ESPN-team-ID tuples transcribed
// from the NBA's published per-team schedule. Each tuple occurs exactly twice
// on that schedule. Sort lines lexically, separate with LF, include final LF.
const bubbleScheduleDigest = '386f6c19ac7017693d365d34f50950988c2fa599a6a0fd386b845002c7fe33f2';
// ESPN archive digest binds IDs, designated sides, quarter outcomes and raw
// scoreboard receipts to the validated neutral cohort, independent of NBA's
// schedule hash (which only contains dates and team pairs).
const bubbleArchiveDigest = 'ae26023a6663f88509f2da3f85dd61bdca27d5dd80392c91584c07dc754a9568';
const easternDay = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
});
const cupSchedule2023 = 'https://www.nba.com/news/nba-in-season-tournament-key-dates-schedule';
const cupSchedule2024 = 'https://www.nba.com/news/2024-emirates-nba-cup-tracker';
// Join independent official facts to the archive by game ID AND the Taipei
// date, designated away/home ESPN identities, and final scores. These dates
// are after midnight in Taipei for all the matchups below.
const verifiedGames = [
  ['310304017', '2011-03-05', 28, 17, 103, 116, 'international', 'https://www.nba.com/game/tor-vs-njn-0021000914'],
  ['310305017', '2011-03-06', 28, 17, 136, 137, 'international', 'https://www.nba.com/game/tor-vs-njn-0021000925'],
  ['401468594', '2022-12-18', 14, 24, 111, 101, 'international', 'https://www.nba.com/game/mia-vs-sas-0022200439'],
  ['401607493', '2023-12-08', 3, 13, 89, 133, 'cupSemifinal', cupSchedule2023],
  ['401607494', '2023-12-08', 11, 15, 128, 119, 'cupSemifinal', cupSchedule2023],
  ['401607495', '2023-12-10', 11, 13, 109, 123, 'cupFinal', cupSchedule2023],
  ['401734906', '2024-12-15', 1, 15, 102, 110, 'cupSemifinal', cupSchedule2024],
  ['401734907', '2024-12-15', 10, 25, 96, 111, 'cupSemifinal', cupSchedule2024],
  ['401734908', '2024-12-18', 15, 25, 97, 81, 'cupFinal', 'https://www.nba.com/game/mil-vs-okc-0062400001'],
  ['401809837', '2025-12-14', 18, 19, 132, 120, 'cupSemifinal', 'https://statsdmz.nba.com/pdfs/20251213/20251213_NYKORL_book.pdf'],
  ['401809838', '2025-12-14', 24, 25, 111, 109, 'cupSemifinal', 'https://www.nba.com/game/0022501230'],
  ['401809839', '2025-12-17', 24, 18, 113, 124, 'cupFinal', 'https://www.nba.com/game/sas-vs-nyk-0062500001'],
];

function verifiedBubbleIds(history) {
  const games = history.filter(row => row.year === 2020 && row.seasonType === 'regular' && row.startTime
    && row.date >= '2020-07-30' && row.date <= '2020-08-16').filter(row => {
      const day = easternDay.format(new Date(row.startTime));
      return day >= '2020-07-30' && day <= '2020-08-14';
    });
  if (!games.length) return [];
  const matchups = games.map(game => {
    if (!/^[a-f0-9]{64}$/.test(game.checkpointSha256 || '')) throw Error('Missing bubble scoreboard receipt');
    const ids = [game.awayId, game.homeId].map(id => {
      if (!/^nba:espn:team:[1-9]\d*$/.test(id || '')) throw Error('Invalid bubble team identity');
      return Number(id.split(':').at(-1));
    }).sort((a, b) => a - b);
    return [easternDay.format(new Date(game.startTime)), ...ids].join('|');
  }).sort();
  const digest = createHash('sha256').update(matchups.join('\n') + '\n').digest('hex');
  if (games.length !== 88 || digest !== bubbleScheduleDigest) throw Error('NBA restart games differ from official date/team schedule');
  const evidence = games.map(game => [game.gameId, game.date, game.startTime, game.homeId, game.awayId,
    game.homeScore, game.awayScore, game.homeHalf, game.awayHalf, game.neutralSite, game.checkpointSha256])
    .sort((left, right) => left[0].localeCompare(right[0]));
  if (createHash('sha256').update(JSON.stringify(evidence)).digest('hex') !== bubbleArchiveDigest) {
    throw Error('NBA restart source identities or score evidence differ from the reviewed archive');
  }
  return games.map(game => game.gameId).sort();
}

export function buildNeutralVenueCohorts(history) {
  const byId = new Map(history.map(row => [row.gameId, row]));
  if (byId.size !== history.length) throw Error('Duplicate game in neutral venue audit');
  const bubbleGameIds = verifiedBubbleIds(history);
  const venueCorrections = [], cupFinalGameIds = [], cupSemifinalGameIds = [];
  const offHomeReceipts = JSON.parse(readFileSync(new URL('../../research/nba/neutral-off-home-venue-receipts.json', import.meta.url), 'utf8'));
  for (const [id, date, awayId, homeId, awayScore, homeScore, cohort, url] of verifiedGames) {
    const gameId = 'nba:espn:game:' + id;
    const game = byId.get(gameId);
    if (!game) continue;
    if (game.seasonType !== 'regular' || game.date !== date || typeof game.neutralSite !== 'boolean'
      || game.awayId !== 'nba:espn:team:' + awayId || game.homeId !== 'nba:espn:team:' + homeId
      || game.awayScore !== awayScore || game.homeScore !== homeScore || !/^[a-f0-9]{64}$/.test(game.checkpointSha256 || '')) {
      throw Error('Conflicting official venue evidence for ' + gameId);
    }
    if (!game.neutralSite) {
      // These five games have concordant FALSE official and ESPN flags. Only
      // the physical third-city venue is established for the sensitivity run.
      const receipt = offHomeReceipts.find(row => row.espnId === id);
      if (!receipt || receipt.cardNeutral !== false || receipt.boxNeutral !== false || !receipt.city || !receipt.arena
        || ![receipt.cardSha256, receipt.boxSha256].every(digest => /^[a-f0-9]{64}$/.test(digest))
        || !receipt.boxUrl.endsWith('-' + receipt.officialId + '/box-score')
        || receipt.cardUrl !== 'https://www.nba.com/games?date=' + receipt.americanGameDate
        || easternDay.format(new Date(game.startTime)) !== receipt.americanGameDate) {
        throw Error('Missing or inconsistent third-city venue receipt for ' + gameId);
      }
      venueCorrections.push({ gameId, cohort, url, checkpointSha256: game.checkpointSha256,
        evidenceBasis: 'THIRD_CITY_VENUE_SENSITIVITY_ONLY', providerNeutral: game.neutralSite, ...receipt });
    }
    if (cohort === 'cupFinal') cupFinalGameIds.push(gameId);
    if (cohort === 'cupSemifinal') cupSemifinalGameIds.push(gameId);
  }
  // A documented venue and agreement on the official neutral flag are two
  // distinct observations. Preserve disagreements explicitly in the census.
  const finalReceipts = JSON.parse(readFileSync(new URL('../../research/nba/neutral-cup-final-receipts.json', import.meta.url), 'utf8'));
  const neutralFlagConflictGameIds = cupFinalGameIds.filter(gameId => {
    const receipt = finalReceipts.find(row => 'nba:espn:game:' + row.gameId === gameId);
    if (!receipt || typeof receipt.espn?.neutral !== 'boolean' || typeof receipt.nba?.neutral !== 'boolean'
      || receipt.espn.neutral !== byId.get(gameId).neutralSite) throw Error('Missing or inconsistent NBA Cup neutral flag receipt');
    return receipt.espn.neutral !== receipt.nba.neutral;
  });
  return { bubbleGameIds, venueCorrections, cupFinalGameIds, cupSemifinalGameIds, neutralFlagConflictGameIds };
}
