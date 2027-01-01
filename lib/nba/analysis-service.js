import { favoriteSchedule, usesFavoriteReview } from './favorite-review.js';
import { nbaQuoteFingerprint } from './quote-fingerprint.js';
import { sameNbaAnalysisGame } from './analysis-job-display.js';
import { createHash } from 'node:crypto';
import { loadNbaData } from './data.js';
import { applyPointsModel, usesPointsModel } from './points-model.js';
import { loadPointsHistory } from './points-store.js';
import { validDate, sourceId, taipeiDate } from './identity.js';
import { loadNbaReaderSnapshot } from './reader-store.js';
import { nbaReaderPublicView } from './reader.js';
import { matchNbaReaderGame, nbaReaderDisplayStatus } from './reader-display.js';
import { analyzeNbaModel, NBA_ANALYSIS_MODEL_VERSION as NBA_ANALYSIS_VERSION } from './analysis-model.js';
import { defaultTraining } from './analysis-training.js';
import { nbaPreseasonReference } from './analysis-reference.js';
import { analyzeNbaPreseason } from './preseason-model.js';
import { analyzeNbaRegularMarkets, nbaRegularStressWarmup } from './regular-markets.js';
import { analyzeNbaOpening } from './opening-model.js';
import { analyzeNbaOpeningTotalsV6Released } from './opening-totals-v6-release.js';
import { mergeNbaOpeningTotals } from './opening-totals-integration.js';
import { saveNbaAnalysisCapture } from './analysis-journal.js';
import { loadNbaTrainingContext } from './training-service.js';
import { loadNbaPersonnelEvidence } from './personnel-service.js';
import { saveNbaPregame } from './pregame-store.js';

const issue = (code, message) => ({ code, message });
export function validNbaAnalysisQuery({ date, id, observedAt, quoteFingerprint }) {
  return validDate(date) && typeof id === 'string' && /^(?:nba:espn:game:)?[1-9]\d{0,11}$/.test(id)
    && typeof observedAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(observedAt)
    && Number.isFinite(Date.parse(observedAt)) && (quoteFingerprint == null || /^[a-f0-9]{64}$/.test(quoteFingerprint));
}

// Inputs come from the authenticated Reader store and validated NBA schedule.
// The client supplies identities only; it cannot supply scores or model inputs.
export async function loadNbaAnalysis(query, options = {}) {
  const clock = options.now ?? Date.now;
  const now = () => Number(typeof clock === 'function' ? clock() : clock);
  const gameId = `nba:espn:game:${sourceId(query.id, 'game')}`;
  const common = { league: 'NBA', modelVersion: NBA_ANALYSIS_VERSION, gameId, date: query.date,
    observedAt: query.observedAt, executable: false, probabilityEstimate: null,
    strictPregameReplay: false, promotionEligible: false };
  const blocked = (code, message) => ({ ...common, status: 'blocked', generatedAt: new Date(now()).toISOString(), issues: [issue(code, message)] });
  const [schedule, snapshot] = await Promise.all([
    (options.loadSchedule ?? loadNbaData)({ view: 'schedule', date: query.date }),
    (options.loadReader ?? loadNbaReaderSnapshot)(query.date),
  ]);
  if (!snapshot || snapshot.boardDate !== query.date || (snapshot.observedAt !== query.observedAt && !query.quoteFingerprint))
    return blocked('NBA_ANALYSIS_QUOTE_CHANGED', '盤口已更新或未同步；請重新讀取盤口後分析。');
  const board = nbaReaderPublicView(snapshot, { now: now(), boardDate: query.date });
  if (nbaReaderDisplayStatus(board, now()) !== 'fresh')
    return blocked('NBA_ANALYSIS_QUOTE_EXPIRED', '盤口已過期；請重新同步最新盤口。');
  if (schedule?.league !== 'NBA' || schedule?.status !== 'ready' || schedule?.qa?.status === 'BLOCK'
    || schedule.sources?.some(source => source.status === 'stale' || source.status === 'unavailable' && !source.recoveredBy))
    return blocked('NBA_ANALYSIS_SCHEDULE_UNVERIFIED', '賽程來源尚未完成核對，暫不分析。');
  const matches = snapshot.games.map(row => ({ row, match: matchNbaReaderGame(row, schedule) }))
    .filter(item => item.match.status === 'matched' && item.match.game?.id === gameId);
  if (matches.length !== 1) return blocked('NBA_ANALYSIS_GAME_UNVERIFIED', '此盤口無法唯一配對場次、主客隊與開賽時間。');
  const { row, match: { game } } = matches[0];
  if (options.expectedGame && !sameNbaAnalysisGame(game, options.expectedGame))
    return blocked('NBA_ANALYSIS_GAME_UNVERIFIED', '分析期間賽程或對戰組合已變動，請重新核對。');
  if (query.quoteFingerprint && nbaQuoteFingerprint(row) !== query.quoteFingerprint)
    return blocked('NBA_ANALYSIS_QUOTE_CHANGED', '此場盤口已變更，請重新讀取後分析。');
  const start = Date.parse(game.startTime || '');
  if (game.status !== 'scheduled' || game.completed || game.timeConfirmed !== true || !Number.isFinite(start) || start <= now())
    return blocked('NBA_ANALYSIS_GAME_STARTED', '此場已開賽、完賽或開賽時間未確認；不提供賽前分析。');
  if (row.marketStatus !== 'open' || !(options.analyzeModel ? row.fullTotal : ['fullTotal', 'fullRunline', 'firstHalfTotal', 'firstHalfRunline'].some(key => row[key])))
    return blocked('NBA_ANALYSIS_TOTAL_UNAVAILABLE', '可分析盤口尚未開盤、已鎖盘或雙邊水位不完整。');
  const injected = options.analyzeModel || options.trainingData || options.halfTraining || options.preseasonTrainingData;
  const [context, personnel] = await Promise.all([
    injected ? Promise.resolve({ status: 'injected_server_test_context' }) : (options.loadTraining ?? loadNbaTrainingContext)(game, { now }),
    options.loadPersonnel ? options.loadPersonnel(game, { now }) : options.loadSchedule ? Promise.resolve(null)
      : loadNbaPersonnelEvidence(game, { now, saveSnapshot: saveNbaPregame }),
  ]);
  if (['unavailable', 'blocked'].includes(context.status)) {
    const problem = context.issue ?? context.issues?.[0] ?? issue('NBA_LIVE_TRAINING_BLOCKED', '歷史資料有衝突，暫不產生預測。');
    return blocked(problem.code, problem.message);
  }
  const trainingData = options.trainingData ?? context.trainingData ?? defaultTraining;
  const halfTraining = options.halfTraining ?? context.halfTraining;
  const preseasonTrainingData = options.preseasonTrainingData ?? context.preseasonTrainingData;
  let result;
  if (game.seasonType === 'preseason' && !options.analyzeModel) {
    result = analyzeNbaPreseason(game, row, { ...(preseasonTrainingData ? { trainingData: preseasonTrainingData } : {}), regularHistory: trainingData.history });
  } else if (options.analyzeModel) result = options.analyzeModel(game, row.fullTotal);
  else {
    result = analyzeNbaRegularMarkets(game, row, { trainingData, ...(halfTraining ? {halfTraining} : {}) });
    // Only bridge the documented same-season warmup gap. Source failures,
    // identity conflicts and unsupported contracts must never trigger fallback.
    const stressWarmup = nbaRegularStressWarmup(result, game, trainingData.history);
    const warmup = stressWarmup || result.status === 'insufficient' && result.issues?.some(i=>i.code==='NBA_MODEL_SAME_SEASON_HISTORY_INSUFFICIENT');
    if (!injected && game.seasonType === 'regular' && warmup) {
      let opening = analyzeNbaOpening(game, row, { regularHistory: trainingData.history, halfHistory: halfTraining?.history || [] });
      // This server-only opt-out preserves legacy fixtures. No request query
      // accepts model selection, predictions, validation evidence or scores.
      if(opening.openingAnalysis&&opening.status!=='blocked'&&options.analyzeOpeningTotals!==null) {
        const totals=await (options.analyzeOpeningTotals??analyzeNbaOpeningTotalsV6Released)(game,row,
          {regularHistory:trainingData.history,halfHistory:halfTraining?.history||[]});
        opening=mergeNbaOpeningTotals(opening,totals,game);
      }
      const diagnosticOnly = opening.status === 'insufficient' && opening.openingAnalysis && opening.marketAnalyses
        && opening.issues?.some(i => i.code === 'NBA_OPENING_NO_VALIDATED_QUOTE');
      if (opening.status === 'ready' || opening.status === 'blocked' || diagnosticOnly) {
        result = opening;
        if(stressWarmup) result={...result,issues:[...(result.issues||[]),issue('NBA_REGULAR_STRESS_WARMUP',
          '本季誤差已足夠估計比分，但三個 30 天壓力區間尚未齊全；沿用已驗證的跨季開季模型，未降低 R／S 樣本門檻。')]};
      } else if (opening.status === 'insufficient') {
        // Keep the regular model's measured W and per-side block evidence.
        // The second model's own reason for abstaining must survive capture
        // and restoration, even when it cannot return any market analyses.
        result = { ...result, issues: [...(result.issues || []), ...(opening.issues || [])] };
      }
    }
  }
  if (usesPointsModel(result,game,snapshot.observedAt)) {
    const observedAt=snapshot.observedAt;
    if(taipeiDate(query.observedAt)!==taipeiDate(observedAt))
      return blocked('NBA_ANALYSIS_QUOTE_CHANGED','已跨過台北日期，請重新讀取盤口後分析。');
    const history=await (options.loadPointsHistory??loadPointsHistory)({game,quotes:row,observedAt,day:taipeiDate(observedAt),now:now()});
    result=applyPointsModel(result,{game,observedAt,history});
  }
  const reference = result.status === 'insufficient' ? nbaPreseasonReference(game, trainingData.history) : null;
  const latestSnapshot = await (options.loadReader ?? loadNbaReaderSnapshot)(query.date);
  const latestRows = latestSnapshot?.games?.filter(value => value.captureKey === row.captureKey && value.away?.id === row.away?.id && value.home?.id === row.home?.id) || [];
  const unchanged = query.quoteFingerprint ? latestRows.length === 1 && nbaQuoteFingerprint(latestRows[0]) === nbaQuoteFingerprint(row)
    : latestSnapshot?.observedAt === snapshot.observedAt && latestSnapshot?.clientPayloadHash === snapshot.clientPayloadHash;
  if (!latestSnapshot || latestSnapshot.boardDate !== query.date || !unchanged
    || result.pointsVersion && (!Number.isFinite(Date.parse(latestSnapshot.observedAt))
      || taipeiDate(latestSnapshot.observedAt)!==taipeiDate(snapshot.observedAt)))
    return blocked('NBA_ANALYSIS_QUOTE_CHANGED', '分析期間此場盤口已更新，請重新讀取最新盤口。');
  // Recheck current trusted source activity; an unchanged heartbeat is safe, a stale/locked contract is not.
  if (start <= now() || nbaReaderDisplayStatus(nbaReaderPublicView(latestSnapshot, { now: now() }), now()) !== 'fresh')
    return blocked('NBA_ANALYSIS_EXPIRED_DURING_REQUEST', '分析期間比賽已開賽或盤口過期，請重新核對。');
  const quoteHash = createHash('sha256').update(JSON.stringify({ captureKey: row.captureKey, observedAt: snapshot.observedAt, quotes: result.quotes || { fullTotal: row.fullTotal } })).digest('hex');
  const analysis = { ...result, ...common, modelVersion: result.modelVersion || common.modelVersion, ...(reference ? { status: 'reference', referencePrediction: reference } : {}), game, generatedAt: new Date(now()).toISOString(), captureKey: row.captureKey, quoteHash,
    ...(usesFavoriteReview(game) ? { favoriteSchedule: favoriteSchedule(game, trainingData.history) } : {}),
    trainingPipeline: context.provenance ?? { status: context.status }, personnelEvidence: personnel,
    source: { schedule: schedule.sources?.map(({ url, hash, fetchedAt }) => ({ url, hash, fetchedAt })) ?? [],
      quoteObservedAt: snapshot.observedAt, quotePageActivityAt: snapshot.pageActivityAt },
    quote: { ...row.fullTotal, period: 'full', market: 'total' },
    scope: result.openingAnalysis ? result.status === 'ready' ? 'NBA_validated_regular_cross_season_markets' : 'NBA_regular_cross_season_market_diagnostics' : result.modelVersion === 'nba-regular-four-market-v1' ? 'NBA_same_season_full_and_half_markets' : result.preseasonAnalysis ? 'NBA_preseason_full_and_half_markets' : 'NBA_full_game_total_only', unsupportedMarkets: result.openingAnalysis || result.modelVersion === 'nba-regular-four-market-v1' || result.preseasonAnalysis ? [] : ['fullRunline', 'firstHalfRunline', 'firstHalfTotal'] };
  if (analysis.status === 'ready') {
    try { analysis.persistence = await (options.saveCapture ?? saveNbaAnalysisCapture)(analysis); }
    catch { analysis.persistence = { persisted: false, status: 'unavailable' }; }
  }
  return analysis;
}
