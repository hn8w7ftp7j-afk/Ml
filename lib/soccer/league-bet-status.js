import { summarizeHighScoreBets } from '../league-bet-status.js';
import { buildSoccerRanking, soccerResultCurrent, selectSoccerMarketEntries, soccerEntryDirectionKey } from './ranking.js';
import { soccerRecordDirectionKey } from './manual-record.js';

// Keep the reminder and durable ledger on the same displayed date range.
// Omitting through preserves single-date callers and exact record identities.
export function soccerHighScoreCandidates(games, states, { league, date, through = date, now = Date.now(), analysisReady = true, coverageComplete = true, reminderReady = true } = {}) {
  if (!reminderReady) return { candidates: [], previousEntries: [], historyReady: false, analysisReady: false, partialAnalysis: false };
  const scoped = games.filter(game => game?.league === league && game.date >= date && game.date <= through);
  const upcoming = scoped.filter(game => game.status === 'scheduled' && Date.parse(game.startTime) > now);
  const waiting = !coverageComplete || upcoming.some(game => {
    const state = states[game.id];
    if (state?.status === 'error' && state.analysisStatus === 'INSUFFICIENT_DATA') return false;
    return state?.status !== 'done' || !soccerResultCurrent(game, state.data, now);
  });
  // A saved head can be complete for the archive even when its price has
  // expired. An unresolved read must never yield a league-wide all-bet badge.
  const historyReady = analysisReady && coverageComplete && upcoming.every(game => {
    const state = states[game.id], data = state?.data;
    if (state?.historicalPredictionReadFailed || state?.recoveryError) return false;
    if (state?.status === 'done') return data?.gameId === game.id && data.league === league && data.date === game.date;
    return state?.status === 'idle' && state.savedHeadScope === `${league}:${game.date}:${game.id}`;
  });
  const ranking = buildSoccerRanking(upcoming, states, { now, includePrevious: true });
  return { candidates: ranking.candidatePool, previousEntries: ranking.previousPool, historyReady,
    analysisReady: analysisReady && !waiting,
    partialAnalysis: analysisReady ? waiting : ranking.order.length > 0 };
}

export function summarizeSoccerHighScoreBets(candidates, { records = [], league, date, through = date, ledgerReady = false,
  analysisReady = true, partialAnalysis = false, previousEntries = [], historyReady = false, pending } = {}) {
  const inScope = entry => entry?.game?.league === league && entry.game.date >= date && entry.game.date <= through;
  const placed = records.filter(record => record.league === league && record.status === 'OPEN');
  const confirmed = new Set(placed.map(soccerRecordDirectionKey));
  const isRecorded = entry => confirmed.has(soccerEntryDirectionKey(entry));
  // A pending full-time receipt can still change the status of its half
  // even when the original full-time price has left the board.
  const receiptsReady = pool => ledgerReady && !(pending?.size && pool.some(entry=>
    pending.has(soccerEntryDirectionKey(entry)) || (entry.quote.period==='HT' && entry.quote.kind==='HANDICAP'
      && pending.has(soccerEntryDirectionKey(entry,'FT')))));
  const currentPool = candidates.filter(entry => entry?.candidate === true && inScope(entry));
  const scoped = selectSoccerMarketEntries(currentPool,placed,{includeRecorded:true});
  const scope = { league: String(league || '').toUpperCase(), date };
  if (!scoped.length && (analysisReady || partialAnalysis)) {
    const previousPool = previousEntries.filter(entry => entry?.candidate === false && entry.executable === false && inScope(entry));
    const previous = selectSoccerMarketEntries(previousPool,placed,{includeRecorded:true});
    if (previous.length) {
      const history = summarizeHighScoreBets(previous, { ledgerReady:receiptsReady(previousPool), isRecorded });
      if (history.state==='pending') return { ...scope, ...history, label: '上次高分下注待同步｜盤口待更新' };
      const complete = historyReady && history.unbet === 0;
      return { ...scope, ...history, state: complete ? 'historical_all_bet' : 'historical', partial: !historyReady,
        label: complete ? '上次高分已全下注｜盤口待更新'
          : `上次高分已下注 ${history.recorded}/${history.total}｜盤口待更新${historyReady ? '' : '｜其餘待核對'}` };
    }
  }
  const summary = summarizeHighScoreBets(scoped, { ledgerReady:receiptsReady(currentPool), isRecorded,
    analysisReady: analysisReady || (partialAnalysis && scoped.length > 0) });
  if (partialAnalysis && summary.state === 'all_bet') return { ...scope, ...summary, partial: true,
    state: 'partial_all_bet', label: '已分析高分已下注｜其餘待核對' };
  if (partialAnalysis && summary.state === 'unbet') return { ...scope, ...summary, partial: true,
    label: '有高分未下注｜其餘待核對' };
  return { ...scope, ...summary };
}
