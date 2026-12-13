import { nbaReaderDisplayStatus } from './reader-display.js';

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

// Display only. Never fills quotes, estimates, scores, or candidate eligibility.
export function nbaMarketDisplayState(row, key, now = Date.now()) {
  const quote = row.quote?.[key], analysis = row.result?.marketAnalyses?.[key];
  // Earlier totals-only analyses stored their price directly on the result.
  const legacy = !row.result?.marketAnalyses && key === 'fullTotal' && row.result?.status === 'ready';
  const analyzed = analysis?.status === 'ready' ? analysis.quote : legacy ? row.result.quote : null;
  if (!quote) return { analyzed, matches: false, label: '盤口待同步', message: '尚未收到此市場的有效盤口；不代表莊家尚未開盤。' };
  const fields = key.endsWith('Total') ? ['line', 'overWater', 'underWater'] : ['line', 'lineSide', 'homeWater', 'awayWater'];
  const matches = !!analyzed && fields.every(field => quote[field] === analyzed[field]);
  if (matches) return { analyzed, matches, label: '已分析', message: '', analysisRevision: savedAnalysisRevision(row) };
  // Keep archived values in their own disclosure when the live quote differs.
  // Show the reason a new price cannot be analysed before suggesting a retry.
  const unavailable = (label, message) => ({ analyzed, matches: false, label, message });
  if (row.game?.completed || Date.parse(row.game?.startTime) <= now)
    return unavailable('賽前分析已截止', '此場已到開賽時間，這個盤口沒有對應的賽前評分。');
  if (row.reason === 'Reader 盤口已過期，請重新同步' || row.observedAt && nbaReaderDisplayStatus({
    status: 'fresh', observedAt: row.observedAt, pageActivityAt: row.pageActivityAt,
  }, now) === 'stale') return unavailable('盤口已過期', '這是上次保存的盤口，請等 Reader 傳入最新盤口。');
  if (row.canAnalyze === false && row.reason) return unavailable('暫無法分析', row.reason);
  if (analyzed) return unavailable('待重新分析', 'Reader 盤口已更新，請重新分析以取得新盤評分。');
  if (analysis?.status === 'insufficient') return { label: '待驗證', message: analysis.reason || '此市場驗證尚未通過。' };
  if (analysis?.status === 'blocked') return { label: '核對未通過', message: analysis.reason || '此市場資料尚未通過核對。' };
  if (['failed', 'blocked', 'insufficient'].includes(row.jobState) && (row.jobError || row.result?.issues?.[0]?.message))
    return unavailable('分析未完成', row.jobError || row.result.issues[0].message);
  if (row.jobState === 'queued' || row.jobState === 'running')
    return unavailable(row.jobState === 'queued' ? '排隊中' : '分析中', '');
  return { label: '待補分析', message: '此市場已有盤口，但尚無對應分析；請按「分析全部 NBA」或本場分析按鈕補齊。' };
}
