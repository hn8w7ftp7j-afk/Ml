import { reviewNbaFavorite } from './favorite-review.js';
import { staleNbaSpreadKey, nbaAnalysisMatchesGame, nbaAnalysisReadFresh } from './analysis-job-display.js';

// The pointer belongs to the displayed, persisted analysis. It is never a
// client assertion about a score. The server must verify the original capture.
function savedAnalysisRevision({ game, result, readOnly, scheduleVerified }) {
  if (readOnly || scheduleVerified === false || result?.status !== 'ready' || result.league !== 'NBA'
    || game?.league !== 'NBA' || game.id !== result.gameId || game.taipeiDate !== result.date
    || result.game?.league !== 'NBA' || result.game.id !== game.id || result.game.startTime !== game.startTime
    || result.game.home?.id !== game.home?.id || result.game.away?.id !== game.away?.id) return undefined;
  const receipt = result.persistence;
  return receipt?.persisted === true && receipt.status === 'saved' ? receipt.revision : undefined;
}

// A saved quote can describe a bet the user already placed. Its age only
// disqualifies it from live analysis. Keep the original event and price.
export function nbaPreviousRecord(row, now) {
  const { game, result } = row;
  if (row.readOnly || row.scheduleVerified === false || game?.league !== 'NBA'
    || game.status !== 'scheduled' || !game.timeConfirmed || game.completed || !(Date.parse(game.startTime) > now)
    || !/^nba:espn:game:[1-9]\d{0,14}$/.test(game.id) || !game.away?.id || !game.home?.id || game.home.id === game.away.id
    || result?.status !== 'ready' || result.league !== 'NBA' || result.gameId !== game.id
    || !game.taipeiDate || result.date !== game.taipeiDate || !nbaAnalysisMatchesGame(game, result)) return null;
  return { previousAnalysis: true, analysisRevision: savedAnalysisRevision(row) };
}

// Display only. Never fills quotes, estimates, scores, or candidate eligibility.
export function nbaMarketDisplayState(row, key, now = Date.now()) {
  const state = displayState(row, key, now);
  if (key !== 'fullRunline') return state;
  const schedule = row.favoriteSchedule ?? row.result?.favoriteSchedule;
  const review = quote => reviewNbaFavorite(row.game, key, quote?.lineSide, quote, schedule);
  const current = review(row.quote?.[key]), previous = review(state.analyzed);
  return current || previous ? { ...state, currentReview: current, previousReview: previous } : state;
}

function displayState(row, key, now) {
  const quote = row.quote?.[key], analysis = row.result?.marketAnalyses?.[key];
  if (row.result && !nbaAnalysisMatchesGame(row.game, row.result))
    return { matches: false, label: '待重新分析', message: '賽程或對戰組合已變更，請重新分析。' };
  // Earlier totals-only analyses stored their price directly on the result.
  const legacy = !row.result?.marketAnalyses && key === 'fullTotal' && row.result?.status === 'ready';
  const analyzed = analysis?.status === 'ready' ? analysis.quote : legacy ? row.result.quote : null;
  if (!quote) return { analyzed, previousRecord: analyzed ? nbaPreviousRecord(row, now) : null, matches: false, label: '盤口待同步', message: '尚未收到此市場的有效盤口；不代表莊家尚未開盤。' };
  const fields = key.endsWith('Total') ? ['line', 'overWater', 'underWater'] : ['line', 'lineSide', 'homeWater', 'awayWater'];
  const matches = !!analyzed && fields.every(field => quote[field] === analyzed[field]);
  // Keep archived values in their own disclosure when the live quote differs.
  // Show the reason a new price cannot be analysed before suggesting a retry.
  const unavailable = (label, message) => ({ analyzed, matches: false, label, message });
  if (row.game?.completed || Date.parse(row.game?.startTime) <= now)
    return unavailable('賽前分析已截止', '此場已到開賽時間，賽前分析已截止。');
  if (row.readerUpdateRequired) return unavailable('來源待確認', '請更新 Reader 後重新同步盤口。');
  if (row.reason === 'Reader 盤口已過期，請重新同步' || row.observedAt && !nbaAnalysisReadFresh(row, now))
    return unavailable('盤口已過期', '這是上次保存的盤口，請等 Reader 傳入最新盤口。');
  if (row.canAnalyze === false && (row.reason || analyzed)) return unavailable('暫無法分析', row.reason || '目前盤口尚未核對。');
  if (matches && ['failed', 'blocked', 'insufficient'].includes(row.jobState))
    return unavailable('分析未完成', row.jobError || '最新分析未完成，先前評分僅供查閱。');
  if (matches && key === staleNbaSpreadKey(row.result))
    return { ...unavailable('待補分析', key === 'fullRunline' ? '全場讓分已更新延長賽計算，請重新分析。舊評分僅供查閱。' : '上半讓分模型已更新，請重新分析。舊評分僅供查閱。'), previousRecord: nbaPreviousRecord(row, now) };
  if (matches) return { analyzed, matches, label: '已分析', message: '', analysisRevision: savedAnalysisRevision(row) };
  if (analyzed) return unavailable('待重新分析', 'Reader 盤口已更新，請重新分析以取得新盤評分。');
  if (analysis?.status === 'insufficient') return { label: '待驗證', message: analysis.reason || '此市場驗證尚未通過。' };
  if (analysis?.status === 'blocked') return { label: '核對未通過', message: analysis.reason || '此市場資料尚未通過核對。' };
  if (['failed', 'blocked', 'insufficient'].includes(row.jobState) && (row.jobError || row.result?.issues?.[0]?.message))
    return unavailable('分析未完成', row.jobError || row.result.issues[0].message);
  if (row.jobState === 'queued' || row.jobState === 'running')
    return unavailable(row.jobState === 'queued' ? '排隊中' : '分析中', '');
  return { label: '待補分析', message: '此市場已有盤口，但尚無對應分析；請按「分析全部 NBA」或本場分析按鈕補齊。' };
}
