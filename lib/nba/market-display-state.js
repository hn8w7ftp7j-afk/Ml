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
export function nbaMarketDisplayState(row, key) {
  const quote = row.quote?.[key], analysis = row.result?.marketAnalyses?.[key];
  // Earlier totals-only analyses stored their price directly on the result.
  const legacy = !row.result?.marketAnalyses && key === 'fullTotal' && row.result?.status === 'ready';
  const analyzed = analysis?.status === 'ready' ? analysis.quote : legacy ? row.result.quote : null;
  if (!quote) return { analyzed, matches: false, label: '盤口待同步', message: '尚未收到此市場的有效盤口；不代表莊家尚未開盤。' };
  const fields = key.endsWith('Total') ? ['line', 'overWater', 'underWater'] : ['line', 'lineSide', 'homeWater', 'awayWater'];
  const matches = !!analyzed && fields.every(field => quote[field] === analyzed[field]);
  if (analyzed) return matches
    ? { analyzed, matches, label: '已分析', message: '', analysisRevision: savedAnalysisRevision(row) }
    : { analyzed, matches, label: '待重新分析', message: 'Reader 盤口已更新，請重新分析以取得新盤評分。' };
  if (analysis?.status === 'insufficient') return { label: '待驗證', message: analysis.reason || '此市場驗證尚未通過。' };
  if (analysis?.status === 'blocked') return { label: '核對未通過', message: analysis.reason || '此市場資料尚未通過核對。' };
  return { label: '待補分析', message: '此市場已有盤口，但尚無對應分析；請按「分析全部 NBA」或本場分析按鈕補齊。' };
}
