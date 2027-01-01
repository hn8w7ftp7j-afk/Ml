import { reviewNbaFavorite } from './favorite-review.js';
import { buildBetOrderEntries, groupBetOrderEntries } from '../bet-order.js';
import { nbaMarketScore, nbaMissingScoreReason } from './market-score.js';
import { nbaMarketDisplayState, nbaPreviousRecord } from './market-display-state.js';
import { staleNbaSpreadKey, nbaAnalysisMatchesGame, nbaResultQuoteCurrent, validPreseasonResult, validRegularResult, validOpeningResult, isNbaOpeningModelVersion } from './analysis-job-display.js';
export const NBA_RANK_MARKETS = [
  ['fullTotal', '全場大小'], ['fullRunline', '全場讓分'],
  ['firstHalfTotal', '上半大小'], ['firstHalfRunline', '上半讓分'],
];

// Only the NBA candidate list and reminders restrict this direction. The
// original analysis, forward evidence and manually reported bets stay intact.
export function isNbaObservationOnly(marketKey, side) {
  return marketKey === 'firstHalfTotal' && side === 'over';
}

// Retain both sides and use the shared S formula only with verified NBA W/R inputs.
export function buildNbaShadowRanking(rows, date, now = Date.now(), marketFilter = 'all') {
  return buildRanking(rows, date, now, marketFilter, 'current');
}

// Keep accepted pregame results visible without treating their old prices as current.
export function buildNbaPreviousRanking(rows, date, now = Date.now(), marketFilter = 'all') {
  const currentIds = new Set(rows.filter(row => nbaResultQuoteCurrent(row, now)).map(row => row.game?.id));
  const analysis = buildRanking(rows, date, now, marketFilter, 'previous');
  const entries = analysis.entries.filter(entry => entry.requiresReanalysis || !currentIds.has(entry.game.id))
    .map(entry => ({ ...entry, previousAnalysis: true }));
  return { entries, gameCount: new Set(entries.map(entry => entry.game.id)).size };
}

// Reminders use the last accepted analysis, including when Reader expires.
// The current ranking and analysis tasks still require fresh quotes.
export function buildNbaBetReminder(rows, date, now = Date.now()) {
  const current = buildNbaShadowRanking(rows, date, now);
  // A moved price remains visible in the separate history section. Never
  // count that old score as an open opportunity on the combined board.
  const analysis = Array.isArray(date) ? current : buildRanking(rows, date, now, 'all', 'reminder');
  return {
    candidates: buildNbaShadowOrder(analysis.entries).flatMap(group => group.entries),
    analysisGameCount: analysis.currentGames,
    quotesCurrent: analysis.currentGames > 0 && current.currentGames === analysis.currentGames,
  };
}

function buildRanking(rows, scope, now, marketFilter, mode) {
  const includePrevious = mode !== 'current';
  const entries = [], seen = new Set();
  let currentGames = 0, outdatedGames = 0, pendingGames = 0;
  for (const row of rows) {
    const game = row?.game, result = row?.result;
    if (game?.league !== 'NBA' || !/^nba:espn:game:[1-9]\d+$/.test(game.id || '') || seen.has(game.id)) continue;
    const date = Array.isArray(scope) ? game.taipeiDate : scope;
    if (Array.isArray(scope) && (!date || !scope.includes(date))) continue;
    seen.add(game.id);
    if (result?.status !== 'ready' || result.league !== 'NBA' || result.gameId !== game.id || result.date !== date
      || result.executable !== false || !nbaAnalysisMatchesGame(game, result)) { pendingGames++; continue; }
    const preseason = result.modelVersion === 'nba-preseason-history-ridge-v1';
    const regular = result.modelVersion === 'nba-regular-four-market-v1';
    const opening = isNbaOpeningModelVersion(result.modelVersion);
    if (opening ? !validOpeningResult(result,date) : regular ? !validRegularResult(result,date) : preseason ? !validPreseasonResult(result, date) : result.modelVersion !== 'nba-total-pace-rest-v1') { pendingGames++; continue; }
    if (includePrevious ? !(Date.parse(game.startTime) > now) || game.completed === true || game.status && game.status !== 'scheduled'
      : !nbaResultQuoteCurrent(row, now)) { outdatedGames++; continue; }
    // A saved spread using an earlier rule remains readable even if its price still matches.
    // Keep the rest of that capture current, including its other three markets.
    const oldSpread = staleNbaSpreadKey(result);
    if (oldSpread && mode !== 'previous' && (marketFilter === oldSpread
      || !NBA_RANK_MARKETS.some(([key]) => key !== oldSpread && result.marketAnalyses[key]?.status === 'ready'))) {
      pendingGames++;
      continue;
    }
    currentGames++;
    const previousRecord = mode === 'previous' ? nbaPreviousRecord(row, now) : null;
    for (const [key, label] of NBA_RANK_MARKETS) {
      if (marketFilter !== 'all' && marketFilter !== key) continue;
      const total = key.endsWith('Total');
      const market = preseason || regular || opening ? result.marketAnalyses[key] : key === 'fullTotal' ? {
        status: 'ready', quote: result.quote, sides: { over: { expectedNet: result.assessment?.positiveExpectedNet }, under: { expectedNet: result.assessment?.negativeExpectedNet } }, samples: result.assessment?.distributionSamples,
      } : null;
      if (market?.status !== 'ready') continue;
      const requiresReanalysis = key === oldSpread;
      if (requiresReanalysis && mode !== 'previous') continue;
      const analysisRevision = includePrevious ? previousRecord?.analysisRevision : nbaMarketDisplayState(row, key, now).analysisRevision;
      for (const side of total ? ['over', 'under'] : ['away', 'home']) {
        const estimate = market.sides?.[side], quote = market.quote;
        const water = total ? quote?.[side === 'over' ? 'overWater' : 'underWater'] : quote?.[`${side}Water`];
        if (!Number.isFinite(estimate?.expectedNet) || !Number.isFinite(water)) continue;
        const scoring = nbaMarketScore(estimate);
        const favoriteSchedule = row.favoriteSchedule ?? result.favoriteSchedule;
        const favoriteReview = reviewNbaFavorite(game, key, side, quote, favoriteSchedule);
        entries.push({ stableKey: `${game.id}:${key}:${side}`, game, marketKey: key, market: label, side, analysisRevision,
          ...(mode === 'previous' ? { canRecordPrevious: !!previousRecord } : {}),
          ...(requiresReanalysis ? { requiresReanalysis: true } : {}),
          ...(favoriteReview ? { favoriteReview, favoriteSchedule } : {}),
          observationOnly: isNbaObservationOnly(key, side) || !!favoriteReview?.observationOnly,
          role: total ? side === 'over' ? '大分' : '小分' : side === quote.lineSide ? '讓分' : '受讓',
          line: quote.line, lineSide: total ? null : quote.lineSide, water, expectedNet: estimate.expectedNet,
          winProbability: Number.isFinite(estimate.winProbability) ? estimate.winProbability : null,
          pushProbability: Number.isFinite(estimate.pushProbability) ? estimate.pushProbability : null,
          score: scoring?.score ?? null, scoreUnavailableReason: scoring ? null : nbaMissingScoreReason(estimate, result),
          robustExpectedNet: scoring ? estimate.robustExpectedNet : null,
          samples: market.samples, observedAt: includePrevious ? result.source?.quoteObservedAt || result.observedAt : row.observedAt, modelVersion: result.modelVersion });
      }
    }
  }
  entries.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || b.expectedNet - a.expectedNet || (b.robustExpectedNet ?? -Infinity) - (a.robustExpectedNet ?? -Infinity)
    || Date.parse(a.game.startTime) - Date.parse(b.game.startTime) || a.stableKey.localeCompare(b.stableKey));
  return { entries, currentGames, outdatedGames, pendingGames };
}

export function buildNbaShadowOrder(entries) {
  // Recheck the market identity for restored entries from earlier versions.
  const adapted = entries.filter(entry => !entry.requiresReanalysis && !entry.observationOnly
    && !isNbaObservationOnly(entry.marketKey, entry.side)
    && !reviewNbaFavorite(entry.game, entry.marketKey, entry.side, entry, entry.favoriteSchedule)?.observationOnly
    && (!isNbaOpeningModelVersion(entry.modelVersion) || entry.score >= 7.2)).map(entry => ({ ...entry,
    weightedEV: entry.expectedNet,
    robustEV: entry.robustExpectedNet,
    item: { game: { league: 'NBA', gamePk: entry.game.id, gameDate: entry.game.startTime } },
    matchup: `${entry.game.away?.name || ''} @ ${entry.game.home?.name || ''}`,
    pick: `${entry.side}:${entry.stableKey}`,
  }));
  return groupBetOrderEntries(buildBetOrderEntries(adapted));
}
