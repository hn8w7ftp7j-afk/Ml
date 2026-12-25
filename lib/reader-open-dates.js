import { ACTIVE_ANALYSIS_LEAGUE_IDS } from './analysis-leagues.js';
import { isLeagueId } from './leagues.js';
import { taipeiBoardDate } from './official-schedule-v1.js';
import { validDateString } from './security.js';
import { listBaseballReaderDates } from './reader-store-v2.js';
import { listNbaReaderDates } from './nba/reader-store.js';
import { loadSoccerReaderBoardDates } from './soccer/reader-store.js';

// Every Reader uses a Taipei board date (including US games). Discover the
// partition keys, never infer dates from the schedule or the newest upload.
// A discovered date may contain locked, unmatched, stale or already-started
// games. Only the corresponding sport's board can validate each market.
export async function loadReaderOpenDates(league = null, {
  now = Date.now(), baseball = listBaseballReaderDates,
  nba = listNbaReaderDates, soccer = loadSoccerReaderBoardDates,
} = {}) {
  const from = taipeiBoardDate(now);
  if (!from || (league !== null && !ACTIVE_ANALYSIS_LEAGUE_IDS.includes(league)))
    throw Error('READER_DATES_SCOPE_INVALID');
  const selected = league === null ? ACTIVE_ANALYSIS_LEAGUE_IDS : [league];
  const dates = Object.fromEntries(selected.map(id => [id, []]));
  const errors = {};
  const baseballIds = selected.filter(isLeagueId);
  // One key-only query for all requested baseball leagues. No fallback to
  // another league, a region-local cache or an arbitrary default day.
  const baseballRows = baseballIds.length
    ? Promise.resolve().then(() => baseball(baseballIds, from)) : null;
  await Promise.all(selected.map(async id => {
    try {
      const keys = isLeagueId(id)
        ? (await baseballRows).filter(row => row.league === id).map(row => row.board_date)
        : id === 'NBA' ? await nba(from) : await soccer(id, from);
      if (!Array.isArray(keys) || keys.some(date => typeof date !== 'string' || !validDateString(date)))
        throw Error('READER_DATES_INVALID');
      dates[id] = [...new Set(keys.filter(date => date >= from))].sort();
    } catch {
      errors[id] = id + ' 盤口日期暫時無法取得，請重新讀取。';
    }
  }));
  return { ok: Object.keys(errors).length < selected.length, from, dates, errors };
}
