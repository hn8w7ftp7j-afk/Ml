import { favoriteSchedule, usesFavoriteReview } from './favorite-review.js';
import { loadNbaPreviousGames } from './live-history-store.js';
import { loadNbaData } from './data.js';
import { loadNbaReaderSnapshot } from './reader-store.js';
import { nbaReaderPublicView } from './reader.js';
import { matchNbaReaderGame, nbaReaderDisplayStatus } from './reader-display.js';
import { nbaQuoteFingerprint } from './quote-fingerprint.js';
import { validDate } from './identity.js';

export function buildNbaAnalysisBoard(date, schedule, board, now = Date.now()) {
  if (!validDate(date)) throw new Error('NBA 日期無效');
  if (schedule?.league !== 'NBA' || !['ready', 'empty'].includes(schedule.status) || schedule?.qa?.status === 'BLOCK')
    throw Object.assign(new Error('NBA 賽程尚未完成核對'), {
      code: 'NBA_SCHEDULE_UNAVAILABLE',
      issueCodes: (schedule?.qa?.issues || []).map(row => row.code),
    });
  const fresh = nbaReaderDisplayStatus(board, now) === 'fresh';
  const readerInfo = { nbaSourceUpdatedAt: board?.nbaSourceUpdatedAt || null, nbaSourceUpdateKind: board?.nbaSourceUpdateKind || null,
    readerVersion: board?.readerVersion || null, readerUpdateRequired: board?.readerUpdateRequired === true };
  const games = schedule.data?.games || [];
  const rows = games.map(game => {
    const matches = (board?.games || []).filter(row => matchNbaReaderGame(row, schedule).game?.id === game.id);
    const quote = matches.length === 1 ? matches[0] : null;
    const prestart = game.status === 'scheduled' && !game.completed && game.timeConfirmed === true && Date.parse(game.startTime) > now;
    const available = ['fullTotal', 'fullRunline', 'firstHalfTotal', 'firstHalfRunline'].some(key => quote?.[key]);
    const canAnalyze = fresh && prestart && quote?.marketStatus === 'open' && available;
    return { game, quote, canAnalyze, ...readerInfo,
      reason: !prestart ? '已開賽、完賽或開賽時間未確認' : matches.length > 1 ? '盤口場次配對不唯一'
        : !quote ? '等待此場盤口同步' : readerInfo.readerUpdateRequired ? '舊版 Reader 重複掃描同一批盤口，請更新 Reader 並重新整理 NBA 原盤'
          : !fresh ? 'Reader 盤口已過期，請重新同步'
          : quote.marketStatus !== 'open' ? quote.availabilityEvidence === 'EXPLICIT_SOURCE_LOCK' ? '來源標記鎖盤'
            : quote.availabilityEvidence === 'NO_PARSED_MARKETS' ? '尚未讀到有效盤口，來源是否鎖盤未確認'
              : '來源標記鎖盤，是否真鎖未確認' : !available ? '等待有效盤口同步' : '',
      observedAt: board?.observedAt || null, pageActivityAt: board?.pageActivityAt || null };
  });
  const tasks = rows.filter(row => row.canAnalyze).map(row => ({
    game: { ...row.game, gamePk: Number(row.game.sourceId), gameDate: row.game.startTime, leagueId: 'NBA' },
    nbaQuery: { date, id: row.game.sourceId, observedAt: row.observedAt, quoteFingerprint: nbaQuoteFingerprint(row.quote) },
  }));
  return { league: 'NBA', date, rows, tasks, total: tasks.length,
    emptyReason: tasks.length ? null : games.some(game => game.status === 'scheduled' && !game.completed && Date.parse(game.startTime) > now) ? 'no_open_markets' : 'no_games',
    readerStatus: fresh ? 'fresh' : nbaReaderDisplayStatus(board, now),
    ...readerInfo, readerCoverage: board?.coverage || null,
    observedAt: board?.observedAt || null, sources: schedule.sources || [] };
}

export async function loadNbaAnalysisBoard(date, options = {}) {
  if (!validDate(date)) throw new Error('NBA 日期無效');
  const now = options.now ?? Date.now();
  const [schedule, snapshot] = await Promise.all([
    (options.loadSchedule ?? loadNbaData)({ view: 'schedule', date }),
    (options.loadReader ?? loadNbaReaderSnapshot)(date),
  ]);
  const board = buildNbaAnalysisBoard(date, schedule, nbaReaderPublicView(snapshot, { now, boardDate: date }), now);
  // Quote refresh within a job only reads tasks. Its prediction already
  // receives the verified training history, so avoid a second database read.
  if (options.tasksOnly) return board;
  // The live board can still hold a pre-rollout capture. Attach a separate
  // current schedule check without rewriting any signed capture or quote.
  const targets = board.rows.filter(({game}) => usesFavoriteReview(game) && game.status === 'scheduled'
    && !game.completed && Date.parse(game.startTime) > now);
  if (targets.length) {
    let timer;
    try {
      const history = await Promise.race([
        (options.loadPreviousGames ?? loadNbaPreviousGames)(
          { beforeDate: date, seasonYear: targets[0].game.season.year }, { now }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('NBA previous games timed out')), options.previousGamesTimeoutMs ?? 2500);
        }),
      ]);
      for (const row of targets) row.favoriteSchedule = favoriteSchedule(row.game, history);
    } catch {
      // The other seven directions and the verified snapshot remain available.
      board.favoriteScheduleStatus = 'unavailable';
    } finally {
      clearTimeout(timer);
    }
  }
  return board;
}
