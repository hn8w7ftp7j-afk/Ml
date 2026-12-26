import { validDate, taipeiDate } from './identity.js';
import { nbaReaderDisplayStatus } from './reader-display.js';
export function nbaNavigationDate(search) {
  const params = new URLSearchParams(search);
  const date = params.get('date');
  return params.get('sport') === 'NBA' && params.getAll('date').length === 1 && validDate(date) ? date : null;
}
export function nbaLatestBoardDate(board, selected, now = Date.now()) {
  return validDate(selected) && nbaReaderDisplayStatus(board, now) === 'fresh' && validDate(board.boardDate)
    && board.boardDate >= selected && board.boardDate <= new Date(Date.parse(`${selected}T00:00:00Z`) + 86400000).toISOString().slice(0, 10)
    ? board.boardDate : selected;
}

// Date discovery is separate from quote eligibility: a stale Reader must not
// strand an automatic query on this morning's completed slate. Both entry
// points use the official board and still require fresh quotes for tasks.
export async function loadNbaUpcomingBoard({ selectedDate, manual = false, loadReader, loadBoard, now = Date.now() }) {
  if (!validDate(selectedDate)) throw new Error('NBA 日期無效');
  const today = taipeiDate(now);
  const selected = !manual && selectedDate < today ? today : selectedDate;
  // A mixed-date Reader stores both days with the same observation time.
  // A latest-date pointer must not skip an upcoming game on the selected day.
  const reader = manual ? null : await loadReader();
  const board = await loadBoard(selected);
  if (manual || board.emptyReason !== 'no_games') return board;
  const target = nbaLatestBoardDate(reader, selected, now);
  if (target !== selected) return loadBoard(target);
  if (target !== today) return board;
  const nextDate = new Date(Date.parse(`${target}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const next = await loadBoard(nextDate);
  return next.rows?.some(row => row.game?.league === 'NBA' && row.game.status === 'scheduled'
    && !row.game.completed && row.game.timeConfirmed === true
    && Number.isFinite(Date.parse(row.game.startTime))
    && taipeiDate(row.game.startTime) === nextDate && Date.parse(row.game.startTime) > now) ? next : board;
}
export function nbaCompletionSummary(batch) {
  const counts = { ready: 0, reference: 0, insufficient: 0, blocked: 0, failed: 0 };
  for (const row of batch?.results || []) counts[row.ok && ['ready', 'reference'].includes(row.payload?.status) ? row.payload.status : ['insufficient', 'blocked'].includes(row.payload?.status) ? row.payload.status : 'failed']++;
  return `NBA 已處理 ${batch?.results?.length || 0}/${batch?.total || 0} 場｜校正分析 ${counts.ready}｜跨季基準 ${counts.reference}｜資料不足 ${counts.insufficient}｜核對阻擋 ${counts.blocked}｜失敗 ${counts.failed}`;
}

// The Reader discovers dates. Eligibility still belongs to the official, exact-day
// board. Recheck the cutoff and quote age as the page stays open between reads.
const markets = ['fullTotal', 'fullRunline', 'firstHalfTotal', 'firstHalfRunline'];
function nbaUpcomingGame(row, dates, now) {
  const game = row?.game;
  return !!game && !row.readOnly && row.scheduleVerified !== false && !row.readerUpdateRequired
    && game?.league === 'NBA' && game.status === 'scheduled' && !game.completed && game.timeConfirmed === true
    && game.id === `nba:espn:game:${game.sourceId}` && /^[1-9]\d*$/.test(game.sourceId || '')
    && !!game.home?.id && !!game.away?.id && game.home.id !== game.away.id
    && dates.includes(game.taipeiDate) && Date.parse(game.startTime) > now && taipeiDate(game.startTime) === game.taipeiDate;
}

function nbaMatchedQuote(row) {
  const { game, quote } = row;
  return quote?.league === 'NBA' && quote.boardDate === game.taipeiDate && quote.marketStatus === 'open'
    && quote.home?.id === game.home?.id && quote.away?.id === game.away?.id
    && markets.some(key => quote[key]);
}

export function nbaOpenRow(row, dates, now = Date.now()) {
  return row?.canAnalyze === true && !row.awaitingQuote && nbaUpcomingGame(row, dates, now)
    && nbaMatchedQuote(row) && nbaReaderDisplayStatus({ status: 'fresh', observedAt: row.observedAt, pageActivityAt: row.pageActivityAt }, now) === 'fresh';
}

// Never pass an expired quote into a live control. The separately verified
// analysis contains its own original line, water and persistence revision.
function previousOnly(row) {
  return { ...row, canAnalyze: false, quote: null, awaitingQuote: true,
    reason: '等待 Reader 更新，僅保留上次分析與原下注紀錄。' };
}

// A recheck is not evidence of expiry. Keep only cards that were previously
// matched. The saved analysis owns its own timestamp and immutable prices.
export function nbaPendingRecheck(row, reason = '分析後盤口待核對') {
  if (!(row.awaitingQuote && !row.canAnalyze && !row.quote)
    && !(row.canAnalyze === true && nbaMatchedQuote(row))) return row;
  return { ...previousOnly(row), observedAt: null, pageActivityAt: null, reason };
}

// The local clock can expire before the next API poll. Keep the ledger's
// game/day mounted through that transition, and stop at the official tip.
export function nbaDisplayRows(rows, dates, now) {
  return rows.flatMap(row => {
    if (!nbaUpcomingGame(row, dates, now)) return [];
    if (row.awaitingQuote && row.canAnalyze === false && !row.quote) return [row];
    if (row.canAnalyze !== true || !nbaMatchedQuote(row)) return [];
    return [nbaOpenRow(row, dates, now) ? row : previousOnly(row)];
  }).sort((a, b) => Date.parse(a.game.startTime) - Date.parse(b.game.startTime));
}

// Discovery includes past games until midnight in Taiwan. Suppress a day's
// pregame notices only when every official row proves the window has closed.
export function nbaDayPastTipoff(board, day, now = Date.now()) {
  return board?.league === 'NBA' && board.date === day && validDate(day)
    && !board.readOnly && board.scheduleStatus !== 'unavailable'
    && Array.isArray(board.rows) && board.rows.length > 0 && board.rows.every(row => {
      const game = row?.game;
      const start = Date.parse(game?.startTime || '');
      return !row?.readOnly && row?.scheduleVerified !== false && game?.league === 'NBA'
        && ['scheduled', 'live', 'final'].includes(game.status)
        && game.taipeiDate === day && game.timeConfirmed === true
        && Number.isFinite(start) && start <= now && taipeiDate(start) === day;
    });
}

export async function loadNbaOpenBoards({ dates, loadBoard, now = Date.now, previous = [] }) {
  const days = [...new Set(dates.filter(validDate))].sort();
  const boards = [];
  for (let i = 0; i < days.length; i += 3) {
    boards.push(...await Promise.allSettled(days.slice(i, i + 3).map(async day => loadBoard(day))));
  }
  const rows = [], previousRows = [], missingMarkets = [], errors = [], staleDays = [], seen = new Set(), conflicts = new Set();
  const at = now();
  let readerUpdateRequired = false;
  for (const [index, response] of boards.entries()) {
    const day = days[index], board = response.value;
    if (response.status !== 'fulfilled' || board?.date !== day || board.league !== 'NBA'
      || board.readOnly || board.scheduleStatus === 'unavailable' || !Array.isArray(board.rows)) {
      errors.push(`${day}｜${response.reason?.message || '賽程或盤口無法核對'}`);
      // A transport failure says nothing about this day's other games. Never
      // fall back on a returned board, auth failure or unverified schedule.
      const failure = response.reason;
      if (response.status === 'rejected' && failure?.code !== 'NBA_SCHEDULE_UNAVAILABLE'
        && (failure?.status >= 500 || failure?.status === 429 || failure?.name === 'TimeoutError'
          || (!failure?.status && failure?.name === 'TypeError'))) {
        for (const row of nbaDisplayRows(previous, [day], at)) {
          if (seen.has(row.game.id)) conflicts.add(row.game.id);
          seen.add(row.game.id);
          previousRows.push(nbaPendingRecheck(row, '暫時無法核對新盤，僅顯示上次分析與原下注紀錄。'));
        }
      }
      continue;
    }
    if (nbaDayPastTipoff(board, day, at)) continue;
    readerUpdateRequired ||= board.readerUpdateRequired === true;
    const stale = board.readerStatus === 'stale' && !board.readerUpdateRequired
      && Number.isFinite(Date.parse(board.observedAt || ''));
    if (!stale && (board.readerStatus !== 'fresh' || board.readerUpdateRequired)) {
      errors.push(`${day}｜Reader 盤口待更新`);
      continue;
    }
    if (stale) staleDays.push({ date:day, observedAt:board.observedAt });
    if (board.savedAnalysisStatus === 'unavailable') errors.push(`${day}｜目前無法讀取已儲存的分析`);
    if (board.readerCoverage?.missingGameCount > 0)
      errors.push(`${day}｜Reader 尚缺 ${board.readerCoverage.missingGameCount} 場盤口`);
    let matched = false;
    for (const row of board.rows) {
      if (!nbaUpcomingGame(row, [day], at) || !nbaMatchedQuote(row) || (!stale && row.canAnalyze !== true)) continue;
      if (seen.has(row.game.id)) conflicts.add(row.game.id);
      seen.add(row.game.id);
      matched = true;
      if (stale || !nbaOpenRow(row, [day], at)) previousRows.push(previousOnly(row));
      else rows.push(row);
    }
    if (!matched && !stale) {
      const reasons = new Set(board.rows.map(row => row.reason).filter(Boolean));
      errors.push(`${day}｜${[...reasons].join('、') || '未配對到可分析的賽前盤口'}`);
    }
  }
  if (conflicts.size) errors.push('NBA 賽程出現重複場次，已排除並等待核對');
  const verified = rows.filter(row => !conflicts.has(row.game.id))
    .sort((a, b) => Date.parse(a.game.startTime) - Date.parse(b.game.startTime));
  for (const { game, quote } of verified) {
    const missing = markets.filter(key => !quote[key]);
    if (missing.length) missingMarkets.push({ boardDate: game.taipeiDate, boardTime: quote.boardTime,
      awayCode: game.away.abbreviation, homeCode: game.home.abbreviation, markets: missing });
  }
  return { rows: verified, previousRows: previousRows.filter(row => !conflicts.has(row.game.id)),
    readerStatus: verified.length ? 'fresh' : staleDays.length ? 'stale' : 'waiting', readerUpdateRequired,
    readerCoverage: { staleDays, status: missingMarkets.length || errors.length || staleDays.length ? 'PARTIAL' : 'COMPLETE',
      gameCount: verified.length, missingMarkets, errors } };
}
