import { nbaReaderDisplayStatus } from './reader-display.js';
import { nbaResultQuoteCurrent, sameNbaAnalysisGame } from './analysis-job-display.js';
import { nbaOpenRow } from './analysis-ui-policy.js';
import { staleHalfMargin } from './half-margin.js';

const POLL_MS = 10000;
const WAIT_MS = 75000;

function canAwaitReaderCapture(row, now) {
  const game = row?.game;
  return !row?.readOnly && row?.scheduleVerified !== false && row?.quote?.marketStatus === 'open'
    && game?.league === 'NBA' && game.status === 'scheduled' && game.completed === false && game.timeConfirmed === true
    && Date.parse(game.startTime) > now && Number.isFinite(Date.parse(row.observedAt || ''));
}

export function nbaRowCanWaitForReader(row, now) {
  return canAwaitReaderCapture(row, now) && nbaReaderDisplayStatus({
    status: 'fresh', observedAt: row.observedAt, pageActivityAt: row.pageActivityAt,
  }, now) === 'stale';
}

// An explicit re-analysis must be backed by a distinct Reader capture, even
// when the last price still falls inside the normal display freshness window.
// Requiring a different price would incorrectly block unchanged live markets.
function newerCapture(row, previous) {
  return Date.parse(row.observedAt || '') > Date.parse(previous.observedAt || '')
    && Date.parse(row.pageActivityAt || row.observedAt || '') > Date.parse(previous.pageActivityAt || previous.observedAt || '');
}

// The first server read after a click can already be a different, verified
// source from the saved analysis. A later scan of the same document alone
// must never unlock a repeat. Require a complete, exact task/row match.
function confirmedReplacement(board, id, now) {
  if (board?.league !== 'NBA' || board.readOnly || board.readerUpdateRequired
    || board.scheduleStatus === 'unavailable' || board.readerStatus !== 'fresh'
    || !Array.isArray(board.tasks) || !Array.isArray(board.rows)) return null;
  const tasks = board.tasks.filter(t => !id || t?.nbaQuery?.id === id);
  const eligible = board.rows.filter(r => r.canAnalyze === true && (!id || r.game?.sourceId === id));
  if (!tasks.length || tasks.length !== eligible.length) return null;
  const remaining = new Map(eligible.map(r => [r.game?.id, r]));
  if (remaining.size !== eligible.length) return null;
  let replaced = false;
  for (const task of tasks) {
    const row = remaining.get(task?.game?.id);
    if (!row || !nbaOpenRow(row, [board.date], now) || !sameNbaAnalysisGame(row.game, task.game)
      || task.nbaQuery?.date !== board.date || task.nbaQuery.id !== row.game.sourceId
      || task.nbaQuery.observedAt !== row.observedAt || !task.nbaQuery.quoteFingerprint
      || board.observedAt !== row.observedAt || row.pageActivityAt !== row.nbaSourceUpdatedAt
      || !['DOCUMENT_LOAD','NBA_MARKET_CHANGE','NBA_QUOTE_RENDER'].includes(row.nbaSourceUpdateKind)
      || !(Date.parse(row.pageActivityAt) <= Date.parse(row.observedAt) && Date.parse(row.observedAt) <= now)) return null;
    remaining.delete(task.game.id);
    const saved = row.result;
    if (!saved) continue;
    if (saved.league !== 'NBA' || saved.date !== board.date || saved.gameId !== row.game.id
      || !sameNbaAnalysisGame(row.game, saved.game) || saved.persistence?.persisted !== true
      || saved.persistence.status !== 'saved' || saved.observedAt !== saved.source?.quoteObservedAt
      || !newerCapture(row, { observedAt: saved.observedAt, pageActivityAt: saved.source?.quotePageActivityAt })
      || !(Date.parse(row.pageActivityAt) > Math.max(Date.parse(saved.generatedAt), Date.parse(saved.observedAt)))) return null;
    replaced = true;
  }
  return replaced ? tasks : null;
}

function pause(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
    signal.addEventListener('abort', finish, { once: true });
  });
}

// Only the explicitly requested pregame slate is eligible. A new date, fixture,
// duplicate or started game can never inherit the pending click.
export async function waitForNbaReader(board, id, { signal, read, now = Date.now, delay = pause }) {
  const beganAt = now(), deadline = beganAt + WAIT_MS;
  if (signal.aborted) return { reason: '' };
  const availableNow = confirmedReplacement(board, id, beganAt);
  if (availableNow) return { board, tasks: availableNow };
  const selected = (board.rows || []).filter(row => (!id || row.game?.sourceId === id)
    && canAwaitReaderCapture(row, beganAt));
  const games = new Map(selected.map(row => [row.game.id, row]));
  if (games.size !== selected.length) return { reason: '賽程有重複場次，請重新讀取。' };
  for (let attempt = 0; games.size && attempt < Math.ceil(WAIT_MS / POLL_MS); attempt++) {
    const remaining = deadline - now();
    if (remaining <= 0 || signal.aborted) break;
    await delay(Math.min(POLL_MS, remaining), signal);
    if (signal.aborted || now() >= deadline) break;
    const current = await read(board.date, signal, Math.max(1, deadline - now()));
    if (signal.aborted || now() >= deadline) break;
    if (!current || current.date !== board.date || current.league !== 'NBA' || current.readOnly || current.scheduleStatus === 'unavailable')
      return { reason: '賽程或盤口無法核對，請重新讀取。' };
    const rows = current.rows.filter(row => {
      const original = games.get(row.game?.id)?.game;
      return original && row.game.league === 'NBA' && row.game.startTime === original.startTime
        && row.game.home?.id === original.home?.id && row.game.away?.id === original.away?.id
        && row.game.status === 'scheduled' && row.game.timeConfirmed === true && row.game.completed === false
        && Date.parse(row.game.startTime) > now();
    });
    if (!rows.length) return { reason: '所選場次的賽前分析已截止，或賽程已變更。' };
    if (new Set(rows.map(row => row.game.id)).size !== rows.length) return { reason: '盤口場次配對不唯一，請重新讀取。' };
    if (current.readerStatus !== 'fresh') continue;
    // A new server response is not necessarily a new Reader observation.
    // Discard a repeated or regressed observation, regardless of freshness.
    const updated = rows.filter(row => newerCapture(row, games.get(row.game.id)));
    if (!updated.length) continue;
    const freshRows = updated.filter(row => row.canAnalyze && row.quote?.marketStatus === 'open'
      && nbaReaderDisplayStatus({ status: current.readerStatus, observedAt: row.observedAt, pageActivityAt: row.pageActivityAt }, now()) === 'fresh');
    const available = new Map(freshRows.map(row => [row.game.id, row]));
    if (available.size !== freshRows.length) return { reason: '盤口場次配對不唯一，請重新讀取。' };
    const ready = current.tasks.filter(task => {
      const row = available.get(task?.game?.id);
      return row && task.nbaQuery?.date === board.date && task.nbaQuery?.id === row.game.sourceId
        && task.nbaQuery.observedAt === row.observedAt && task.game.startTime === row.game.startTime
        && task.game.away?.id === row.game.away?.id && task.game.home?.id === row.game.home?.id;
    });
    if (new Set(ready.map(task => task.game.id)).size !== ready.length) return { reason: '分析場次重複，請重新讀取。' };
    // Another device may already have analysed the new prices during this wait.
    const tasks = ready.filter(task => {
      const row = available.get(task.game.id);
      return !(row.result?.persistence?.persisted && Date.parse(row.result.generatedAt) >= beganAt
        && Date.parse(row.result.observedAt) === Date.parse(row.observedAt)
        && !staleHalfMargin('firstHalfRunline', row.result.marketAnalyses?.firstHalfRunline)
        && nbaResultQuoteCurrent(row, now()));
    });
    if (tasks.length) return { board: current, tasks };
    if (ready.length) return { reason: '已讀取這次新盤的分析結果。' };
    return { reason: 'Reader 已更新，目前所選場次沒有可分析的開放盤口。' };
  }
  return { reason: signal.aborted ? '' : '尚未收到新一批 NBA Reader 盤口，未使用舊盤重算。請在配對的 Reader 開啟 NBA 讓分＆大小盤，再按「立即同步一次」。' };
}
