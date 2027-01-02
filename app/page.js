'use client';
import { useOpenBoards, OpenBoardProgress } from './use-open-boards.js';
import { useOpenBaseball } from './use-open-baseball.js';
import { leagueAnalysisReminderReady, summarizeBaseballHighScoreBets } from '../lib/league-bet-status.js';
import LeagueBetBadge from './league-bet-badge.js';
import AllLeagueProgress from './all-league-progress.js';
import { createJobStatusReader } from '../lib/job-status-reader.js';
import { reconcileInactiveIndependentRuns } from '../lib/independent-analysis-status.js';
import { backgroundStartWasDefinitivelyRejected, createBackgroundStartRequestJournal } from '../lib/background-start-request-journal.js';
import { applyAnalysisJobProgress } from '../lib/analysis-job-progress.js';
import { validateCompletedGamesWithReader } from '../lib/completed-game-reader-validation.js';
import AnalysisNotificationControl from './analysis-notification-control.js';
import { readerWaitingDisplay } from '../lib/reader-waiting-display.js';
import { materializeAllLeagueResult } from '../lib/all-league-result-board.js';
import { splitEvidenceNote, bullpenUsageText, inningsEvidenceView, featureTimeText, savedLeagueLimitations, assignmentEvidenceView, measurementEvidenceView, personnelAssignmentSummary, personnelNames, lineupOrderText, bullpenRosterView, sourceLineageView, umpireEvidenceView } from '../lib/personnel-evidence-display.js';
import { referenceGameMap } from '../lib/reference-acquisition-evidence.js';
import { runExplanationDisplay, externalVerificationExplanation, sourceStatusLabel, bullpenEvidenceDisplay, lineupCoverageDisplay } from '../lib/mlb-diagnostic-display-v1.js';
import { evidenceJSON, settlementEvidence, replayEvidenceView } from '../lib/analysis-evidence-export-v2.js';

import { analysisDisplayGame, analysisGameIdentity, sameAnalysisGame } from '../lib/analysis-game-identity-v1.js';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { QUALITY_GROUPS, qualityGroupForBet, savedVersionForBet } from '../lib/performance-evidence-v1.js';
import { APP_VERSION } from '../lib/app-version.js';
import { moneyText } from '../lib/money-display.js';
import { loadBetAttemptJournal, saveBetAttemptJournal } from '../lib/bet-attempt-journal.js';
import { analysisStarterDisplay } from '../lib/analysis-starter-display.js';
import { personnelFreshnessView, personnelScheduleObservation, PERSONNEL_SCHEDULE_POLL_MS } from '../lib/personnel-freshness-view.js';
import { analysisSourceStatusDisplay } from '../lib/npb-identity-display.js';
import { currentWrWarnings, wrGapExceedsReference } from '../lib/wr-gap-warning.js';
import { rankingWarningPresentation, rankingStatusText } from '../lib/ranking-display.js';
import { nbaLeagueIndicator } from '../lib/nba/league-indicator.js';
import NbaMainWorkspace from './nba/main-workspace.js';
import { NbaBetAnalysisEvidence, NbaGivingScoreBreakdown } from './nba/bet-analysis-evidence.js';
import dynamic from 'next/dynamic';
import { MAIN_SOCCER_LEAGUES, mainSportHref, mainSportSelection } from '../lib/main-sport-navigation.js';
import { loadNbaUpcomingBoard } from '../lib/nba/analysis-ui-policy.js';
import { ACTIVE_ANALYSIS_LEAGUE_IDS as ANALYSIS_LEAGUE_IDS, analysisLeagueIdsForRun, isSoccerAnalysisLeague } from '../lib/analysis-leagues.js';
import { nhlAnalysisResultHref } from '../lib/nhl/analysis-link.js';
import { soccerAnalysisResultHref } from '../lib/soccer/analysis-link.js';
import { validSoccerDate } from '../lib/soccer/contracts.js';
import GameAnalysisCopy from './game-analysis-copy.js';
import Link from 'next/link';
import { MARKET_ORDER, breakEvenProbability, hasActualWater } from '../lib/markets.js';
import {
  betIdentity,
  betDisplayMatches,
  betPositionIdentity,
  betPriceMatches,
} from '../lib/bet-ledger.js';
import { compareBetPrice } from '../lib/bet-price-comparison.js';
import {
  cloudBetMutationOutcomeUncertain,
  confirmCloudBetMutation,
  findConfirmedRecordedBet,
  requireCancelledBet,
  requireCloudLedgerResponse,
} from '../lib/cloud-ledger-receipt.js';
import { priceComparisonLabel, verifiedClosingPriceForBet } from '../lib/bet-price-feed.js';
import { summarizeOriginalBetPricesAsync } from '../lib/bet-price-summary.js';
import { BET_PERIODS, FULL_TOTAL_STAT_FILTERS, fullTotalStatDirection, FIRST5_TOTAL_STAT_FILTERS, matchesBetStatMarket, betStatMarketLabel, first5TotalStatDirection, summarizeBetPeriod, hasUnverifiedFirst5Settlement, summarizeBetLedger } from '../lib/bet-stats.js';
import { RUNLINE_STAT_GROUPS, runlineStatRole } from '../lib/bet-stats.js';
import {
  SCORE_BUCKETS,
  SCORE_PERFORMANCE_MARKETS,
  buildScorePerformanceReport,
  filterScorePerformanceDetails,
  scorePerformanceScoreForBet,
  scorePerformanceSampleLabel,
} from '../lib/score-performance.js';
import { teamNameZh, translateTeamText } from '../lib/i18n.js';
import { LEAGUE_IDS, leagueConfig, normalizeLeagueId } from '../lib/leagues.js';
import {
  advanceUnchangedReaderGame,
  bindVerifiedReaderContractsForItem,
  coreSnapshotReusable,
  finalizeReaderBoardAtStart,
  gameIsPrestartNow,
  liveReaderHashMatches,
  mergeReaderStatusHighWater,
  readerCaptureForBet,
  readerPitMatchesGameRevision,
  readerCoverageCounts,
  readerHashKey,
  readerAnalysisNeedsRevalidation,
  readerTaskGameRevisionIsStale,
  sameReaderGameMarkets,
  shouldAcceptReaderStatus,
  shouldAcknowledgeReaderHash,
  touchReaderHeartbeat,
} from '../lib/client-analysis-state.js';
import { assessCoreSnapshotFreshnessV109 } from '../lib/analysis-refresh-policy-v109.js';
import { BET_ORDER_MIN_SCORE, buildBetOrderEntries, groupBetOrderEntries } from '../lib/bet-order.js';
import { marketResearchRestriction, isResearchOnlyMarket } from '../lib/market-research-policy.js';
import {
  analysisBoardCacheKey,
  createAnalysisBoardCacheEntry,
  restoreAnalysisBoardCache,
  upsertAnalysisBoardCache,
} from '../lib/analysis-board-cache-v1.js';
import {
  ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY,
  analysisItemMatchesScope,
  completedReceiptGameMatches,
  createCompletedAnalysisReceipt,
  findMissingCompletedAnalysisReceipt,
  upsertCompletedAnalysisReceipt,
} from '../lib/analysis-completed-receipt-v1.js';
import { isHistoricalIdentityConflict, reconcileOfficialBoardIdentity } from '../lib/official-board-identity-v1195.js';
import {
  analysisDisplayRowsForCard,
  analysisHasCalculatedDirections,
  analysisIsUnopenedOnly,
  readerEvidenceIsOlder,
  readerMarketsLoseCalculatedCoverage,
  readerResultIsStale,
  shouldPreserveCalculatedAnalysis,
} from '../lib/analysis-display-state-v116.js';
import {
  CLOUD_LEDGER_VISIBLE_REFRESH_MS,
  cloudLedgerAutomaticRefreshAllowed,
  cloudLedgerRetryDelay,
} from '../lib/cloud-ledger-sync-policy.js';
import { loadCompactCloudLedger, mergeKnownLedgerRecords } from '../lib/compact-cloud-ledger-client.js';
import { readLedgerAfterSettlement } from '../lib/ledger-settlement-refresh.js';
import { useSoccerPerformanceLedger } from './use-soccer-performance-ledger.js';
import { PERFORMANCE_LEAGUE_IDS, performanceLeagueId, performanceLeagueConfig, isNbaPerformanceBet, isSoccerPerformanceBet, isNativePerformanceBet, performanceStatsReady, loadNbaPerformanceLedger } from '../lib/performance-ledger-client.js';
import {
  ALL_LEAGUE_TERMINAL_STATUSES,
  allLeagueBoardDate,
  allLeagueAnalysisProgress,
  allLeagueLivePhase,
  allLeaguePreflightFailureState,
  baseballScopeReadyForIndependentRun,
  allLeagueStateForDisplay,
  allLeagueAnalysisOutcomeText,
  allLeagueRunContainsDate,
  allLeagueStatusLabel,
  createAllLeagueAnalysisRun,
  mergePreparedLeagueBoard,
  preserveCompletedReaderResult,
  summarizeAllLeagueBatchResult,
  applyAllLeagueLiveProgress,
  updateAllLeagueAnalysisLeague,
} from '../lib/all-league-analysis-v117.js';
import { capturedReaderContractReady, evaluateBetAction } from '../lib/bet-action-state-v118.js';
import { createBetRecordQueue } from '../lib/bet-record-queue.js';
import { exhaustedRequestRetryError } from '../lib/request-retry-error.js';
import { prepareLeagueReaderPreflight } from '../lib/all-league-reader-preflight.js';

const VERSION = APP_VERSION;
const READER_DOWNLOAD_PATH = '/downloads/Tai888-Reader-v2.1.98-EPL-UCL.zip';
const STORAGE = 'sports-positive-ev-v10-0-0';
const BET_BACKUP_STORAGE = 'sports-positive-ev-bets-backup-v2';
const BET_CLOUD_MIGRATION_STORAGE = 'sports-positive-ev-bets-cloud-migrated-v1';
const ANALYSIS_BOARD_CACHE_STORAGE = 'sports-positive-ev-analysis-board-v1';
const ANALYSIS_JOB_STORAGE = 'sports-positive-ev-background-jobs-v1';
// A failed durable write must not strand a workflow while this tab stays open.
const backgroundJobsInMemory = new Map();
const backgroundStartRequests = createBackgroundStartRequestJournal();
const supersededBackgroundRuns = new Set();
const ALL_LEAGUE_ANALYSIS_STORAGE = 'sports-positive-ev-all-league-analysis-v1';
const APP_OPERATION_BUSY_KEY = 'sports-positive-ev-operation-busy';
let authRedirectStarted = false;
let appOperationBusyDepth = 0;
// A cold Production analysis can legitimately spend close to a minute fetching
// point-in-time data and building the deterministic distribution. iOS Safari
// reports an AbortController timeout as the unhelpful `Load failed`, so keep the
// browser timeout above the 90 second server route ceiling.
const ANALYSIS_REQUEST_TIMEOUT_MS = 120_000;
// Starting a durable workflow can consume the full 60 second route allowance on
// a cold deployment. Keep the browser alive beyond that ceiling so iOS Safari
// does not report a successfully accepted job as an all-league submission
// failure while the server continues running it.
const BACKGROUND_JOB_START_TIMEOUT_MS = 75_000;
const BACKGROUND_JOB_RECOVERY_TIMEOUT_MS = 45_000;
const ANALYSIS_TRANSIENT_RETRY_DELAYS_MS = [0, 2500, 6000];
// Reader captures arrive independently from the app. Keep the visible board close
// to the newest accepted market revision so a just-moved line is not shown for
// up to half a minute before the existing signed reprice/rebuild path runs.
const READER_RECHECK_INTERVAL_MS = 10 * 1000;
const REFERENCE_REFRESH_INTERVAL_MS = 2 * 60 * 1000;
const OFFICIAL_PRESTART_RECHECK_MS = 60 * 1000;
const CORE_DATA_BLOCK_RECHECK_MS = 5 * 60 * 1000;
const BET_PRICE_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const LEGACY_KEYS = ['sports-positive-ev-v9-7-0', 'sports-positive-ev-v9-6-0', 'sports-positive-ev-v9-5-0', 'mlb-positive-ev-v9-4-4', 'mlb-positive-ev-v9-4-3', 'mlb-positive-ev-v9-4-2', 'mlb-positive-ev-v9-4-1', 'mlb-positive-ev-v9-4-0', 'mlb-positive-ev-v9-3-4', 'mlb-positive-ev-v9-3-3', 'mlb-positive-ev-v9-3-2', 'mlb-positive-ev-v9-3', 'mlb-positive-ev-v9-2', 'mlb-positive-ev-v9-1-preview', 'mlb-positive-ev-v8-4', 'mlb-positive-ev-v7'];
const DEFAULT_SETTINGS = {
  unitValue: 10000,
  rebateRate: 0.015,
  fallbackWater: { 全場讓分: 0.95, 全場大小: 0.94, 上半讓分: 0.94, 上半大小: 0.93 },
};

function normalizeSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const { simulationsPerScenario: ignoredLegacySimulationSetting, ...current } = source;
  return {
    ...DEFAULT_SETTINGS,
    ...current,
    fallbackWater: { ...DEFAULT_SETTINGS.fallbackWater, ...(current.fallbackWater || {}) },
  };
}

const uid = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const pct = value => value == null || !Number.isFinite(Number(value)) ? '—' : `${(Number(value) * 100).toFixed(2)}%`;
const signedPct = value => value == null || !Number.isFinite(Number(value))
  ? '—'
  : `${Number(value) > 0 ? '+' : ''}${(Number(value) * 100).toFixed(2)}%`;
const waterText = value => hasActualWater(value) ? Number(value).toFixed(3) : '水位未提供';
const matchup = game => `${translateTeamText(game?.away || '')} 對 ${translateTeamText(game?.home || '')}`;

function markAppOperationBusy(active) {
  try {
    appOperationBusyDepth = Math.max(0, appOperationBusyDepth + (active ? 1 : -1));
    if (appOperationBusyDepth > 0) window.sessionStorage.setItem(APP_OPERATION_BUSY_KEY, String(Date.now()));
    else window.sessionStorage.removeItem(APP_OPERATION_BUSY_KEY);
  } catch {}
}

function firstFiniteNumber(...values) {
  for (const value of values) {
    if (value == null || value === '') continue;
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
  }
  return null;
}

// W/R are mathematical outputs of the frozen score distribution. Qualification
// gates may stop ranking or betting, but must never hide an already calculated
// value. The raw aliases keep older cached/PIT responses readable during rollout.
function modelEvValue(row) {
  return firstFiniteNumber(row?.modelEV, row?.modelEv, row?.rawWeightedEV, row?.weightedEV);
}

function robustEvValue(row) {
  return firstFiniteNumber(row?.robustEV, row?.robustEv, row?.rawRobustEV);
}

function formulaScoreValue(row) {
  // QA and ranking gates must not erase an already calculated formula value.
  // `rawScore` remains display-only when diagnostic release is blocked; the
  // independent ranking and execution checks below stay fail-closed.
  return firstFiniteNumber(
    row?.formulaDiagnosticScore,
    row?.shadowDiagnosticScore,
    row?.scoreBreakdown?.rawScore,
  );
}

function compactModelMetrics(row) {
  const score = formulaScoreValue(row);
  const weightedEV = modelEvValue(row);
  const robustEV = robustEvValue(row);
  return `S ${score == null ? '—' : score.toFixed(1)}｜W ${signedPct(weightedEV)}｜R ${signedPct(robustEV)}`;
}

function scoreIcon(score, qaPassed = true) {
  if (!qaPassed || score == null) return '⛔';
  if (score >= 8.5) return '🔥';
  if (score >= 7.2) return '🟢';
  if (score > 6.6) return '🟡';
  return '⚪';
}

function diagnosticWarnings(row) {
  const canonical = Array.isArray(row?.scoreAudit?.diagnosticWarnings)
    ? row.scoreAudit.diagnosticWarnings.filter(Boolean)
    : Array.isArray(row?.diagnosticWarnings) ? row.diagnosticWarnings.filter(Boolean) : [];
  if (canonical.length) return currentWrWarnings([...new Set(canonical)], row?.evCalibration?.rawScenarioSpread);
  const gap = firstFiniteNumber(row?.tai888MarketProbabilityGap, row?.rawMarketProbabilityGap);
  const warnings = [
    ...(gap != null && gap > 0.10 ? [`模型／Tai888去水機率高度分歧 ${(gap * 100).toFixed(2)}pp`] : []),
    ...(row?.extremeEvReviewRequired === true || Number(modelEvValue(row)) >= 0.20 ? ['極高模型EV，建議複核'] : []),
    ...(row?.scoreAudit?.diagnosticWarnings || []),
    ...(row?.scoreAudit?.plausibility?.auditWarnings || []),
    ...(row?.scoreAudit?.extremeEvReview?.auditWarnings || []),
    ...(row?.evCalibration?.auditWarnings || []),
  ];
  return currentWrWarnings([...new Set(warnings.filter(Boolean))], row?.evCalibration?.rawScenarioSpread);
}

function directionStatus(row) {
  const explicit = String(row?.status || row?.slotStatus || row?.directionStatus || '').toUpperCase();
  if (explicit === 'CALCULATED' || explicit === 'UNOPENED' || explicit === 'BLOCKED') return explicit;
  return modelEvValue(row) == null ? 'UNOPENED' : 'CALCULATED';
}

function directionQaPassed(row) {
  const canonical = String(row?.qa?.status || '').trim().toUpperCase();
  const qaPassed = canonical
    ? canonical === 'PASS'
    : row?.scoreAudit?.ok === true;
  return qaPassed && row?.pairAudit?.passed !== false;
}

function directionIdentity(row) {
  return String(row?.slotId || row?.directionKey || row?.id || `${row?.market || ''}|||${row?.pick || row?.direction || row?.side || ''}`);
}

function analysisDirectionRows(analysis) {
  const results = Array.isArray(analysis?.results) ? analysis.results : [];
  const slots = Array.isArray(analysis?.directionSlots) ? analysis.directionSlots
    : Array.isArray(analysis?.slots) ? analysis.slots
      : [];
  if (!slots.length) return results;
  const byIdentity = new Map(results.map(row => [directionIdentity(row), row]));
  return slots.map(slot => {
    const embedded = slot?.result && typeof slot.result === 'object' ? slot.result : {};
    const matching = byIdentity.get(directionIdentity(slot)) || {};
    return { ...slot, ...matching, ...embedded, status: slot?.status || matching?.status || embedded?.status };
  });
}

function directionLabel(row, game) {
  if (row?.pick) return translateTeamText(row.pick);
  if (row?.label || row?.directionLabel) return translateTeamText(row.label || row.directionLabel);
  const identity = `${row?.slotId || ''} ${row?.directionKey || ''} ${row?.direction || ''} ${row?.side || ''}`.toUpperCase();
  if (/OVER|大分|^大$/.test(identity)) return '大分方向';
  if (/UNDER|小分|^小$/.test(identity)) return '小分方向';
  if (/HOME|主隊|主方/.test(identity)) return `${translateTeamText(game?.home || '') || '主隊'}方向`;
  if (/AWAY|客隊|客方/.test(identity)) return `${translateTeamText(game?.away || '') || '客隊'}方向`;
  return '待開盤方向';
}

function compareDirectionsByScore(left, right) {
  return (formulaScoreValue(right) ?? -Infinity) - (formulaScoreValue(left) ?? -Infinity)
    || (modelEvValue(right) ?? -Infinity) - (modelEvValue(left) ?? -Infinity)
    || (robustEvValue(right) ?? -Infinity) - (robustEvValue(left) ?? -Infinity);
}
const referenceEvidenceFreshNow = (row, now = Date.now()) => {
  const expiresAt = Date.parse(row?.marketVerification?.referenceConsensusExpiresAt || '');
  return Number.isFinite(expiresAt) && expiresAt > Number(now);
};
function outcomeText(value) {
  const outcome = String(value || '').toUpperCase();
  if (outcome === 'WIN') return '贏';
  if (outcome === 'LOSS') return '輸';
  if (outcome === 'PUSH') return '走水';
  if (outcome === 'HALF_WIN') return '部分贏';
  if (outcome === 'HALF_LOSS') return '部分輸';
  if (outcome === 'VOID') return '作廢';
  if (outcome === 'MIXED') return '混合結算';
  return '待結算';
}

function statusText(value) {
  const status = String(value || '').toUpperCase();
  if (status === 'SETTLED') return '已結算';
  if (status === 'MANUAL_REVIEW') return '需人工確認';
  if (status === 'VOID') return '作廢';
  if (status === 'CANCELLED') return '已取消';
  return '待賽果';
}

function coveragePendingText(coverage) {
  return [
    coverage?.identityBlocked ? `場次待核對 ${coverage.identityBlocked} 場` : '',
    coverage?.locked ? `鎖盤等待 ${coverage.locked} 場` : '',
    coverage?.notRendered ? `Reader未呈現 ${coverage.notRendered} 場` : '',
  ].filter(Boolean).join('｜') || '等待開盤 0 場';
}

function taipeiDate(offset = 0) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(Date.now() + offset * 86400000));
}

function localTime(value) {
  if (!value) return '時間未定';
  try {
    return new Intl.DateTimeFormat('zh-TW', {
      timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(new Date(value));
  } catch { return String(value); }
}

function safeParse(value) {
  try { return JSON.parse(value); } catch { return null; }
}

function loadCompactStore() {
  if (typeof window === 'undefined') return { settings: DEFAULT_SETTINGS, bets: [], activeLeague: 'MLB' };
  try {
    const backup = safeParse(window.localStorage.getItem(BET_BACKUP_STORAGE) || 'null');
    const backupBets = Array.isArray(backup) ? backup.slice(0, 5000) : [];
    const own = safeParse(window.localStorage.getItem(STORAGE) || 'null');
    if (own && typeof own === 'object') {
      const primaryBets = Array.isArray(own.bets) ? own.bets.slice(0, 5000) : [];
      return {
        settings: normalizeSettings(own.settings),
        bets: cloudBetMigrationComplete() ? primaryBets : recoverLocalBetCopies(primaryBets, backupBets),
        activeLeague: normalizeLeagueId(own.activeLeague),
      };
    }
    for (const key of LEGACY_KEYS) {
      const legacy = safeParse(window.localStorage.getItem(key) || 'null');
      if (!legacy || typeof legacy !== 'object') continue;
      return {
        settings: normalizeSettings(legacy.settings),
        bets: cloudBetMigrationComplete()
          ? (Array.isArray(legacy.bets) ? legacy.bets.slice(0, 5000) : [])
          : recoverLocalBetCopies(Array.isArray(legacy.bets) ? legacy.bets.slice(0, 5000) : [], backupBets),
        activeLeague: normalizeLeagueId(legacy.activeLeague || 'MLB'),
      };
    }
    if (!cloudBetMigrationComplete() && backupBets.length) {
      return { settings: DEFAULT_SETTINGS, bets: backupBets, activeLeague: 'MLB' };
    }
  } catch {
    // Safari private mode, quota failures and corrupted legacy storage must never crash the app.
  }
  return { settings: DEFAULT_SETTINGS, bets: [], activeLeague: 'MLB' };
}

function saveCompactStore(value) {
  try {
    window.localStorage.setItem(STORAGE, JSON.stringify({ settings: value.settings, bets: value.bets.slice(0, 5000), activeLeague: normalizeLeagueId(value.activeLeague) }));
    if (value.bets.length) window.localStorage.setItem(BET_BACKUP_STORAGE, JSON.stringify(value.bets.slice(0, 5000)));
    else if (cloudBetMigrationComplete()) window.localStorage.removeItem(BET_BACKUP_STORAGE);
    return true;
  } catch {
    try { window.localStorage.removeItem(STORAGE); } catch {}
    return false;
  }
}

function loadAnalysisBoardCache(league, date) {
  try {
    const store = safeParse(window.localStorage.getItem(ANALYSIS_BOARD_CACHE_STORAGE) || 'null');
    const entry = store?.[analysisBoardCacheKey(league, date)];
    return restoreAnalysisBoardCache(entry, { league, date })
      .filter(item => analysisItemMatchesScope(item, { league, date }));
  } catch {
    return [];
  }
}

function saveAnalysisBoardCache(league, date, board) {
  const scopedBoard = (Array.isArray(board) ? board : [])
    .filter(item => analysisItemMatchesScope(item, { league, date }));
  const entry = createAnalysisBoardCacheEntry({ league, date, board: scopedBoard });
  if (!entry) return false;
  try {
    const current = safeParse(window.localStorage.getItem(ANALYSIS_BOARD_CACHE_STORAGE) || 'null');
    window.localStorage.setItem(ANALYSIS_BOARD_CACHE_STORAGE, JSON.stringify(upsertAnalysisBoardCache(current, entry)));
    return true;
  } catch {
    // setItem is atomic. Keep the previous league snapshots when quota is
    // exhausted; a compact completed-job receipt can recover missing results.
    return false;
  }
}

function saveCompletedAnalysisReceipt(job, result) {
  const receipt = createCompletedAnalysisReceipt(job, result);
  if (!receipt) return { stored: false, completed: 0, retainJob: false };
  try {
    const saved = safeParse(window.localStorage.getItem(ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY) || 'null');
    window.localStorage.setItem(ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY, JSON.stringify(upsertCompletedAnalysisReceipt(saved, receipt)));
    return { stored: true, completed: receipt.total, retainJob: false };
  } catch {
    // Replacing a pending job's lightweight slate with a smaller completed
    // receipt can still succeed when a separate storage key has no room.
    const stored = saveBackgroundJob(receipt);
    return { stored, completed: receipt.total, retainJob: stored };
  }
}

function clearCompletedAnalysisReceipt(league, date, runId) {
  try {
    const saved = safeParse(window.localStorage.getItem(ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY) || 'null');
    const rows = Array.isArray(saved) ? saved : saved && typeof saved === 'object' ? Object.values(saved) : [];
    const retained = rows.filter(row => !(row?.league === league && row?.date === date && row?.runId === runId));
    window.localStorage.setItem(ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY, JSON.stringify(retained));
  } catch { /* The current page also suppresses this failed recovery run. */ }
}

function markBackgroundResultUnavailable(league, date, runId) {
  try {
    const run = safeParse(window.localStorage.getItem(ALL_LEAGUE_ANALYSIS_STORAGE) || 'null');
    const id = normalizeLeagueId(league);
    if (run?.runId !== runId || allLeagueBoardDate(run, id) !== date || !run?.leagues?.[id]) return;
    window.localStorage.setItem(ALL_LEAGUE_ANALYSIS_STORAGE, JSON.stringify({ ...run,
      leagues: { ...run.leagues, [id]: { ...run.leagues[id], resultUnavailable: true } },
    }));
  } catch { /* The current page also suppresses this failed scoped run. */ }
}

function backgroundJobKey(league, date) {
  return `${String(league || '').toUpperCase()}|||${String(date || '')}`;
}

function loadBackgroundJob(league, date, visibleBoard = []) {
  const memoryJob = backgroundJobsInMemory.get(backgroundJobKey(league, date)) || null;
  try {
    const jobs = safeParse(window.localStorage.getItem(ANALYSIS_JOB_STORAGE) || 'null');
    const storedCandidate = jobs?.[backgroundJobKey(league, date)] || null;
    const storedJob = storedCandidate?.completedReceipt !== true
      && supersededBackgroundRuns.has(`${backgroundJobKey(league, date)}|||${storedCandidate?.runId}`)
      ? null : storedCandidate;
    const storedAt = value => Date.parse(value?.startedAt || value?.completedAt || '');
    const job = storedJob && memoryJob && storedAt(storedJob) > storedAt(memoryJob)
      ? storedJob : memoryJob || storedJob;
    const run = safeParse(window.localStorage.getItem(ALL_LEAGUE_ANALYSIS_STORAGE) || 'null');
    const id = normalizeLeagueId(league);
    const cachedBoard = loadAnalysisBoardCache(id, date);
    const scopedVisibleBoard = (Array.isArray(visibleBoard) ? visibleBoard : [])
      .filter(item => analysisItemMatchesScope(item, { league: id, date }));
    const receipts = safeParse(window.localStorage.getItem(ANALYSIS_COMPLETED_RECEIPT_STORAGE_KEY) || 'null');
    const recoveryStore = job?.completedReceipt === true ? upsertCompletedAnalysisReceipt(receipts, job) : receipts;
    const recovery = findMissingCompletedAnalysisReceipt(recoveryStore, {
      league: id, date, board: [...cachedBoard, ...scopedVisibleBoard],
    });
    const batch = run?.leagues?.[id] || null;
    const terminalRunMatches = run?.state === 'completed'
      && Boolean(run?.runId)
      && allLeagueBoardDate(run, id) === String(date || '');
    if (recovery) {
      const newerPendingJob = job?.completedReceipt !== true && job?.runId
        && !(terminalRunMatches && job.runId === run.runId)
        && Date.parse(job.startedAt || '') > Date.parse(recovery.completedAt);
      // A completed receipt has exact per-game version evidence. Do not turn
      // it into an older, unversioned all-league reconnect record.
      return newerPendingJob ? job : recovery;
    }
    // Older clients could mark a terminal batch as consumed even when its
    // Reader re-attestation discarded every row before anything reached the
    // board.  Do not trust that stale flag unless a calculated board really
    // survived in the durable browser cache for this league/date.
    const cachedResultLoaded = batch?.resultLoaded === true
      && [...cachedBoard, ...scopedVisibleBoard]
        .some(item => analysisHasCalculatedDirections(item?.customData))
      && !recovery;
    if (terminalRunMatches && batch?.resultUnavailable !== true && batch?.resultSuperseded !== true
      && !supersededBackgroundRuns.has(`${backgroundJobKey(id, date)}|||${run.runId}`)
      && !cachedResultLoaded && Number(batch?.total) > 0) {
      const completedAt = Date.parse(run.completedAt || '');
      const jobStartedAt = Date.parse(job?.startedAt || '');
      const differentNewerJob = job?.runId !== run.runId
        && Number.isFinite(completedAt)
        && Number.isFinite(jobStartedAt)
        && jobStartedAt > completedAt;
      if (!differentNewerJob && job?.runId !== run.runId) {
        const recovered = {
          runId: run.runId,
          batchMode: 'all-leagues',
          league: id,
          date: String(date || ''),
          total: Number(batch.total) || 0,
          gamePks: [],
          startedAt: run.startedAt || run.completedAt || new Date().toISOString(),
        };
        saveBackgroundJob(recovered);
        return recovered;
      }
    }
    if (terminalRunMatches && cachedResultLoaded
      && job?.batchMode === 'all-leagues' && job.runId === run.runId) {
      clearBackgroundJob(id, date, run.runId);
      return recovery;
    }
    if (terminalRunMatches && (batch?.resultUnavailable === true || batch?.resultSuperseded === true)
      && job?.runId === run.runId) return null;
    return (job?.completedReceipt === true ? null : job) || recovery;
  } catch {
    return memoryJob?.completedReceipt === true
      ? findMissingCompletedAnalysisReceipt([memoryJob], { league, date, board: visibleBoard })
      : memoryJob;
  }
}

function saveBackgroundJob(job) {
  try {
    const key = backgroundJobKey(job.league, job.date);
    const storedAt = value => Date.parse(value?.startedAt || value?.completedAt || '');
    let stored = null;
    try { stored = safeParse(window.localStorage.getItem(ANALYSIS_JOB_STORAGE) || 'null'); } catch {}
    const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? { ...stored } : {};
    for (const [entryKey, value] of backgroundJobsInMemory) {
      if (!source[entryKey] || !Number.isFinite(storedAt(source[entryKey]))
        || !Number.isFinite(storedAt(value)) || storedAt(value) >= storedAt(source[entryKey])) source[entryKey] = value;
    }
    const previous = source[key] || null;
    if (job.completedReceipt !== true && job.runId) {
      for (const prior of [stored?.[key], backgroundJobsInMemory.get(key)]) {
        if (prior?.runId && prior.runId !== job.runId && prior.completedReceipt !== true
          && (!Number.isFinite(storedAt(prior)) || !Number.isFinite(storedAt(job)) || storedAt(job) >= storedAt(prior))) {
          supersededBackgroundRuns.add(`${key}|||${prior.runId}`);
        }
      }
    }
    const lightweight = value => {
      if (!Array.isArray(value?.preparedBoard) || value.completedReceipt === true) return value;
      return { ...value, preparedBoard: value.preparedBoard.flatMap(item => !item?.game ? [] : [{
        // Official normalized game identity and display values remain exact.
        // Source evidence and market arrays are fetched again by the Reader;
        // they are neither workflow handles nor completed analysis results.
        game: item.game, mode: item.mode || 'actual', readerPayloadHash: null,
        pendingReaderEvidenceHash: item.pendingReaderEvidenceHash || null,
        customMarkets: [],
        status: item.status || 'queued', statusLabel: item.statusLabel || '等待伺服器背景分析', error: item.error || '',
      }]) };
    };
    const cutoff = Date.now() - (7 * 24 * 60 * 60 * 1000);
    const compact = Object.fromEntries(Object.entries({ ...source, [key]: job })
      .filter(([entryKey, value]) => entryKey === key
        || ((value?.completedReceipt === true || !supersededBackgroundRuns.has(`${entryKey}|||${value?.runId}`))
          && (!Number.isFinite(storedAt(value)) || storedAt(value) >= cutoff)))
      .sort((left, right) => Number(right[0] === key) - Number(left[0] === key)
        || (storedAt(right[1]) || 0) - (storedAt(left[1]) || 0))
      .slice(0, 12).map(([entryKey, value]) => [entryKey, lightweight(value)]));
    const persist = value => {
      try {
        const serialized = JSON.stringify(value);
        window.localStorage.setItem(ANALYSIS_JOB_STORAGE, serialized);
        return window.localStorage.getItem(ANALYSIS_JOB_STORAGE) === serialized;
      } catch { return false; }
    };
    let durable = persist(compact);
    if (!durable) {
      // Quota recovery removes only reconstructible loading cards, retaining
      // every retained run handle, game ID, result field and receipt fingerprint.
      const handles = Object.fromEntries(Object.entries(compact).map(([entryKey, value]) => {
        if (!Array.isArray(value?.preparedBoard) || value.completedReceipt === true) return [entryKey, value];
        const { preparedBoard, ...handle } = value;
        return [entryKey, handle];
      }));
      durable = persist(handles);
    }
    backgroundJobsInMemory.clear();
    for (const [entryKey, value] of Object.entries(compact)) backgroundJobsInMemory.set(entryKey, value);
    // A failed receipt write must leave the original pending reconnect handle
    // available; an in-memory receipt never establishes durable consumption.
    if (!durable && job.completedReceipt === true && previous) backgroundJobsInMemory.set(key, previous);
    return durable;
  } catch { return false; }
}

function clearBackgroundJob(league, date, runId = '') {
  const memoryKey = backgroundJobKey(league, date);
  const memoryRunMatches = backgroundJobsInMemory.get(memoryKey)?.runId === runId;
  if (!runId || memoryRunMatches) backgroundJobsInMemory.delete(memoryKey);
  if (memoryRunMatches) {
    try {
      const run = safeParse(window.localStorage.getItem(ALL_LEAGUE_ANALYSIS_STORAGE) || 'null');
      const id = normalizeLeagueId(league);
      if (run?.runId && run.runId !== runId && run?.leagues?.[id]
        && allLeagueBoardDate(run, id) === date && supersededBackgroundRuns.has(`${memoryKey}|||${run.runId}`)) {
        // Preserve other league summaries and all completed receipts. Only the
        // superseded legacy pending reconnect must stop surviving a remount.
        window.localStorage.setItem(ALL_LEAGUE_ANALYSIS_STORAGE, JSON.stringify({ ...run,
          leagues: { ...run.leagues, [id]: { ...run.leagues[id], resultSuperseded: true } },
        }));
      }
    } catch {}
  }
  try {
    const jobs = safeParse(window.localStorage.getItem(ANALYSIS_JOB_STORAGE) || 'null');
    if (!jobs || typeof jobs !== 'object' || Array.isArray(jobs)) return;
    const key = backgroundJobKey(league, date);
    if (runId && jobs[key]?.runId !== runId
      && !(memoryRunMatches && jobs[key]?.completedReceipt !== true
        && supersededBackgroundRuns.has(`${key}|||${jobs[key]?.runId}`))) return;
    const { [key]: omitted, ...remaining } = jobs;
    window.localStorage.setItem(ANALYSIS_JOB_STORAGE, JSON.stringify(remaining));
  } catch {}
}

function clearAllLeagueBackgroundJobs(run) {
  if (!run?.runId || !run?.date) return;
  for (const id of LEAGUE_IDS) clearBackgroundJob(id, allLeagueBoardDate(run, id, run.date), run.runId);
}

function loadAllLeagueAnalysisRun(date) {
  try {
    const run = safeParse(window.localStorage.getItem(ALL_LEAGUE_ANALYSIS_STORAGE) || 'null');
    return allLeagueRunContainsDate(run, date) ? run : null;
  } catch { return null; }
}

function saveAllLeagueAnalysisRun(run) {
  try {
    if (!run?.date) return false;
    window.localStorage.setItem(ALL_LEAGUE_ANALYSIS_STORAGE, JSON.stringify(run));
    return true;
  } catch { return false; }
}

function clearAllLeagueAnalysisRun(run = null) {
  try {
    const saved = safeParse(window.localStorage.getItem(ALL_LEAGUE_ANALYSIS_STORAGE) || 'null');
    if (run?.startedAt && saved?.startedAt && saved.startedAt !== run.startedAt) return false;
    window.localStorage.removeItem(ALL_LEAGUE_ANALYSIS_STORAGE);
    return true;
  } catch { return false; }
}

function isInterruptedPreSubmitRun(run) {
  if (!run || run.runId) return false;
  if (run.state === 'preparing') return true;
  return run.state === 'completed' && LEAGUE_IDS.some(id => (
    String(run.leagues?.[id]?.message || '').includes('送出伺服器背景工作前中斷')
  ));
}

function recoverLocalBetCopies(primary, backup) {
  const result = [];
  const known = new Set();
  for (const bet of [...(Array.isArray(primary) ? primary : []), ...(Array.isArray(backup) ? backup : [])]) {
    const key = String(bet?.id || `${bet?.league || 'MLB'}|||${bet?.date || ''}|||${bet?.gamePk || ''}|||${bet?.market || ''}|||${bet?.pick || ''}|||${bet?.water || ''}|||${bet?.placedAt || ''}`);
    if (!key || known.has(key)) continue;
    known.add(key);
    result.push(bet);
  }
  return result.sort((left, right) => Date.parse(right?.placedAt || 0) - Date.parse(left?.placedAt || 0)).slice(0, 5000);
}

function migrateLegacyLocalBets(values) {
  return (Array.isArray(values) ? values : []).slice(0, 5000).map(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const bet = value.league ? value : { ...value, league: 'MLB' };
    if (['SERVER_VERIFIED_CURRENT_READER', 'SERVER_VERIFIED_CAPTURED_READER'].includes(bet.readerEvidenceStatus)
      && bet.pitEvidenceVerified === true
      && bet.pitPredictionStatus === 'IMMUTABLE_PIT_VERIFIED') return bet;
    return {
      ...bet,
      status: 'MANUAL_REVIEW', settlement: null, score: null, scoreStatus: 'LEGACY_INVALID',
      betSource: 'LEGACY_LOCAL_QUARANTINE', performanceEligibility: 'EXCLUDED_UNVERIFIABLE_LEGACY',
      calibrationEligibility: 'EXCLUDED_UNVERIFIABLE_LEGACY', pitEvidenceVerified: false,
    };
  });
}

function cloudBetMigrationComplete() {
  try { return window.localStorage.getItem(BET_CLOUD_MIGRATION_STORAGE) === '1'; }
  catch { return false; }
}

function markCloudBetMigrationComplete() {
  try { window.localStorage.setItem(BET_CLOUD_MIGRATION_STORAGE, '1'); }
  catch {}
}

async function requestJSON(url, options = {}, timeoutMs = 180000, { allowApplicationFailure = false } = {}) {
  if (typeof url === 'string' && url.startsWith('/api/analysis-jobs?')
    && Object.keys(options).length === 0 && !allowApplicationFailure) {
    return readJobStatus(url, timeoutMs);
  }
  return requestJSONDirect(url, options, timeoutMs, { allowApplicationFailure });
}

const readJobStatus = createJobStatusReader((url, timeoutMs) => requestJSONDirect(url, {}, timeoutMs));

async function requestJSONDirect(url, options = {}, timeoutMs = 180000, { allowApplicationFailure = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    if (response.status === 401 && !authRedirectStarted && typeof window !== 'undefined'
      && window.location.pathname !== '/login') {
      authRedirectStarted = true;
      const next = `${window.location.pathname}${window.location.search}`;
      window.location.replace(`/login?next=${encodeURIComponent(next)}`);
    }
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); }
    catch {
      const error = new Error(`伺服器回傳格式錯誤（${response.status}）`);
      error.status = response.status;
      error.code = 'INVALID_JSON';
      const retryAfterSeconds = Number(response.headers.get('retry-after'));
      error.retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
        ? retryAfterSeconds * 1000 : 0;
      throw error;
    }
    if (!response.ok || (data.ok === false && !allowApplicationFailure)) {
      const error = new Error(data.error || `請求失敗（${response.status}）`);
      error.status = response.status;
      error.code = data.code || '';
      error.referenceReceipts = Array.isArray(data.receipts) ? data.receipts : [];
      error.blocking = Array.isArray(data.blocking) ? data.blocking : [];
      error.warnings = Array.isArray(data.warnings) ? data.warnings : [];
      const retryAfterHeader = Number(response.headers.get('retry-after'));
      const retryAfterBody = Number(data.retryAfterSeconds);
      const retryAfterSeconds = Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
        ? retryAfterHeader
        : Number.isFinite(retryAfterBody) && retryAfterBody > 0 ? retryAfterBody : 0;
      error.retryAfterMs = retryAfterSeconds * 1000;
      throw error;
    }
    return data;
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeoutError = new Error('請求逾時，請稍後重試');
      timeoutError.code = 'REQUEST_TIMEOUT';
      throw timeoutError;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function requestJSONWithTransientRetry(url, options = {}, timeoutMs = 180000, {
  allowApplicationFailure = false,
  delaysMs = [0, 1500, 4000],
} = {}) {
  let failure;
  for (const delay of delaysMs) {
    if (delay) await new Promise(resolve => window.setTimeout(resolve, delay));
    try {
      return await requestJSON(url, options, timeoutMs, { allowApplicationFailure });
    } catch (error) {
      failure = error;
      if (!transientAnalysisError(error)) throw error;
    }
  }
  throw exhaustedRequestRetryError(failure);
}

function analysisFailureState(value) {
  const source = value && typeof value === 'object' ? value : { error: value };
  const message = String(source.error || source.message || value || '背景分析失敗');
  const code = String(source.code || '');
  const numericStatus = Number(source.status);
  const status = Number.isFinite(numericStatus) ? numericStatus : null;
  const blocking = Array.isArray(source.blocking) ? source.blocking.map(String) : [];
  const warnings = Array.isArray(source.warnings) ? source.warnings.map(String) : [];
  const blocked = source.blocked === true
    || code === 'CORE_DATA_MISSING'
    || status === 422
    || /資料不足.*不評分|QA BLOCK|比賽已開打或結束/.test(message);
  const permanent = blocked
    || code === 'PIT_PERSISTENCE_REQUIRED'
    || [400, 401, 403, 404, 409, 413].includes(status)
    || /^INVALID_[A-Z_]+$/.test(code)
    || code === 'GAME_ALREADY_STARTED';
  return { message, code, status, blocking, warnings, blocked, permanent };
}

function readerGameEvidenceHash(value) {
  return String(value?.readerProvenance?.readerGameMarketHash
    || value?.readerGameMarketHash
    || value?.readerPayloadHash
    || '');
}

function coreDataBlockKey(league, date, gamePk, evidenceHash) {
  return `${String(league || '').toUpperCase()}|||${String(date || '')}|||${Number(gamePk) || ''}|||${String(evidenceHash || '')}`;
}

function cloudLedgerFailureState(error, retryAt = 0) {
  return {
    state: 'unavailable',
    code: String(error?.code || 'DATABASE_UNAVAILABLE'),
    message: String(error?.message || '永久資料庫目前無法使用'),
    retryAt: Number(retryAt) || 0,
  };
}

function transientAnalysisError(error) {
  if (String(error?.code || '') === 'PIT_PERSISTENCE_REQUIRED') return false;
  if (String(error?.code || '') === 'REQUEST_TIMEOUT') return true;
  if (Number.isFinite(Number(error?.status))) return Number(error.status) >= 500;
  return /Load failed|Failed to fetch|NetworkError|network request failed|請求逾時|分析逾時/i.test(String(error?.message || error));
}

async function startBackgroundAnalysisJob(payload) {
  const pendingStart = backgroundStartRequests.claim(payload, uid);
  const requestId = pendingStart.requestId;
  const options = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
    body: pendingStart.body,
  };
  let recovering = false;
  try {
    let job = await requestJSONWithTransientRetry('/api/analysis-jobs', options, BACKGROUND_JOB_START_TIMEOUT_MS, {
      delaysMs: ANALYSIS_TRANSIENT_RETRY_DELAYS_MS,
    });
    if (job?.runId) {
      backgroundStartRequests.release(pendingStart);
      return job;
    }
    recovering = true;
    const deadline = Date.now() + BACKGROUND_JOB_RECOVERY_TIMEOUT_MS;
    while (job?.requestId && Date.now() < deadline) {
      await new Promise(resolve => window.setTimeout(resolve, 1500));
      job = await requestJSON(`/api/analysis-jobs?requestId=${encodeURIComponent(job.requestId)}&t=${Date.now()}`, {}, 15000, { allowApplicationFailure: true });
      if (job?.runId) {
        backgroundStartRequests.release(pendingStart);
        return job;
      }
      if (job?.status === 'failed') {
        const error = new Error(job.error || '伺服器未能啟動背景工作，請重試');
        error.code = 'BACKGROUND_JOB_START_FAILED';
        error.definitiveStartRejected = true;
        throw error;
      }
    }
    const error = new Error('背景工作已送出，但暫時無法取得工作編號；本頁已保留請求，請稍後重試');
    error.code = 'BACKGROUND_JOB_RECOVERY_PENDING';
    throw error;
  } catch (error) {
    if (error?.definitiveStartRejected === true
      || (!recovering && backgroundStartWasDefinitivelyRejected(error))) backgroundStartRequests.release(pendingStart);
    throw error;
  }
}

async function requestAnalysisWithResume(options) {
  let failure;
  for (let attempt = 0; attempt < ANALYSIS_TRANSIENT_RETRY_DELAYS_MS.length; attempt += 1) {
    const delay = ANALYSIS_TRANSIENT_RETRY_DELAYS_MS[attempt];
    if (delay) await new Promise(resolve => window.setTimeout(resolve, delay));
    try { return await requestJSON('/api/analyze', options, ANALYSIS_REQUEST_TIMEOUT_MS); }
    catch (error) {
      failure = error;
      if (!transientAnalysisError(error) || attempt === ANALYSIS_TRANSIENT_RETRY_DELAYS_MS.length - 1) throw error;
    }
  }
  throw failure;
}

async function runPool(items, concurrency, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

function scoreQaFailures(row) {
  const canonical = Array.isArray(row?.qa?.reasons)
    ? row.qa.reasons.map(String).filter(Boolean)
    : [];
  const fallback = canonical.length ? [] : [
    ...(row?.scoreAudit?.baseQa?.failures || []),
    ...(row?.scoreAudit?.thirdAudit?.failures || []),
  ];
  return [...new Set([
    ...canonical,
    ...fallback,
    ...(row?.scoreAudit?.boundary?.errors || []),
    ...(row?.scoreAudit?.plausibility?.failures || []),
    ...(row?.pairAudit?.failures || []),
  ].map(String).filter(reason => reason && reason !== 'baseQa'))];
}

function readerAnalysisRevisionReady(item) {
  return item?.status === 'done'
    && item?.restoredFromCache !== true
    && item?.pendingReaderAnalysis !== true
    && item?.preservedCurrentReaderGame !== true
    && item?.readerWaitingHandled !== true
    && item?.latestMarketCoverage == null
    && item?.latestReaderSource == null
    && item?.analysisFailure == null;
}

function markReaderBoardVerificationBlocked(item) {
  if (item?.actualSource?.provider !== 'TAI888_READER_AUTO') return item;
  const preserve = analysisHasCalculatedDirections(item?.customData);
  return {
    ...item,
    readerPayloadHash: null,
    latestMarketCoverage: { openMarkets: 0, availableMarkets: [], blockedMarkets: [] },
    latestReaderSource: null,
    pendingReaderAnalysis: false,
    preservedCurrentReaderGame: preserve,
    readerWaitingHandled: true,
    analysisFailure: null,
    status: preserve ? 'done' : 'unopened',
    statusLabel: preserve
      ? 'Reader資料驗證未通過｜保留上一版分析｜停止下注'
      : 'Reader資料驗證未通過｜停止分析',
    error: '',
  };
}

function compactAnalysisData(data) {
  return {
    game: data.game,
    context: data.context,
    analysis: data.analysis,
    pitPersistence: data.pitPersistence || null,
    openMarkets: data.openMarkets || [],
  };
}

function calibrationFeatureTimes(context) {
  const asian = ['NPB', 'KBO', 'CPBL'].includes(context?.leagueId || context?.game?.leagueId);
  const fallback = asian ? null : context?.fetchedAt;
  const rows = {};
  for (const item of context?.featureProvenance || []) {
    const name = String(item?.featureName || item?.feature || '').trim();
    const value = asian ? item?.fetchedAt : item?.observedAt || item?.asOf || fallback;
    if (name && Number.isFinite(Date.parse(String(value || '')))) rows[name] = new Date(value).toISOString();
  }
  if (!Object.keys(rows).length && Number.isFinite(Date.parse(String(fallback || '')))) rows.coreSnapshot = new Date(fallback).toISOString();
  return rows;
}

function LoadingLine({ progress }) {
  if (!progress?.active) return null;
  const ratio = progress.total ? Math.round(progress.done / progress.total * 100) : 0;
  const running = Math.max(0, Number(progress.running) || 0);
  const queued = Math.max(0, Number(progress.total || 0) - Number(progress.done || 0) - running);
  const detail = running || queued
    ? `${progress.done} 完成｜${running} 處理中｜${queued} 排隊`
    : `${progress.done}/${progress.total}`;
  return <div className="progressBox"><div className="progressTop"><strong>{progress.label}</strong><span>{detail}</span></div><div className="progressTrack"><i style={{ width: `${ratio}%` }}/></div></div>;
}

function PriceComparisonPanel({ title, referenceLabel, bet, reference, comparison, closing = false }) {
  const status = comparison?.combinedStatus || 'UNKNOWN';
  const detail = comparison?.comparable
    ? `盤口：${comparison.lineLabel || '無法比較'}｜水位：${comparison.waterLabel || '無法比較'}`
    : comparison?.reason || '場次方向、盤口或水位資料不足';
  return <div className={`priceComparison ${closing ? 'closing' : 'live'} ${String(status).toLowerCase()}`}>
    <div className="priceComparisonHead"><span>{title}</span><strong>{priceComparisonLabel(status)}</strong></div>
    <div className="priceComparisonRows">
      <span>下注時盤口：{translateTeamText(bet?.pick)}｜{waterText(bet?.water)}</span>
      <span>{referenceLabel}：{translateTeamText(reference?.pick)}｜{waterText(reference?.water)}</span>
    </div>
    {closing && <div className="priceComparisonModels">
      <span>下注時分數：{compactModelMetrics(bet)}</span>
      <span>最後盤分數：{compactModelMetrics(reference)}</span>
    </div>}
    <small>{detail}</small>
    {closing && <small>最後盤時間：{localTime(reference?.lineAsOf)}｜開賽後鎖定，不再覆蓋</small>}
    {comparison?.keyDifference?.text && <b>關鍵洞口差：{comparison.keyDifference.text}</b>}
    {closing && <em>優／劣依開賽前最後盤逐比分 payoff 比較；洞口的 u 差不是 CLV 百分比。</em>}
  </div>;
}

function BetPriceComparison({ bet, currentRow = null, game = null, closingRow = null, readerChecked = false, showExactLabel = false }) {
  if (!bet) return null;
  const gameStarted = Number.isFinite(Date.parse(bet?.gameDate || '')) && Date.now() >= Date.parse(bet.gameDate);
  const currentComparison = currentRow ? compareBetPrice({ bet, row: currentRow, game: game || bet, rebateRate: 0.015 }) : null;
  const verifiedClosing = closingRow || verifiedClosingPriceForBet(bet);
  const closingComparison = verifiedClosing
    ? compareBetPrice({ bet, row: verifiedClosing, game: game || bet, rebateRate: 0.015 })
    : null;
  const showCurrent = !gameStarted && currentComparison && currentComparison.exact !== true;
  return <div className="priceComparisonStack">
    {!gameStarted && showExactLabel && currentComparison?.exact === true && <div className="priceComparisonExact">已下注 ✓</div>}
    {showCurrent && <PriceComparisonPanel title="即時 Reader 比較" referenceLabel="Reader目前盤口" bet={bet} reference={currentRow} comparison={currentComparison}/>} 
    {!gameStarted && !currentRow && readerChecked && bet.status === 'OPEN' && <div className="priceComparisonUnavailable">Reader目前盤口：等待該聯盟最新同步；不使用舊盤冒充目前盤。</div>}
    {closingComparison && <PriceComparisonPanel title="開賽前最後盤｜Closing CLV" referenceLabel="最後盤口" bet={bet} reference={verifiedClosing} comparison={closingComparison} closing/>}
  </div>;
}

function SummaryCards({ summary, originalPriceSummary }) {
  const values = [
    ['下注', summary?.bets ?? 0],
    ['已結算', summary?.settled ?? 0],
    ['待結算', summary?.open ?? 0],
    ['需確認賽果', summary?.manualReview ?? 0],
    ['舊賽果待核驗', summary?.unverifiedSettlements ?? 0],
    ['已取消', summary?.cancelled ?? 0],
    ['贏／輸／走', `${summary?.wins ?? 0}／${summary?.losses ?? 0}／${summary?.pushes ?? 0}`],
    ['部分贏／部分輸', `${summary?.halfWins ?? 0}／${summary?.halfLosses ?? 0}`],
    ['有效勝率', pct(summary?.winRate)],
    ['總下注金額', moneyText(summary?.placedStake)],
    ['已結算本金', moneyText(summary?.totalStake)],
    ['淨盈虧', moneyText(summary?.netPnl)],
    ['ROI', pct(summary?.roi)],
    ['退水', `${moneyText(summary?.rebate)}${summary?.unknownRebateSettlements ? '（部分未拆分）' : ''}`],
    ['隔離舊紀錄', summary?.quarantined ?? 0],
  ];
  return <div className="ledgerSummary">
    {values.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}
    <div className="originalPriceSummary"><span>原下注盤優劣</span><strong>{originalPriceSummary == null ? '計算中…' : originalPriceSummary.unavailable ? '暫時無法計算' : !originalPriceSummary.eligible ? '無有效下注紀錄' : originalPriceSummary.unsupported === originalPriceSummary.eligible ? `此聯盟尚未接入盤口比較（${originalPriceSummary.unsupported} 筆）` : !originalPriceSummary.comparable ? `尚無可比較盤口（${originalPriceSummary.missingReference} 筆缺資料）` : <>已比較 {originalPriceSummary.comparable}｜<b className="positive">優 {originalPriceSummary.better}</b>｜<b className="negative">劣 {originalPriceSummary.worse}</b></>}</strong>{originalPriceSummary?.comparable > 0 && <small className="muted">相同 {originalPriceSummary.equivalent}｜混合 {originalPriceSummary.mixed}｜尚缺資料 {originalPriceSummary.missingReference}｜未支援比較 {originalPriceSummary.unsupported}</small>}</div>
  </div>;
}

function BreakdownButton({ label, summary, active = false, onClick }) {
  return <button className={`breakdownButton ${active ? 'active' : ''}`} onClick={onClick}>
    <span>{label}</span>
    <b>{summary?.bets ?? 0} 注｜{summary?.settled ?? 0} 已結算</b>
    <small>{summary?.wins ?? 0}勝／{summary?.losses ?? 0}敗／{summary?.pushes ?? 0}走｜部分贏 {summary?.halfWins ?? 0}／部分輸 {summary?.halfLosses ?? 0}｜有效勝率 {pct(summary?.winRate)}</small>
    <strong className={Number(summary?.netPnl || 0) >= 0 ? 'positive' : 'negative'}>{moneyText(summary?.netPnl)}</strong>
  </button>;
}

function BetLedgerDashboard({ bets, cloudLedgerStatus, cloudLedgerBusy, settlementNotice, onRetryLedger, period, setPeriod, selectedLeague, setSelectedLeague, selectedMarket, setSelectedMarket, refreshSettlements, onCancel }) {
  const eplLedger = useSoccerPerformanceLedger('EPL', requestJSON);
  const uclLedger = useSoccerPerformanceLedger('UCL', requestJSON);
  const soccerLedgerFor = bet => bet.league === 'EPL' ? eplLedger : uclLedger;
  const [nbaLedger, setNbaLedger] = useState({ bets: [], state: 'loading', error: '', invalidRecords: 0 });
  const [nbaLedgerBusy, setNbaLedgerBusy] = useState(false);
  const [nbaSettlementNotice, setNbaSettlementNotice] = useState('');
  const nbaLedgerBusyRef = useRef(false);
  const nbaLedgerMountedRef = useRef(false);
  const loadNbaLedger = useCallback(async ({ settle = false } = {}) => {
    if (nbaLedgerBusyRef.current) return;
    nbaLedgerBusyRef.current = true;
    setNbaLedgerBusy(true);
    try {
      if (settle) {
        const result = await requestJSON('/api/nba/performance', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'settle' }),
        }, 60000);
        if (nbaLedgerMountedRef.current) setNbaSettlementNotice(`NBA：本次核對 ${result.summary.checked} 筆，新增結算 ${result.summary.settled} 筆，待確認 ${result.summary.pending} 筆${result.summary.deferred ? `，另 ${result.summary.deferred} 筆待下次核對` : ''}。`);
      }
      const result = await loadNbaPerformanceLedger(requestJSON);
      if (nbaLedgerMountedRef.current) setNbaLedger({ bets: result.bets, state: 'ready', error: '', invalidRecords: result.pagination.invalidRecords });
      return result;
    } catch (cause) {
      if (nbaLedgerMountedRef.current) setNbaLedger(old => ({ ...old, state: 'unavailable', error: cause?.message || 'NBA 永久帳本暫時無法讀取。' }));
    } finally {
      nbaLedgerBusyRef.current = false;
      if (nbaLedgerMountedRef.current) setNbaLedgerBusy(false);
    }
  }, []);
  useEffect(() => {
    nbaLedgerMountedRef.current = true;
    void loadNbaLedger();
    const refresh = () => { if (document.visibilityState === 'visible') void loadNbaLedger(); };
    const timer = window.setInterval(refresh, CLOUD_LEDGER_VISIBLE_REFRESH_MS);
    document.addEventListener('visibilitychange', refresh);
    return () => { nbaLedgerMountedRef.current = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', refresh); };
  }, [loadNbaLedger]);
  const allBets = useMemo(() => [...bets, ...nbaLedger.bets, ...eplLedger.bets, ...uclLedger.bets]
    .sort((left, right) => Date.parse(right.placedAt || 0) - Date.parse(left.placedAt || 0)), [bets, nbaLedger.bets, eplLedger.bets, uclLedger.bets]);
  const ledgerStates = { baseball: cloudLedgerStatus?.state, nba: nbaLedger.state, epl: eplLedger.state, ucl: uclLedger.state };
  const statsReady = performanceStatsReady(selectedLeague, ledgerStates);
  const allLedgersReady = performanceStatsReady('ALL', ledgerStates);
  const ledgerBusy = cloudLedgerBusy || nbaLedgerBusy || eplLedger.busy || uclLedger.busy;
  async function refreshAllSettlements() {
    await Promise.allSettled([refreshSettlements('', { force: true }), loadNbaLedger({ settle: true }), eplLedger.load({ settle: true }), uclLedger.load({ settle: true })]);
  }
  async function cancelLedgerBet(bet) {
    if (isSoccerPerformanceBet(bet)) return soccerLedgerFor(bet).changeStatus(bet, 'cancel');
    if (!isNbaPerformanceBet(bet)) return onCancel(bet);
    if (nbaLedgerBusyRef.current || nbaLedger.state !== 'ready' || bet.status !== 'OPEN') return;
    if (!window.confirm(`確定取消這筆 NBA 網站紀錄？\n${bet.pick}｜${waterText(bet.water)}`)) return;
    nbaLedgerBusyRef.current = true; setNbaLedgerBusy(true);
    try {
      const receipt = await requestJSON('/api/nba/bet-records', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', id: bet.nativeRecordId }),
      }, 30000);
      if (receipt.persistence !== 'durable_database' || receipt.record?.id !== bet.nativeRecordId || receipt.record?.status !== 'CANCELLED') throw new Error('NBA 取消狀態尚未確認。');
      const result = await loadNbaPerformanceLedger(requestJSON);
      if (!result.bets.some(row => row.id === bet.id && row.status === 'CANCELLED')) throw new Error('NBA 永久帳本尚未讀回取消狀態。');
      if (nbaLedgerMountedRef.current) setNbaLedger({ bets: result.bets, state: 'ready', error: '', invalidRecords: result.pagination.invalidRecords });
    } catch (cause) {
      if (nbaLedgerMountedRef.current) setNbaLedger(old => ({ ...old, state: 'unavailable', error: cause.message }));
    } finally {
      nbaLedgerBusyRef.current = false;
      if (nbaLedgerMountedRef.current) setNbaLedgerBusy(false);
    }
  }
  const [detailPage, setDetailPage] = useState(0);
  const [priceFeed, setPriceFeed] = useState({});
  const [priceFeedChecked, setPriceFeedChecked] = useState(false);
  const [priceFeedError, setPriceFeedError] = useState('');
  const [originalPriceSummaryState, setOriginalPriceSummaryState] = useState(null);
  const priceFeedBusyRef = useRef(false);
  const priceFeedRetryAtRef = useRef(0);
  const leagueHistory = useMemo(() => selectedLeague === 'ALL'
    ? allBets
    : allBets.filter(bet => performanceLeagueId(bet?.league) === selectedLeague), [allBets, selectedLeague]);
  const { rows: leagueBets, summary: leagueSummary, historyCount } = useMemo(
    () => summarizeBetPeriod(leagueHistory, period), [leagueHistory, period]);
  const filteredBets = useMemo(() => leagueBets.filter(bet => matchesBetStatMarket(bet, selectedMarket)), [leagueBets, selectedMarket]);
  const detailPageSize = 50;
  const detailPageCount = Math.max(1, Math.ceil(filteredBets.length / detailPageSize));
  const activeDetailPage = Math.min(detailPage, detailPageCount - 1);
  const detailBets = filteredBets.slice(activeDetailPage * detailPageSize, (activeDetailPage + 1) * detailPageSize);
  useEffect(() => { setDetailPage(0); }, [period, selectedLeague, selectedMarket]);
  const unclassifiedFirst5 = leagueBets.filter(bet => bet?.market === '上半大小' && first5TotalStatDirection(bet) == null).length;
  const unclassifiedFull = leagueBets.filter(bet => bet?.market === '全場大小' && fullTotalStatDirection(bet) == null).length;
  const summary = useMemo(() => selectedMarket === 'ALL'
    ? leagueSummary : summarizeBetLedger(filteredBets).overall, [filteredBets, selectedMarket, leagueSummary]);
  const originalPriceSummary = originalPriceSummaryState?.bets === filteredBets
    && originalPriceSummaryState?.prices === priceFeed ? originalPriceSummaryState.summary : null;
  useEffect(() => {
    let disposed = false;
    void summarizeOriginalBetPricesAsync(filteredBets, priceFeed, { cancelled: () => disposed })
      .then(summary => {
        if (!disposed && summary) setOriginalPriceSummaryState({ bets: filteredBets, prices: priceFeed, summary });
      }).catch(() => {
        if (!disposed) setOriginalPriceSummaryState({ bets: filteredBets, prices: priceFeed, summary: { unavailable: true } });
      });
    return () => { disposed = true; };
  }, [filteredBets, priceFeed]);
  const priceBetIds = useMemo(() => filteredBets
    .filter(bet => !isNativePerformanceBet(bet) && bet?.status === 'OPEN' && bet?.id)
    .slice(0, 300)
    .map(bet => bet.id), [filteredBets]);
  const priceRequestKey = priceBetIds.join('|');
  const periodLabel = BET_PERIODS.find(item => item.id === period)?.label || '全部';
  const leagueLabel = selectedLeague === 'ALL' ? '全部聯盟' : performanceLeagueConfig(selectedLeague).label;
  const marketLabel = betStatMarketLabel(selectedMarket);
  const chooseLeague = value => {
    setSelectedLeague(value);
    setSelectedMarket('ALL');
  };
  const choosePeriod = value => {
    setPeriod(value);
  };
  useEffect(() => {
    let disposed = false;
    setPriceFeed({});
    setPriceFeedError('');
    setPriceFeedChecked(priceBetIds.length === 0);
    if (!priceBetIds.length || cloudLedgerStatus?.state === 'unavailable') return () => { disposed = true; };
    const refresh = async () => {
      if (!cloudLedgerAutomaticRefreshAllowed({
        storageReady: true,
        tab: 'bets',
        visibilityState: document.visibilityState,
        busy: priceFeedBusyRef.current,
        now: Date.now(),
        retryAt: priceFeedRetryAtRef.current,
      })) return;
      priceFeedBusyRef.current = true;
      try {
        const data = await requestJSON('/api/bet-prices', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ betIds: priceBetIds }),
        }, 30_000);
        if (disposed) return;
        const next = {};
        for (const item of Array.isArray(data?.prices) ? data.prices : []) {
          if (item?.betId) next[item.betId] = item;
        }
        setPriceFeed(next);
        setPriceFeedError('');
        priceFeedRetryAtRef.current = 0;
      } catch (cause) {
        priceFeedRetryAtRef.current = Date.now() + cloudLedgerRetryDelay(cause);
        if (!disposed) setPriceFeedError('即時盤口比較暫未更新；輸贏統計仍依完整帳本顯示。');
        // Keep the ledger stable; an unavailable Reader comparison must not hide the bet.
      } finally {
        priceFeedBusyRef.current = false;
        if (!disposed) setPriceFeedChecked(true);
      }
    };
    refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = window.setInterval(refresh, BET_PRICE_REFRESH_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => { disposed = true; window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [priceRequestKey, cloudLedgerStatus?.state]);
  return <section className="panel ledgerPanel">
    <div className="panelHead"><div><span className="kicker">七聯盟整合帳本</span><h2>實際下注紀錄與績效</h2></div><button className="textButton" disabled={ledgerBusy || !allLedgersReady} onClick={refreshAllSettlements}>{ledgerBusy ? '帳本同步中…' : '更新全部賽果'}</button></div>
    {cloudLedgerStatus?.state === 'unavailable' && <div className="errorBox" role="alert"><strong>永久雲端帳本目前無法讀取</strong><br/>{cloudLedgerStatus.message}<br/>下方若顯示 0 注，只代表這台裝置沒有可用暫存，不代表資料庫內沒有紀錄；系統不會把失敗回應冒充空帳本。<button type="button" className="mini secondary" disabled={cloudLedgerBusy} onClick={onRetryLedger}>{cloudLedgerBusy ? '正在回讀帳本…' : '重新讀取帳本'}</button></div>}
    {nbaLedger.state === 'unavailable' && <div className="errorBox" role="alert">{nbaLedger.error} NBA 與全部聯盟統計尚未確認完整；保留先前明細。<button className="mini secondary" disabled={nbaLedgerBusy} onClick={() => loadNbaLedger()}>重新讀取 NBA</button></div>}
    {[['EPL', eplLedger], ['UCL', uclLedger]].map(([id, ledger]) => <div key={id}>
      {ledger.state === 'unavailable' && <div className="errorBox" role="alert">{ledger.error} {id} 與全部聯盟統計尚未確認完整；保留先前明細。<button className="mini secondary" disabled={ledger.busy} onClick={() => ledger.load()}>重新讀取 {id}</button></div>}
      {ledger.invalidRecords > 0 && <p role="alert">{id} 有 {ledger.invalidRecords} 筆原始紀錄無法驗證，已隔離，未納入績效。</p>}
      {ledger.notice && <p role="status">{ledger.notice}</p>}
    </div>)}
    {nbaSettlementNotice && <p role="status">{nbaSettlementNotice}</p>}
    {settlementNotice && <p role="status">{settlementNotice}</p>}
    {priceFeedError && <p role="status">{priceFeedError}</p>}
    {nbaLedger.invalidRecords > 0 && <p role="alert">NBA 有 {nbaLedger.invalidRecords} 筆原始紀錄無法驗證，已隔離，未納入績效。</p>}
    <div className="periodTabs ledgerPeriodTabs" aria-label="下注期間">
      {BET_PERIODS.map(item => <button key={item.id} aria-pressed={period === item.id} className={period === item.id ? 'active' : ''} onClick={() => choosePeriod(item.id)}>{item.label}</button>)}
    </div>
    <div className="ledgerPath">{periodLabel}｜{leagueLabel}｜{marketLabel}</div>
    {statsReady ? <SummaryCards summary={summary} originalPriceSummary={originalPriceSummary}/> : <p role="status">{ledgerBusy || [nbaLedger.state, eplLedger.state, uclLedger.state].includes('loading') ? '帳本同步中，完成後顯示完整績效。' : '帳本尚未完整讀取，暫不顯示合計。'}</p>}

    {statsReady && summary.unknownOutcomeSettlements > 0 && <p className="muted">有 {summary.unknownOutcomeSettlements} 筆結算缺少完整輸贏比例，其中 {summary.selfReportedSettlements} 筆為帳戶自行申報損益。損益與 ROI 保留已確認金額；有效勝率只計有完整輸贏比例的紀錄。未拆分退水已包含在自行申報淨盈虧。</p>}
    <div className="ledgerSectionHead"><h3>1. 選擇聯盟範圍</h3></div>
    <div className="leagueScopeTabs" aria-label="聯盟統計範圍">
      <button className={selectedLeague === 'ALL' ? 'active' : ''} onClick={() => chooseLeague('ALL')}>全部聯盟</button>
      {PERFORMANCE_LEAGUE_IDS.map(id => <button key={id} aria-pressed={selectedLeague === id} className={selectedLeague === id ? 'active' : ''} onClick={() => chooseLeague(id)}>{id}<small>{performanceLeagueConfig(id).shortLabel}</small></button>)}
    </div>

    <div className="ledgerSectionHead"><h3>2. {leagueLabel}｜四種市場輸贏</h3>{selectedMarket !== 'ALL' && <button className="textButton" onClick={() => setSelectedMarket('ALL')}>回全部市場</button>}</div>
    {statsReady && <>
    <div className="ledgerPeriodScope">
      <span>{period === 'ALL' ? '全部期間' : periodLabel} · {leagueSummary.bets} 注（依台北下注時間）</span>
      {historyCount > 0 && <button type="button" className="mini secondary" onClick={() => {
        setSelectedMarket('ALL');
        choosePeriod('ALL');
      }}>查看全部 {historyCount} 注</button>}
    </div>
    <div className="breakdownGrid marketBreakdown">
      {MARKET_ORDER.map(market => {
        const rows = leagueBets.filter(bet => bet?.market === market);
        return <BreakdownButton key={market} label={market} active={selectedMarket === market} summary={summarizeBetLedger(rows).overall} onClick={() => setSelectedMarket(selectedMarket === market ? 'ALL' : market)}/>;
      })}
    </div>

    {RUNLINE_STAT_GROUPS.map(group => {
      const unclassified = leagueBets.filter(bet => bet?.market === group.market && runlineStatRole(bet) == null).length;
      return <div key={group.market}>
        <div className="ledgerSectionHead"><h3>{group.label}讓分／受讓｜獨立統計</h3></div>
        <p className="muted">依下注當時盤口分開顯示讓分隊、受讓隊；0 分盤（含尾數）另列平手盤，不以主客隊判定。沿用相同日期、聯盟及結算規則，保留上方合計，不重複計入總計。</p>
        <div className="breakdownGrid marketBreakdown" aria-label={`${group.label}讓分受讓平手盤獨立統計`}>
          {group.filters.map(({ id, label }) => {
            const rows = leagueBets.filter(bet => matchesBetStatMarket(bet, id));
            return <BreakdownButton key={id} label={label} active={selectedMarket === id} summary={summarizeBetLedger(rows).overall} onClick={() => setSelectedMarket(selectedMarket === id ? 'ALL' : id)}/>;
          })}
        </div>
        {group.market === '全場讓分' && ['ALL', 'NBA'].includes(selectedLeague)
          && ['ALL', group.market, 'FULL_RUNLINE_STAT_GIVING'].includes(selectedMarket)
          && <NbaGivingScoreBreakdown bets={filteredBets} scope={`${period}|${selectedLeague}|${selectedMarket}`}/>}
        {unclassified > 0 && <p className="muted">{unclassified} 筆{group.market}紀錄的盤口缺失或類型衝突：保留在合計與原明細，不擅自歸類。</p>}
      </div>;
    })}

    <div className="ledgerSectionHead"><h3>全場大小分｜獨立統計</h3></div>
    <p className="muted">上方「全場大小」合計保留；下方分開顯示大分、小分，沿用相同日期、聯盟及結算規則，不重複計入總計。</p>
    <div className="breakdownGrid marketBreakdown" aria-label="全場大分小分獨立統計">
      {FULL_TOTAL_STAT_FILTERS.map(({ id, label }) => {
        const rows = leagueBets.filter(bet => matchesBetStatMarket(bet, id));
        return <BreakdownButton key={id} label={label} active={selectedMarket === id} summary={summarizeBetLedger(rows).overall} onClick={() => setSelectedMarket(selectedMarket === id ? 'ALL' : id)}/>;
      })}
    </div>
    {unclassifiedFull > 0 && <p className="muted">{unclassifiedFull} 筆全場大小紀錄的方向缺失或衝突：保留在合計與原明細，不擅自歸入大分或小分。</p>}

    <div className="ledgerSectionHead"><h3>上半場大小分｜獨立統計</h3></div>
    <p className="muted">上方「上半大小」合計保留；下方分開顯示大分、小分，沿用相同日期、聯盟及結算規則，不重複計入總計。</p>
    <div className="breakdownGrid marketBreakdown" aria-label="上半場大分小分獨立統計">
      {FIRST5_TOTAL_STAT_FILTERS.map(({ id, label }) => {
        const rows = leagueBets.filter(bet => matchesBetStatMarket(bet, id));
        return <BreakdownButton key={id} label={label} active={selectedMarket === id} summary={summarizeBetLedger(rows).overall} onClick={() => setSelectedMarket(selectedMarket === id ? 'ALL' : id)}/>;
      })}
    </div>
    {unclassifiedFirst5 > 0 && <p className="muted">{unclassifiedFirst5} 筆上半大小紀錄的方向缺失或衝突：保留在合計與原明細，不擅自歸入大分或小分。</p>}
    </>}

    <div className="ledgerSectionHead ledgerDetailsHead">
      <h3>3. 下注明細</h3>
      <span>不可變帳本｜{statsReady ? <>{filteredBets.length} 筆紀錄{summary.cancelled > 0 && `（含 ${summary.cancelled} 筆已取消）`}</> : '帳本尚未完整讀取'}</span>
    </div>
    {detailPageCount > 1 && <nav className="periodTabs" aria-label="下注明細分頁"><button disabled={activeDetailPage === 0} onClick={() => setDetailPage(activeDetailPage - 1)}>上一頁</button><span role="status">第 {activeDetailPage + 1}／{detailPageCount} 頁｜每頁 {detailPageSize} 筆｜總計含全部紀錄</span><button disabled={activeDetailPage === detailPageCount - 1} onClick={() => setDetailPage(activeDetailPage + 1)}>下一頁</button></nav>}
    {filteredBets.length ? detailBets.map(bet => <div className="betRow" key={bet.id}>
      <div><strong><span className="leagueBadge inline">{bet.league}</span>{translateTeamText(bet.pick)}｜{waterText(bet.water)}</strong><span>{translateTeamText(bet.matchup)}｜{bet.market}｜{hasUnverifiedFirst5Settlement(bet) ? '舊賽果待核驗' : statusText(bet.status)}{bet.status === 'SETTLED' && !hasUnverifiedFirst5Settlement(bet) && bet.settlement?.outcome ? `｜${outcomeText(bet.settlement.outcome)}` : ''}</span><small>下注：{localTime(bet.placedAt)}｜{Number(bet.stake || 0).toLocaleString()}元｜{isNativePerformanceBet(bet) ? '本人申報原始紀錄' : `下注時 ${compactModelMetrics(bet)}`}｜{hasUnverifiedFirst5Settlement(bet) ? '原始下注保留；缺少正式上半比分，暫不納入結算績效' : String(bet.performanceEligibility || '').startsWith('EXCLUDED_') ? '不可驗證舊紀錄：不納入績效' : isNativePerformanceBet(bet) ? (bet.settlement?.source === 'SELF_REPORTED_USER_CONFIRMED' ? '帳戶自行申報損益｜未推定勝負' : '實際紀錄績效｜未納入模型驗證') : '實際下注績效已收錄｜S分數僅作影子分組'}</small>
      {isNbaPerformanceBet(bet) && <NbaBetAnalysisEvidence bet={bet}/>}
      {!isNativePerformanceBet(bet) && <BetPriceComparison bet={bet} currentRow={priceFeed[bet.id]?.current || null} closingRow={priceFeed[bet.id]?.closing || null} readerChecked={priceFeedChecked} showExactLabel/>}</div>
      <div className="betRowResult"><strong>{hasUnverifiedFirst5Settlement(bet) ? '舊賽果待核驗' : bet.status === 'SETTLED' ? moneyText(bet.settlement?.netProfit) : bet.status === 'CANCELLED' ? '已取消' : bet.status === 'MANUAL_REVIEW' ? '需確認賽果' : '待結算'}</strong>{bet.status !== 'SETTLED' && (bet.settlementError || bet.lastResultError) && <small className="settlementPendingReason">{bet.settlementError || bet.lastResultError}</small>}{bet.status === 'OPEN' && Number.isFinite(Date.parse(bet.gameDate || '')) && Date.now() < Date.parse(bet.gameDate) && <button className="mini cancel" disabled={isSoccerPerformanceBet(bet) ? soccerLedgerFor(bet).busy || soccerLedgerFor(bet).state !== 'ready' : isNbaPerformanceBet(bet) ? nbaLedgerBusy || nbaLedger.state !== 'ready' : cloudLedgerBusy || cloudLedgerStatus?.state !== 'ready'} onClick={() => cancelLedgerBet(bet)}>取消下注</button>}{isSoccerPerformanceBet(bet) && bet.status === 'CANCELLED' && <button className="mini secondary" disabled={soccerLedgerFor(bet).busy || soccerLedgerFor(bet).state !== 'ready'} onClick={() => soccerLedgerFor(bet).changeStatus(bet, 'restore')}>重新紀錄下注</button>}<small>下注證據永久保留；取消只變更狀態，不會刪除</small></div>
    </div>) : <div className="emptySmall">{statsReady ? '這個篩選範圍目前沒有下注紀錄。' : '帳本尚未完整同步。'}</div>}
  </section>;
}

function ScorePerformanceMetrics({ summary, compact = false }) {
  if (compact) return <>
    <b>{summary?.bets ?? 0} 注</b>
    <span>勝率 {pct(summary?.winRate)}</span>
    <span>ROI {pct(summary?.roi)}</span>
  </>;
  const rows = [
    ['下注數', summary?.bets ?? 0],
    ['已結算', summary?.settled ?? 0],
    ['勝', summary?.wins ?? 0],
    ['敗', summary?.losses ?? 0],
    ['走', summary?.pushes ?? 0],
    ['部分贏／部分輸', `${summary?.halfWins ?? 0}／${summary?.halfLosses ?? 0}`],
    ['有效勝率', pct(summary?.winRate)],
    ['總本金', moneyText(summary?.totalStake)],
    ['退水', moneyText(summary?.rebate)],
    ['淨利', moneyText(summary?.netPnl)],
    ['ROI', pct(summary?.roi)],
  ];
  return <div className="scoreBucketMetrics">{rows.map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>;
}

function ScorePerformanceDashboard({ bets, cloudLedgerStatus }) {
  const [detailPage, setDetailPage] = useState(0);
  const [period, setPeriod] = useState('ALL');
  const [selectedLeague, setSelectedLeague] = useState('ALL');
  const [selectedMarket, setSelectedMarket] = useState('ALL');
  const [selectedBucket, setSelectedBucket] = useState('ALL');
  const [modelVersion, setModelVersion] = useState('ALL');
  const [dataVersion, setDataVersion] = useState('ALL');
  const [dataQuality, setDataQuality] = useState('ALL');
  const report = useMemo(() => buildScorePerformanceReport(bets, {
    period,
    league: selectedLeague,
    market: selectedMarket,
    modelVersion, dataVersion, dataQuality,
  }), [bets, period, selectedLeague, selectedMarket, modelVersion, dataVersion, dataQuality]);
  const details = useMemo(() => filterScorePerformanceDetails(bets, {
    period,
    league: selectedLeague,
    market: selectedMarket,
    modelVersion, dataVersion, dataQuality,
    bucketId: selectedBucket,
  }), [bets, period, selectedLeague, selectedMarket, selectedBucket, modelVersion, dataVersion, dataQuality]);
  const detailPageSize = 50;
  const detailPageCount = Math.max(1, Math.ceil(details.length / detailPageSize));
  const activeDetailPage = Math.min(detailPage, detailPageCount - 1);
  const detailBets = details.slice(activeDetailPage * detailPageSize, (activeDetailPage + 1) * detailPageSize);
  useEffect(() => { setDetailPage(0); }, [period, selectedLeague, selectedMarket, selectedBucket, modelVersion, dataVersion, dataQuality]);
  const periodLabel = BET_PERIODS.find(item => item.id === period)?.label || '全部';
  const leagueLabel = selectedLeague === 'ALL' ? '全部聯盟' : selectedLeague;
  const marketLabel = selectedMarket === 'ALL' ? '全部市場' : selectedMarket;
  const bucketLabel = selectedBucket === 'ALL'
    ? '全部分數區間'
    : selectedBucket === 'NO_SCORE'
      ? '無分數資料'
      : selectedBucket === 'OUTSIDE_RANGE'
        ? '不在指定區間'
        : SCORE_BUCKETS.find(item => item.id === selectedBucket)?.label || '全部分數區間';
  const choosePeriod = value => {
    setPeriod(value);
    setSelectedBucket('ALL');
  };
  const chooseLeague = value => {
    setSelectedLeague(value);
    setSelectedBucket('ALL');
  };
  const chooseMarket = value => {
    setSelectedMarket(value);
    setSelectedBucket('ALL');
  };
  const selectCell = (bucketId, market) => {
    setSelectedBucket(bucketId);
    setSelectedMarket(market);
  };

  return <section className="panel scorePerformancePanel">
    <div className="panelHead"><div><span className="kicker">只讀實際下注帳本</span><h2>S 分數績效</h2></div><span className="state shadow">觀察介面｜不回寫模型</span></div>
    <div className="scorePerformanceNotice">只使用每筆實際下注當下永久保存的 S 分數。未保存有效分數的舊資料不補值；本頁不會觸發結算、修改帳本或改變 S、W、R、EV、Robust EV。</div>
    {cloudLedgerStatus?.state === 'unavailable' && <div className="errorBox" role="alert"><strong>永久雲端帳本目前無法讀取</strong><br/>{cloudLedgerStatus.message}<br/>目前畫面不會把讀取失敗冒充成 0 注。</div>}

    <div className="periodTabs" aria-label="分數績效期間">
      {BET_PERIODS.map(item => <button key={item.id} className={period === item.id ? 'active' : ''} onClick={() => choosePeriod(item.id)}>{item.label}</button>)}
    </div>
    <div className="leagueScopeTabs" aria-label="分數績效聯盟">
      <button className={selectedLeague === 'ALL' ? 'active' : ''} onClick={() => chooseLeague('ALL')}>全部</button>
      {LEAGUE_IDS.map(id => <button key={id} className={selectedLeague === id ? 'active' : ''} onClick={() => chooseLeague(id)}>{id}<small>{leagueConfig(id).shortLabel}</small></button>)}
    </div>
    <div className="scoreMarketTabs" aria-label="分數績效市場">
      <button className={selectedMarket === 'ALL' ? 'active' : ''} onClick={() => chooseMarket('ALL')}>全部市場</button>
      {SCORE_PERFORMANCE_MARKETS.map(market => <button key={market} className={selectedMarket === market ? 'active' : ''} onClick={() => chooseMarket(market)}>{market}</button>)}
    </div>
    <div className="performanceEvidenceFilters">
      <label>模型版本<select aria-label="績效模型版本" value={modelVersion} onChange={event => { setModelVersion(event.target.value); setSelectedBucket('ALL'); }}><option value="ALL">全部模型版本</option>{report.availableVersions.modelVersion.map(value => <option key={value} value={value}>{value === 'UNKNOWN' ? '未保存版本' : value}</option>)}</select></label>
      <label>資料版本<select aria-label="績效資料版本" value={dataVersion} onChange={event => { setDataVersion(event.target.value); setSelectedBucket('ALL'); }}><option value="ALL">全部資料版本</option>{report.availableVersions.dataVersion.map(value => <option key={value} value={value}>{value === 'UNKNOWN' ? '未保存版本' : value}</option>)}</select></label>
      <label>資料品質<select aria-label="績效資料品質" value={dataQuality} onChange={event => { setDataQuality(event.target.value); setSelectedBucket('ALL'); }}><option value="ALL">全部品質狀態</option>{Object.entries(QUALITY_GROUPS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
    </div>
    <details className="details performanceAttribution"><summary>版本與資料品質績效比較</summary>
      <p>使用目前篩選內所有合格實際下注，包含無 S 分數紀錄。品質分類只涵蓋核心人員資料；未保存證據的舊紀錄列為未知。同場多筆下注另列比賽數，不能視為獨立樣本。分組差異不代表因果或新版已改善。</p>
      <h4>模型與資料版本</h4><div className="performanceEvidenceGrid">{report.attribution.versions.map(row => <article key={row.key}><strong>{row.modelVersion === 'UNKNOWN' ? '未保存模型版本' : row.modelVersion}</strong><small>資料：{row.dataVersion === 'UNKNOWN' ? '未保存版本' : row.dataVersion}｜{row.uniqueGames} 場比賽</small><ScorePerformanceMetrics summary={row.summary}/></article>)}</div>
      <h4>資料品質</h4><div className="performanceEvidenceGrid">{report.attribution.quality.map(row => <article key={row.key}><strong>{row.label}</strong><small>{row.uniqueGames} 場比賽</small><ScorePerformanceMetrics summary={row.summary}/></article>)}</div>
    </details>
    <div className="ledgerPath">{periodLabel}｜{leagueLabel}｜{marketLabel}｜{bucketLabel}</div>

    <div className="ledgerSectionHead"><h3>1. S 分數績效比較</h3><span>未結算只計下注數</span></div>
    <div className="scoreBucketGrid">
      {report.buckets.map(bucket => <button key={bucket.id} className={`scoreBucketCard ${selectedBucket === bucket.id ? 'active' : ''}`} onClick={() => setSelectedBucket(selectedBucket === bucket.id ? 'ALL' : bucket.id)}>
        <div className="scoreBucketHead"><strong>{bucket.label}</strong><span>已結算 {bucket.summary.settled}</span></div>
        <ScorePerformanceMetrics summary={bucket.summary}/>
        {scorePerformanceSampleLabel(bucket.summary) && <em>樣本不足｜僅提示，不調整任何數值</em>}
      </button>)}
    </div>
    <div className="scoreDataExceptions">
      <button className={selectedBucket === 'NO_SCORE' ? 'active' : ''} onClick={() => setSelectedBucket(selectedBucket === 'NO_SCORE' ? 'ALL' : 'NO_SCORE')}><strong>無分數資料</strong><span>{report.noScore.recordCount} 筆｜不猜測、不補值、不納入四區間</span></button>
      {report.outsideRange.recordCount > 0 && <button className={selectedBucket === 'OUTSIDE_RANGE' ? 'active' : ''} onClick={() => setSelectedBucket(selectedBucket === 'OUTSIDE_RANGE' ? 'ALL' : 'OUTSIDE_RANGE')}><strong>不在指定區間</strong><span>{report.outsideRange.recordCount} 筆有效分數｜不混入四區間</span></button>}
    </div>

    <div className="ledgerSectionHead"><h3>2. 四市場 × S 分數矩陣</h3><span>注數／勝率／ROI</span></div>
    <div className="scoreMatrixDesktop">
      <table><thead><tr><th>S 分數</th>{SCORE_PERFORMANCE_MARKETS.map(market => <th key={market}>{market}</th>)}<th>全部</th></tr></thead>
        <tbody>{report.matrix.map(row => <tr key={row.id}><th>{row.label}</th>{SCORE_PERFORMANCE_MARKETS.map(market => <td key={market}><button className={selectedBucket === row.id && selectedMarket === market ? 'active' : ''} onClick={() => selectCell(row.id, market)}><ScorePerformanceMetrics summary={row.markets[market]} compact/></button></td>)}<td><button className={selectedBucket === row.id && selectedMarket === 'ALL' ? 'active' : ''} onClick={() => selectCell(row.id, 'ALL')}><ScorePerformanceMetrics summary={row.total} compact/></button></td></tr>)}</tbody>
      </table>
    </div>
    <div className="scoreMatrixMobile">
      {report.matrix.map(row => <article key={row.id}><h4>{row.label}</h4><div>{[...SCORE_PERFORMANCE_MARKETS, 'ALL'].map(market => {
        const summary = market === 'ALL' ? row.total : row.markets[market];
        const label = market === 'ALL' ? '全部' : market;
        return <button key={market} className={selectedBucket === row.id && selectedMarket === market ? 'active' : ''} onClick={() => selectCell(row.id, market)}><strong>{label}</strong><ScorePerformanceMetrics summary={summary} compact/></button>;
      })}</div></article>)}
    </div>

    <div className="ledgerSectionHead"><h3>3. 符合條件的下注明細</h3><span>{details.length} 筆｜直接讀取原帳本</span></div>
    {detailPageCount > 1 && <nav className="periodTabs" aria-label="分數績效明細分頁"><button disabled={activeDetailPage === 0} onClick={() => setDetailPage(activeDetailPage - 1)}>上一頁</button><span role="status">第 {activeDetailPage + 1}／{detailPageCount} 頁｜每頁 {detailPageSize} 筆｜統計含全部符合條件紀錄</span><button disabled={activeDetailPage === detailPageCount - 1} onClick={() => setDetailPage(activeDetailPage + 1)}>下一頁</button></nav>}
    {details.length ? detailBets.map(bet => <div className="betRow scorePerformanceBetRow" key={bet.id}>
      <div><strong><span className="leagueBadge inline">{bet.league}</span>{scorePerformanceScoreForBet(bet) != null ? `S ${scorePerformanceScoreForBet(bet).toFixed(1)}｜` : 'S —｜'}{translateTeamText(bet.pick)}｜{waterText(bet.water)}</strong><span>{translateTeamText(bet.matchup)}｜{bet.market}｜{hasUnverifiedFirst5Settlement(bet) ? '舊賽果待核驗' : statusText(bet.status)}{bet.status === 'SETTLED' && !hasUnverifiedFirst5Settlement(bet) && bet.settlement?.outcome ? `｜${outcomeText(bet.settlement.outcome)}` : ''}</span><small>下注：{localTime(bet.placedAt)}｜本金 {moneyText(bet.stake)}｜下注時 {compactModelMetrics(bet)}</small></div>
      <div className="betRowResult"><strong>{bet.status === 'SETTLED' && !hasUnverifiedFirst5Settlement(bet) ? moneyText(bet.settlement?.netProfit) : '未列入已結算績效'}</strong><small>原始帳本唯讀顯示</small><small>模型：{savedVersionForBet(bet) === 'UNKNOWN' ? '未保存版本' : savedVersionForBet(bet)}</small><small>資料：{savedVersionForBet(bet, 'dataVersion') === 'UNKNOWN' ? '未保存版本' : savedVersionForBet(bet, 'dataVersion')}｜{QUALITY_GROUPS[qualityGroupForBet(bet)]}</small></div>
    </div>) : <div className="emptySmall">目前篩選條件沒有可顯示的下注紀錄。</div>}
  </section>;
}

function diagnosticVerdict(row, formulaScore, qaPassed, leagueValidated, game) {
  const researchPolicy = marketResearchRestriction(row, game);
  if (researchPolicy) return { icon: '🧪', label: researchPolicy.label, ranking: false, reason: researchPolicy.reason };
  const weightedEV = modelEvValue(row);
  const robustEV = robustEvValue(row);
  const dataQualityWarningOnly = row?.scoreBreakdown?.dataQualityWarningOnly === true;
  if (row?.evCalibration?.qualified !== true && !dataQualityWarningOnly) return { icon: '⚠️', label: '模型評分阻擋', ranking: false, reason: row?.evCalibration?.reasons?.[0] || 'Reader、核心資料或數學未通過' };
  if (formulaScore == null) return { icon: '⛔', label: '無法評分', ranking: false, reason: '缺少合法水位或雙EV' };
  if (!leagueValidated) return { icon: '⚠️', label: '聯盟模型未驗證', ranking: false, reason: '不列排名' };
  if (!qaPassed && !dataQualityWarningOnly) return { icon: '⚠️', label: '資料QA阻擋', ranking: false, reason: '不列排名' };
  if (!Number.isFinite(weightedEV) || weightedEV <= 0) return { icon: '⚪', label: 'PASS', ranking: false, reason: '模型W未大於0' };
  if (!Number.isFinite(robustEV) || robustEV <= 0) return { icon: '🟡', label: '觀察', ranking: false, reason: '模型穩健R未大於0' };
  if (formulaScore < 7.2) return { icon: '⚪', label: 'PASS', ranking: false, reason: '公式分數未達7.2' };
  if (row?.rankingQualified === false) return { icon: '🟡', label: '影子候選未進排名', ranking: false, reason: row?.rankingQualificationReason || '後端排名Gate未通過' };
  const scenarioWarning = wrGapExceedsReference(row?.evCalibration?.rawScenarioSpread) ? '；W/R差距超過5個百分點列警告' : '';
  if (formulaScore >= 8.5) return { icon: '🔥', label: '8.5級模型方向', ranking: true, reason: `雙EV為正、達8.5且既定高分條件完成${scenarioWarning}` };
  if (formulaScore >= 8.0) return { icon: '🟢', label: '8.0級模型方向', ranking: true, reason: `雙EV為正且達8.0${scenarioWarning}` };
  if (formulaScore >= 7.5) return { icon: '🟢', label: '7.5級模型方向', ranking: true, reason: `雙EV為正且達7.5${scenarioWarning}` };
  return { icon: '🟢', label: '7.2級模型方向', ranking: true, reason: `雙EV為正且達7.2${scenarioWarning}` };
}

function RankingDiagnostics({ entry, warnings }) {
  const { visible, details } = rankingWarningPresentation(warnings);
  const status = rankingStatusText(entry);
  return <>
    <small className="rankingMetrics"><span title="模型估計 EV">W {signedPct(entry.weightedEV)}</span><span title="保守估計 EV">R {signedPct(entry.robustEV)}</span></small>
    {status && <small className="warningText">{status}</small>}
    {visible.map(warning => <small className="warningText" key={warning}>⚠️ {warning}</small>)}
    {details.length > 0 && <details className="rankingDetails"><summary>檢查明細</summary>{details.map(note => <small key={note}>{note}</small>)}</details>}
  </>;
}

function ReaderRecovery({ action, onRecheck, busy = false }) {
  if (!['READER_UNVERIFIED', 'RECORD_RECHECK_REQUIRED', 'RECORD_QUEUE'].includes(action?.reasonCode) && !action?.failureMessage) return null;
  return <div className="readerRecovery" style={{ maxWidth: 260, width: '100%', fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
    <p role="status">{action.failureMessage || action.title}</p>
    {action.canRecheck && onRecheck && <button className="mini secondary" style={{ whiteSpace: 'normal', maxWidth: '100%' }} disabled={busy} onClick={onRecheck} title="手動重新驗證此場Reader盤口，必要時重算並保存新PIT；不會新增下注。">{busy ? '工作進行中' : '重新複核此場（必要時重算）'}</button>}
  </div>;
}

function PersonnelFreshness({ item, observation, now, onRecheck, busy = false, compact = false }) {
  const view = personnelFreshnessView(item, { observation, now });
  if (!view || (compact && !view.needsRecheck)) return null;
  return <div className={compact ? 'warningText' : 'sourceBanner'} data-personnel-status={view.status} style={{ flexWrap: 'wrap' }}>
    <span title={view.detail}>{view.label}</span>
    {view.needsRecheck && onRecheck && <button type="button" className="textButton" disabled={busy || ['running', 'queued'].includes(item.status)} onClick={() => onRecheck(item)} title={view.detail}>重新分析此場</button>}
  </div>;
}

function ResearchMarketBadge({ policy }) {
  return policy ? <div className="researchMarketBadge"><strong>🧪 {policy.label}</strong><span>{policy.reason} 原始 S、W、R 照常保存；不列候選，不代表模型優勢已獲驗證。</span></div> : null;
}

function researchLedgerActionText(action, policy) {
  return policy && action?.recordable && !action?.disabled && action?.kind !== 'cancel'
    ? '已自行下注？記帳'
    : action?.text;
}

function ResultRow({ row, game, limitations = [], onBet, onCancel, onRecheck, recoveryBusy = false, betState = null, action, now, inactiveNotice = '' }) {
  const researchPolicy = marketResearchRestriction(row, game);
  const actualLine = row.sourceType === 'ACTUAL_TW_CREDIT' && hasActualWater(row.water);
  const breakEven = actualLine ? breakEvenProbability(row.water, 0.015) : null;
  const modelEV = modelEvValue(row);
  const robustEV = robustEvValue(row);
  const storedFormulaScore = formulaScoreValue(row);
  const qaPassed = directionQaPassed(row);
  const leagueValidated = row?.scoreStatus !== 'LEAGUE_MODEL_NOT_VALIDATED';
  const dataQualityWarningOnly = row?.scoreBreakdown?.dataQualityWarningOnly === true;
  const calibrationBlocked = row?.evCalibration?.qualified !== true && !dataQualityWarningOnly;
  const calibrationReason = row?.evCalibration?.reasons?.[0] || 'Reader、核心資料或數學未通過';
  const qaFailures = scoreQaFailures(row);
  const formulaScore = storedFormulaScore;
  const auditWarnings = diagnosticWarnings(row);
  const externalAuditFresh = row?.marketVerification?.referencePriorEligible === true
    && referenceEvidenceFreshNow(row, now);
  const externalBookCount = Number(row?.marketVerification?.referenceConsensusBookCount || 0);
  const externalAuditText = externalAuditFresh
    ? `外部價格稽核：有資料｜${externalBookCount}家獨立莊家｜5分鐘內同賽事同期間同合約`
    : `外部價格稽核：無可用資料｜${row?.marketVerification?.priorIneligibleReason || '目前沒有可安全配對的同合約價格'}`;
  const tai888Gap = row?.tai888MarketProbabilityGap == null
    ? row?.rawMarketProbabilityGap
    : row.tai888MarketProbabilityGap;
  const marketGapText = tai888Gap != null && Number.isFinite(Number(tai888Gap))
    ? `｜模型/Tai888去水差距 ${pct(tai888Gap)}`
    : '';
  const scoreLabel = !leagueValidated || formulaScore == null ? '—' : formulaScore.toFixed(1);
  const verdict = diagnosticVerdict(row, formulaScore, qaPassed, leagueValidated, game);
  const scoreClass = researchPolicy ? 'researchOnlyScore' : formulaScore == null ? (qaPassed ? 'pass' : 'warning') : formulaScore >= 8.5 ? 'strongest' : formulaScore >= 7.2 ? 'candidate' : 'pass';
  const scoreMark = researchPolicy ? '🧪' : scoreIcon(formulaScore, qaPassed && !calibrationBlocked && leagueValidated);
  const qaReason = !leagueValidated
    ? '聯盟模型尚未驗證'
    : !qaPassed
      ? qaFailures.join('；') || '資料、數學或數值檢查未通過'
      : calibrationBlocked
        ? calibrationReason
        : '';
  const qaLabel = qaPassed && !calibrationBlocked ? 'PASS' : 'BLOCK';
  const rankText = verdict.ranking
    ? `是（${verdict.label}）`
    : `否（${verdict.reason}）`;
  const scoreTitle = `S分數 ${scoreLabel}｜模型估計EV W ${signedPct(modelEV)}｜保守估計 R ${signedPct(robustEV)}｜資料／數學QA ${qaLabel}｜排名資格 ${rankText}`;
  const probabilityDetail = `狀態模型等效條件勝率 ${pct(row.modelProbability)}（排除等效走水）｜等效贏 ${pct(row.equivalentWinProbability)}／等效輸 ${pct(row.equivalentLossProbability)}／等效走水 ${pct(row.equivalentPushProbability)}｜結算機率：全贏 ${pct(row.fullWinProbability)}／部分贏 ${pct(row.partialWinProbability)}／純走水 ${pct(row.pushProbability)}／混合中性 ${pct(row.mixedNeutralProbability)}／部分輸 ${pct(row.partialLossProbability)}／全輸 ${pct(row.fullLossProbability)}｜損益兩平 ${pct(breakEven)}｜W/R差距 ${pct(row.evCalibration?.rawScenarioSpread)}（含資料風險扣減）${marketGapText}`;
  const exact = betState?.exact || null;
  const latest = betState?.latest || null;
  return <div className={`scoreRow ${researchPolicy ? 'researchOnlyRow' : ''}`}>
    <div className={`score ${scoreClass}`} title={scoreTitle} aria-label={`S分數 ${scoreLabel}`}>
      <span style={{ display: 'block', fontSize: 9, lineHeight: 1.1 }}>S 分數</span>
      <strong className="scoreValue">{scoreMark} {scoreLabel}</strong>
    </div>
    <div className="scoreBody">
      <div className="scorePick">{translateTeamText(row.pick) || '水位未提供｜不評分'}</div>
      <ResearchMarketBadge policy={researchPolicy}/>
      <div className="scorePrice">信用盤水位 {waterText(row.water)}</div>
      <div className="scoreMeta"><strong>模型估計EV W {signedPct(modelEV)}｜保守估計 R {signedPct(robustEV)}</strong>{robustEV != null && robustEV <= 0 ? '｜觀察／不排名' : ''}</div>
      <div className={`qaLine ${qaLabel === 'BLOCK' ? 'pending' : ''}`}>資料／數學 QA：{qaLabel}{qaReason ? `（${qaReason}）` : ''}</div>
      <div className="qaLine">{externalAuditText}｜不影響W/R、S分數與排名</div>
      {!externalAuditFresh && <details className="details"><summary>外部稽核資料說明</summary><p>{externalVerificationExplanation(row?.marketVerification, externalAuditFresh)}</p></details>}
      <div className={`qaLine ${verdict.ranking ? '' : 'pending'}`}>{verdict.icon} 排名資格：{rankText}</div>
      {latest && <div className="scoreMeta">已下注 ✓｜原紀錄：{translateTeamText(latest.pick)}｜{waterText(latest.water)}</div>}
      {inactiveNotice && <div className="scoreMeta">新增紀錄狀態：{inactiveNotice}</div>}
      <div className="scoreMeta">{probabilityDetail}</div>
      {auditWarnings.map(warning => <div className="warningLine" key={warning}>⚠️ {warning}</div>)}
      {limitations.map(note => <div className="warningLine" key={note}>⚠️ 聯盟模型限制：{note} 此方向影響尚未量化。</div>)}
    </div>
    <div className="rowActions">
      {actualLine && <div>
        <button className={`mini ${action.kind === 'cancel' ? 'cancel' : latest ? 'recorded' : action.recordable ? researchPolicy ? 'researchLedger' : 'green' : 'unavailable'}`} disabled={action.disabled} title={action.title} onClick={() => action.kind === 'cancel' ? onCancel(latest) : onBet(row)}>{researchLedgerActionText(action, researchPolicy)}</button>
        <ReaderRecovery action={action} onRecheck={onRecheck} busy={recoveryBusy}/>
        {latest && <BetPriceComparison bet={latest} currentRow={row} game={game}/>} 
      </div>}
    </div>
  </div>;
}

function DirectionSlotRow({ row, game }) {
  const researchPolicy = marketResearchRestriction(row, game);
  const status = directionStatus(row);
  const blocked = status === 'BLOCKED';
  const statusLabel = status === 'UNOPENED' ? '尚未開盤'
    : blocked ? '資料異常｜此市場方向已封鎖'
      : '等待模型計算';
  const qaStateLabel = status === 'UNOPENED' ? '等待開盤'
    : blocked ? '資料檢查未通過｜停止評分'
      : '等待模型計算';
  const reason = [
    row?.reason,
    row?.statusReason,
    row?.error,
    ...(Array.isArray(row?.coverageErrors) ? row.coverageErrors : []),
    ...(Array.isArray(row?.errors) ? row.errors : []),
    ...(Array.isArray(row?.qa?.reasons) ? row.qa.reasons : []),
  ].filter(Boolean).filter((value, index, values) => values.indexOf(value) === index).join('；');
  return <div className="scoreRow">
    <div className={`score ${blocked ? 'warning' : 'pass'}`} aria-label="S分數尚未產生">
      <span style={{ display: 'block', fontSize: 9, lineHeight: 1.1 }}>S 分數</span>
      <strong className="scoreValue">—</strong>
    </div>
    <div className="scoreBody">
      <div className="scorePick">{directionLabel(row, game)}</div>
      <ResearchMarketBadge policy={researchPolicy}/>
      <div className="scorePrice">盤口／水位：{status === 'UNOPENED' ? '尚未開盤' : '—'}</div>
      <div className="scoreMeta"><strong>模型估計EV W —｜保守估計 R —</strong></div>
      <div className={`qaLine ${blocked ? 'pending' : ''}`}>資料／數學 QA：{qaStateLabel}{reason ? `（${reason}）` : ''}</div>
      <div className="qaLine pending">排名資格：否｜{researchPolicy ? `${researchPolicy.label}｜` : ''}{statusLabel}</div>
    </div>
  </div>;
}

function AnalysisDataAudit({ audit, persistence }) {
  const snapshotLink = persistence?.snapshotId && <p>快照：{persistence.confirmed ? '已保存' : '保存待確認'}｜<a href={`/api/pit-model-audit?snapshotId=${encodeURIComponent(persistence.snapshotId)}`} target="_blank" rel="noreferrer">查看查核</a></p>;
  if (!audit?.rows?.length) return <details className="details dataAudit"><summary>人員與資料｜未保存查核明細</summary><p>這份分析未保存逐項取得與使用紀錄。</p>{snapshotLink}</details>;
  const sourceTimeAudit = audit.sourceTimeAudit || (['NPB', 'KBO', 'CPBL'].includes(audit.league || persistence?.snapshotId?.split(':')[0]) ? { status: 'PENDING', rows: [], inputCutoffAt: null } : null);
  const umpire = umpireEvidenceView(audit);
  const supportingData = audit.supportingData?.filter(row => row.key !== 'umpire') || [];
  return <details className="details dataAudit">
    <summary>先發與打線｜{personnelAssignmentSummary(audit)}</summary>
    <p className="muted">以這次分析保存內容為準；當場人選與能力數據分開顯示。</p>
    <div className="dataAuditRows">{audit.rows.map(row => {
      const assignment = assignmentEvidenceView(row);
      const measurement = measurementEvidenceView(row);
      const isAssignment = ['starter', 'lineup'].includes(row.category);
      const badge = isAssignment ? assignment : { ...measurement, tone: measurement.status };
      const names = personnelNames(row);
      const innings = row.category === 'starter' ? inningsEvidenceView(row) : null;
      const usage = row.usageStatus === 'UNVERIFIED' ? '未保存逐欄聲明' : [row.usedInMean && '得分中心', row.usedInUncertainty && '不確定性'].filter(Boolean).join('、') || (row.usedInMean === false && row.usedInUncertainty === false ? '未使用／僅供診斷' : '未記錄');
      return <div className="dataAuditRow" key={row.id || row.key}>
        <div className="dataAuditHeading"><strong>{row.label}</strong><span className={`dataAuditStatus ${badge.tone}`}>{badge.label}</span></div>
        {isAssignment && <p><b>{row.category === 'starter' ? '當場先發' : '當場打線'}：</b>{assignment.label}｜<b>能力數據：</b>{measurement.label}</p>}
        {row.category === 'starter' && <p><b>保存人選：</b>{names.join('、') || '未保存'}{Number.isFinite(innings.value) ? `｜預估 ${innings.value.toFixed(2)} 局` : ''}</p>}
        {row.category === 'lineup' && <p>保存名單 {row.coverage?.identityCount ?? names.length}/{row.coverage?.expectedCount ?? '未保存'} 人</p>}
        {row.category === 'lineup' && <details><summary>查看打線與棒次（{names.length} 人）</summary>{row.modelBattingInputs?.length ? row.modelBattingInputs.map((player, index) => <p key={`${player.id || player.name}-${index}`}>{lineupOrderText(player, audit.league)}｜{player.name || player.id || '姓名未保存'}</p>) : <p>{names.join('、') || '未保存逐人打線'}</p>}</details>}
        {row.category === 'bullpen' && <BullpenEvidence row={row} league={audit.league}/>}
        <p><b>模型使用紀錄：</b>{usage}</p>
        <details><summary>數據、來源與使用明細</summary>
          <p><b>來源：</b>{row.source || '未提供'}｜取得 {row.observedAt ? localTime(row.observedAt) : '時間未保存'}｜統計截至 {row.asOf || '未保存'}</p>
          <p>{sourceLineageView(row)}；限保存的解析欄位，原始來源與賽前可得性另行核對。</p>
          {splitEvidenceNote(row) && <p>{splitEvidenceNote(row)}</p>}
          {innings && <p>{innings.historyStatus}｜方法：{innings.method || '未保存'}｜局數樣本：{innings.sampleGames ?? '未保存'} 場。{innings.note}</p>}
          {row.category === 'lineup' && <p>{lineupCoverageDisplay(row)} 打線指數：{row.metrics?.offensiveIndex ?? '未保存'}。數值為 1 不單獨證明實測能力中性。</p>}
          {row.category === 'bullpen' && <p>近期後援用量與覆蓋：{bullpenUsageText(row)}。缺值不代表 0 球或充分休息。</p>}
          <pre>{evidenceJSON({ ...row, displayInningsEvidence: innings || undefined })}</pre>
        </details>
      </div>;
    })}</div>
    <div className="dataAuditRow">
      <div className="dataAuditHeading"><strong>主審</strong><span className={`dataAuditStatus ${umpire.tone}`}>{umpire.label}</span></div>
      <p>{umpire.name || '姓名未保存'}｜{umpire.effect}</p>
      {umpire.row && <details><summary>主審來源與使用明細</summary><pre>{evidenceJSON(umpire.row)}</pre></details>}
    </div>
    {supportingData.length > 0 && <details className="dataAuditRow"><summary>本季、近期與環境資料</summary><pre>{evidenceJSON(supportingData)}</pre></details>}
    {audit.otherUsage?.length > 0 && <details className="dataAuditRow"><summary>球場、天氣與進階欄位使用明細</summary><pre>{evidenceJSON(audit.otherUsage)}</pre></details>}
    <details className="dataAuditRow"><summary>保存與時點查核</summary>
      {snapshotLink}
      <p>{audit.temporal?.limitation || '這是本次取得紀錄，不等於已驗證的歷史賽前快照。'}</p>
      <p>保存、來源核驗、模型重播與預測成效分別查核；保存使用聲明不代表已重跑模型。</p>
      {sourceTimeAudit && <><p>來源內容與取得時點：{({ VERIFIED: '通過', PENDING: '證據不足', FAILED: '核對失敗' })[sourceTimeAudit.status] || '未核對'}｜輸入鎖定：{sourceTimeAudit.inputCutoffAt || '未保存'}</p>{sourceTimeAudit.rows?.map(row => <p key={row.featureName}>{row.featureName}｜{({ NOT_CONNECTED: '未接入來源', MISSING: '資料缺失', PROJECTED: '含推估資料', REPORTED: '有輸入紀錄', UNKNOWN: '未記錄' })[row.availability] || '舊快照未記錄可用性'}｜{featureTimeText(row)}</p>)}<pre>{evidenceJSON(sourceTimeAudit.rows)}</pre></>}
      {audit.leagueLimitations?.map(note => <p key={note}>{note}</p>)}
    </details>
  </details>;
}

function BullpenEvidence({ row, league }) {
  const evidence = bullpenEvidenceDisplay(row);
  const roster = bullpenRosterView(row);
  return <div>
    <p>{roster.candidateLabel}｜{roster.historyLabel}</p>
    <details><summary>投手名單與歷史登板</summary>
      <p><b>保存投手名單：</b>{roster.candidates.join('、') || '未保存逐人名單'}｜{roster.completeness}</p>
      <p><b>歷史登板：</b>{roster.historical.join('、') || '未保存逐人歷史登板'}</p>
      <p>{roster.note}</p>
      <p>名單基準日：{evidence.rosterDates}｜能力統計截至：{evidence.metricDates}{evidence.metricDatesIncomplete ? '（部分未保存）' : ''}｜最近登板日：{evidence.latestUsageDate}</p>
      <p>可出賽程度依近期用量估計；可用性 1 不是官方確認，也不是 100% 出賽機率。</p>
      {league === 'MLB' && <p>用量天數依比賽時間差換算，逐場 daysAgo 與權重請見來源明細。</p>}
      {evidence.samples.length > 0 && <details><summary>後援能力樣本局數（十進位）</summary>{evidence.samples.map((player, index) => <p key={index}>{player.name}：{player.innings == null ? '未保存' : player.innings.toFixed(2)} 局</p>)}</details>}
    </details>
  </div>;
}

function GameCard({ item, onBet, onCancel, onRecheck, recoveryBusy = false, getBetState, now, betsEnabled = true, shadowMode = false, cloudLedgerState = 'ready', readerAuthority = null, personnelObservation = null }) {
  const analysisCardRef = useRef(null);
  const displayedGame = analysisDisplayGame(item);
  const displayedItem = { ...item, game: displayedGame };
  const gamePrestart = gameIsPrestartNow(item.game, now);
  const liveWaiting = readerWaitingDisplay(item, readerAuthority, now);
  const waitingLabel = liveWaiting?.message || item.statusLabel;
  const latestCoverage = item.latestMarketCoverage || null;
  const latestReaderMarkets = Array.isArray(item.latestReaderMarkets) ? item.latestReaderMarkets : [];
  const coverage = liveWaiting?.coverage || latestCoverage || item.marketCoverage || {};
  const preservingPreviousReaderAnalysis = (Boolean(latestCoverage)
    || item.preservedCurrentReaderGame === true
    || item.pendingReaderAnalysis === true)
    && analysisHasCalculatedDirections(item.customData);
  const retainedAnalysisUpdating = recoveryBusy && ['running', 'queued'].includes(item.status);
  const availableMarkets = new Set(coverage.availableMarkets || []);
  const blockedMarkets = new Set(coverage.blockedMarkets || []);
  const analysis = item.customData?.analysis || {};
  const externalDirectionSlots = item.customData?.directionSlots || item.directionSlots || null;
  const directionAnalysis = externalDirectionSlots && !analysis.directionSlots
    ? { ...analysis, directionSlots: externalDirectionSlots }
    : analysis;
  const hasDirectionSlots = Array.isArray(directionAnalysis.directionSlots) || Array.isArray(directionAnalysis.slots);
  const openMarketCount = Number.isInteger(Number(coverage.openMarkets))
    ? Number(coverage.openMarkets)
    : new Set((item.customMarkets || []).map(row => row.market)).size;
  const pitPersistence = item.customData?.pitPersistence || null;
  const pitUnconfirmed = pitPersistence?.confirmed !== true;
  const displayRowIds = new Set(analysisDisplayRowsForCard(directionAnalysis, {
    pitConfirmed: pitPersistence?.confirmed === true,
  }).map(directionIdentity));
  const actualRows = bindVerifiedReaderContractsForItem(
    item,
    analysisDirectionRows(directionAnalysis).filter(row => displayRowIds.has(directionIdentity(row))),
  ).map(row => {
    const currentReaderPrice = capturedReaderContractReady(item, row, now, readerAuthority);
    const inactiveNotice = !gamePrestart
      ? '已達官方預定開打時間｜保留賽前分析｜停止記錄新下注'
      : pitUnconfirmed
        ? 'PIT永久保存未確認｜保留模型分析與排名｜實際下注紀錄暫停'
      : !currentReaderPrice
        ? '尚無已驗證的Reader盤口｜保留分析數值｜排名依QA判定｜新增下注紀錄暫停'
        : '';
    // A captured signed line remains recordable until first pitch. Switching
    // Reader leagues never changes the immutable score or its stored contract.
    return { ...row, clientReaderPriceCurrent: currentReaderPrice, clientInactiveNotice: inactiveNotice };
  });
  const allDirectionsUnopened = blockedMarkets.size === 0 && actualRows.length > 0
    && actualRows.every(row => directionStatus(row) === 'UNOPENED');
  const expectedDirectionCount = 8;
  const scoredDirectionCount = actualRows.filter(row => modelEvValue(row) != null).length;
  const rankingDirectionCount = actualRows.filter(row => modelEvValue(row) != null && diagnosticVerdict(
    row,
    row.formulaDiagnosticScore != null && Number.isFinite(Number(row.formulaDiagnosticScore)) ? Number(row.formulaDiagnosticScore) : null,
    directionQaPassed(row),
    row?.scoreStatus !== 'LEAGUE_MODEL_NOT_VALIDATED',
    item.game,
  ).ranking && !preservingPreviousReaderAnalysis && !blockedMarkets.has(row.market)).length;
  const expectedRuns = analysis.expectedRuns || null;
  const sourceStatusLabels = {
    starterIdentity: '球員身分', starterAssignments: '當場先發指派', starters: '個人先發能力統計', lineups: '打線', bullpen: '純牛棚', parkFactor: '球場', weather: '天氣',
    catcherFraming: '捕手Framing', defenseFRV: '守備FRV', injuryRunValue: '傷停', pitchTypeMatchup: '球種對戰',
    umpire: '主審效果', umpireZone: '主審Zone', parkWindOrientation: '球場風向',
  };
  const sourceStatusText = Object.entries(analysisSourceStatusDisplay(item))
    .filter(([, value]) => value != null && String(value).trim())
    .map(([key, value]) => sourceStatusLabel(key, value, analysis.dataAudit, analysis.runExplanation) || `${sourceStatusLabels[key] || key}：${value}`)
    .join('｜');
  const provenanceText = (Array.isArray(analysis.featureProvenance) ? analysis.featureProvenance : [])
    .slice(0, 10)
    .map(row => `${row?.feature || row?.featureName || '資料'}：${row?.status || '未知'}`)
    .join('｜');
  const runCenter = value => {
    const away = Number(value?.away);
    const home = Number(value?.home);
    return Number.isFinite(away) && Number.isFinite(home)
      ? `客 ${away.toFixed(2)}／主 ${home.toFixed(2)}／合計 ${(away + home).toFixed(2)}`
      : '資料不足';
  };
  return <section className="gameCard" ref={analysisCardRef}>
    <div className="gameHead">
      <div><h2>{matchup(displayedGame)}</h2><p>{localTime(displayedGame.gameDate)}｜{analysisStarterDisplay(displayedItem, 'away')} 對 {analysisStarterDisplay(displayedItem, 'home')}</p></div>
      <span className={`state ${item.status}`}>{preservingPreviousReaderAnalysis && !retainedAnalysisUpdating ? '保留已完成分析｜目前Reader盤口待複核' : waitingLabel}</span>
    </div>
    <PersonnelFreshness item={item} observation={personnelObservation} now={now} onRecheck={onRecheck} busy={recoveryBusy}/>
    {liveWaiting?.open && <button type="button" disabled={recoveryBusy} onClick={() => onRecheck?.(item)}>分析此場</button>}
    {actualRows.some(row => isResearchOnlyMarket(row, item.game)) && <div className="sourceBanner researchNotice"><strong>MLB 全場大分：僅供研究</strong><span>原始分析照常保留，已退出候選順序與排名資格；已自行下注的紀錄、取消及結算仍照常處理。上半場大分、小分及其他聯盟不套用此限制。</span></div>}
    <GameAnalysisCopy key={`${displayedGame.leagueId || displayedGame.league}:${displayedGame.gamePk}:${pitPersistence?.snapshotId || analysis.inputHash || analysis.analysisAsOf || 'pending'}`} cardRef={analysisCardRef} matchup={matchup(displayedGame)} available={Object.keys(analysis).length > 0} receipt={{ game: displayedGame, analysis, persistence: pitPersistence, appVersion: APP_VERSION, retained: preservingPreviousReaderAnalysis || item.restoredFromCache === true }}/>
    {shadowMode && <div className="sourceBanner shadowBanner"><strong>🧪 {item.game.leagueId || item.game.league || 'MLB'} 聯合比分影子模型</strong><span>{preservingPreviousReaderAnalysis
      ? `保留 ${scoredDirectionCount}/${expectedDirectionCount} 個分析數值｜排名依QA判定｜${retainedAnalysisUpdating ? '分析工作執行中' : '尚未核對目前Reader盤口，請手動複核此場'}`
      : `已開 ${openMarketCount}/4 市場｜應評 ${expectedDirectionCount} 方向｜已評 ${scoredDirectionCount}/${expectedDirectionCount}｜進影子排名 ${rankingDirectionCount}；依固定S分數分析與排序`}</span></div>}
    {expectedRuns && <div className="sourceBanner"><strong>上游得分中心｜市場水位回灌：停用</strong><span>全場 {runCenter(expectedRuns.full)}｜前五局 {runCenter(expectedRuns.first5)}｜這份得分分布同時結算大／小與讓／受讓</span></div>}
    {(sourceStatusText || provenanceText) && <div className="sourceBanner dataStatusBanner"><strong>上游資料狀態</strong><span>{sourceStatusText || provenanceText}</span></div>}
    {analysisHasCalculatedDirections(item.customData) && <AnalysisDataAudit audit={analysis.dataAudit} persistence={item.customData?.pitPersistence}/>}
    {(preservingPreviousReaderAnalysis || item.restoredFromCache === true) && <div className="sourceBanner shadowBanner"><strong>保留的分析版本</strong><span>分析時間：{localTime(analysis.analysisAsOf || analysis.createdAt)}｜資料截至：{localTime(analysis.dataAsOf)}｜盤口時間：{localTime(analysis.lineAsOf)}｜模型：{analysis.modelVersion || '未記錄'}｜Reader：{(analysis.results || []).find(row => row.readerVersion)?.readerVersion || '未記錄'}｜此處時間與版本屬於保留結果</span></div>}
    {analysis.runExplanation && <details className="details"><summary>得分計算過程與局部敏感度</summary><p>以下是既定局數、終局處理前的得分中心。敏感度不等於特徵貢獻，也不是重新估算的 EV。OPS 同時是左右拆分倍率的分母；固定拆分資料時，OPS 單項斜率可能為負。</p><pre>{JSON.stringify(runExplanationDisplay(analysis.runExplanation), null, 2)}</pre></details>}
    {analysis.distributionQA && <details className="details"><summary>比分矩陣分期間 QA</summary><p>列出機率總和、平局與勝分差；終局矩陣檢查不等於逐路徑合法性或歷史準確度驗證。</p><pre>{evidenceJSON(analysis.distributionQA)}</pre></details>}
    <details className="details"><summary>完整精度結算欄位（保存結果，未獨立重播）</summary><pre>{evidenceJSON(settlementEvidence(analysis))}</pre></details>
    <details className="details"><summary>重播環境與模型版本驗收</summary><p>保存、資料完整性、分布重播、W/R 重播、S 重播及來源核驗分開判定；歷史成效屬模型版本／樣本群，不屬單場即時驗收。</p><pre>{evidenceJSON(replayEvidenceView(analysis.replayEnvironment))}</pre>
      {analysis.replayEnvironment?.modelValidation?.url && <a href={analysis.replayEnvironment.modelValidation.url} target="_blank" rel="noreferrer">所屬模型版本歷史成效驗收</a>}
      {pitPersistence?.confirmed && analysis.replayEnvironment?.sourceArtifact && <p><a href={`/api/pit-model-audit?snapshotId=${encodeURIComponent(pitPersistence.snapshotId)}&artifact=source`} target="_blank" rel="noreferrer">讀取此快照保存的重播來源封存</a></p>}
    </details>
    {pitPersistence && <div className={`sourceBanner ${pitPersistence.confirmed ? 'dataStatusBanner' : 'shadowBanner'}`}><strong>{pitPersistence.confirmed ? 'PIT已保存｜人員依分析時點' : 'PIT永久保存未確認'}</strong><span>{pitPersistence.status || 'UNKNOWN'}｜{pitPersistence.reason || '未提供原因'}｜{pitPersistence.snapshotId ? String(pitPersistence.snapshotId).slice(0, 36) : '無快照識別'}</span></div>}
    {preservingPreviousReaderAnalysis && latestReaderMarkets.length > 0 && <div className="sourceBanner actualSource"><strong>目前 Reader 最新盤｜重新計算中</strong>{MARKET_ORDER.map(market => {
      const rows = latestReaderMarkets.filter(row => row?.market === market);
      if (!rows.length) return null;
      return <span key={`live-${market}`}><b>{market}：</b>{rows.map(row => `${translateTeamText(row.pick)} ${waterText(row.water)}`).join(' ／ ')}</span>;
    })}<span>下方 W／R／S 與盤口屬上一版分析，重新計算完成前不代表目前盤口。</span></div>}
    {liveWaiting ? <div className="sourceBanner actualSource"><strong>{liveWaiting.label}</strong><span>最新Reader盤口時間：{localTime(liveWaiting.observedAt)}｜盤口狀態不代表分析已完成。</span></div> : item.actualSource && <div className="sourceBanner actualSource"><strong>{item.actualSource.label}</strong><span>盤口內容時間：{localTime(item.actualSource.observedAt)}（卡片來源紀錄）｜分析記錄盤口時間：{localTime(analysis.lineAsOf)}；兩者各依原欄位顯示，逐方向盤口時間與版本請見完整分析匯出。</span></div>}
    {item.error && <div className="errorBox">{item.error}</div>}
    {!item.referenceData && item.scopeDate && item.customMarkets?.map((market, index) =>
      <div className="sourceBanner" key={index}><strong>{market.market}｜{translateTeamText(market.pick)}</strong><span>{waterText(market.water)}</span></div>)}
    {!item.referenceData && !item.error && <div className="emptyGame">{waitingLabel}</div>}
    {item.referenceData && <>
      {(item.actualSource || item.marketCoverage || actualRows.length > 0) && <div className="actualBox">
        <div className="actualHead"><strong>{preservingPreviousReaderAnalysis ? '上一版分析盤口（非目前Reader）' : 'Tai888 實際信用盤'}</strong><span>已開 {openMarketCount}/4 市場{preservingPreviousReaderAnalysis ? '｜等待最新盤重新計算' : ''}</span></div>
        {liveWaiting?.open
          ? <div className="readerWaitingSummary"><strong>{liveWaiting.message}</strong><span>盤口已收到；尚未計算的方向不會冒充分析結果。</span></div>
          : allDirectionsUnopened
          ? <div className="readerWaitingSummary"><strong>目前尚未開盤</strong><span>四市場八方向由 Reader 持續監看；實際盤口出現後，請手動按分析。</span></div>
          : MARKET_ORDER.map(market => {
          const rows = actualRows.filter(row => row.market === market).sort(compareDirectionsByScore);
          const calculated = rows.some(row => modelEvValue(row) != null);
          const blocked = blockedMarkets.has(market) || rows.some(row => directionStatus(row) === 'BLOCKED');
          const marketState = blocked ? 'BLOCKED' : calculated ? 'AVAILABLE' : 'UNOPENED';
          const marketStateLabel = blocked && latestCoverage ? '資料異常｜停止評分'
            : preservingPreviousReaderAnalysis ? (retainedAnalysisUpdating ? '保留上一版分析｜背景更新中｜停止下注' : '保留已完成分析｜等待手動複核｜停止新增下注')
              : marketState === 'AVAILABLE' ? '已完成分析'
                : marketState === 'BLOCKED' ? '資料異常'
              : '尚未開盤';
          const marketBlocked = blocked;
          const marketAllUnopened = !marketBlocked && rows.length > 0 && rows.every(row => directionStatus(row) === 'UNOPENED');
          return <div className={`marketBlock actualMarket ${marketBlocked ? 'blockedMarket' : calculated ? 'availableMarket' : 'unavailableMarket'}`} key={market}><div className="marketTitle"><h3>{market}</h3><span>{marketStateLabel}</span></div>{marketBlocked
            ? <div className="marketPlaceholder">資料異常｜不評分</div>
            : marketAllUnopened
            ? <div className="marketPlaceholder">尚未開盤｜Reader持續監看</div>
            : rows.length ? rows.map((row, index) => directionStatus(row) === 'CALCULATED' || modelEvValue(row) != null
              ? (() => {
                const betState = getBetState(item, row);
                const action = evaluateBetAction({ item, row, now, betsEnabled, cloudLedgerState, latest: betState?.latest, cancelled: betState?.cancelled, readerAuthority, queued: betState?.queued });
                return <ResultRow key={`${directionIdentity(row)}-${index}`} row={row} game={item.game} limitations={savedLeagueLimitations(analysis.dataAudit)} betState={betState} action={action} onRecheck={onRecheck ? () => onRecheck(item) : undefined} recoveryBusy={recoveryBusy} onBet={value => onBet(item, value)} onCancel={onCancel} now={now} inactiveNotice={row.clientInactiveNotice}/>;
              })()
              : <DirectionSlotRow key={`${directionIdentity(row)}-${index}`} row={row} game={item.game}/>)
            : <div className="marketPlaceholder">{blocked ? '資料異常｜不評分' : availableMarkets.has(market) ? '等待分析驗證' : '尚未開盤'}</div>}</div>;
        })}
      </div>}
      <details className="details"><summary>查看模型、PIT與QA明細</summary><div className="detailGrid">
        <div><span>分析類型</span><b>分數驗證中</b></div>
        <div><span>固定公式</span><b>{analysis.scoreFormulaVersion || '—'}</b></div>
        <div><span>比分分布</span><b>{analysis.distributionHash?.slice(0, 12) || '—'}</b></div>
        <div><span>資料狀態</span><b>{analysis.analysisStatus || '—'}</b></div>
        <div><span>資料截至</span><b>{analysis.dataAsOf ? localTime(analysis.dataAsOf) : '—'}</b></div>
        <div><span>輸入雜湊</span><b>{analysis.inputHash?.slice(0, 12) || '—'}</b></div>
        <div><span>核心雜湊</span><b>{analysis.coreFingerprint?.slice(0, 12) || '—'}</b></div>
        <div><span>模型版本</span><b>{analysis.modelVersion || '—'}</b></div>
        <div><span>規則版本</span><b>{analysis.rulesVersion || '—'}</b></div>
        <div><span>PIT永久保存</span><b>{pitPersistence?.confirmed ? 'CONFIRMED' : pitPersistence?.status || '—'}</b></div>
      </div></details>
    </>}
  </section>;
}

function LeagueSetupPanel({ config }) {
  const stages = [
    ['正式賽程', '建立台灣日期、場次識別與雙重賽唯一配對'],
    ['Tai888 Reader', `驗證「${config.readerPageHint}」四市場八方向實際頁面`],
    ['獨立模型', `建立 ${config.id} 專屬資料、機率校準與版本稽核`],
    ['正式啟用', '通過方向、盤口、水位、時間與下注安全回歸測試'],
  ];
  return <section className="leagueSetup panel">
    <div className="setupHead"><div><span className="kicker">獨立聯盟模組</span><h2>{config.label}正在建立正式資料鏈</h2></div><span className="state setup">{config.statusLabel}</span></div>
    <p className="muted">聯盟資料尚未驗證前不借用其他聯盟機率、不補造盤口，也不建立未驗證的分析分布；實際下注帳本仍可獨立使用。</p>
    <div className="setupGrid">{stages.map(([title, detail], index) => <div key={title}><b>{index + 1}</b><strong>{title}</strong><span>{detail}</span></div>)}</div>
  </section>;
}

function LeagueShadowPanel({ config }) {
  return <section className="leagueSetup panel">
    <div className="setupHead"><div><span className="kicker">v{VERSION} 四聯盟 PIT 影子驗證</span><h2>{config.label}顯示固定S分數、雙EV與資料QA</h2></div><span className="state shadow">模型分析與排序</span></div>
    
  </section>;
}

function buildShadowRanking(activeBoard, league, clockNow, liveReaderAuthority) {
  return activeBoard.flatMap(item => {
    const analysis = item.customData?.analysis || {};
    const itemLeague = String(analysis.leagueId || item?.game?.leagueId || item?.game?.league || '').trim().toUpperCase();
    if (itemLeague !== league) return [];
    const externalDirectionSlots = item.customData?.directionSlots || item.directionSlots || null;
    const directionAnalysis = externalDirectionSlots && !analysis.directionSlots
      ? { ...analysis, directionSlots: externalDirectionSlots }
      : analysis;
    const hasDirectionSlots = Array.isArray(directionAnalysis.directionSlots) || Array.isArray(directionAnalysis.slots);
    const currentBlockedMarkets = new Set((item.latestMarketCoverage || item.marketCoverage)?.blockedMarkets || []);
    const preservedReaderAnalysis = Boolean(item.latestMarketCoverage)
      || item.preservedCurrentReaderGame === true
      || item.pendingReaderAnalysis === true;
    const currentAnalysisExecutable = readerAnalysisRevisionReady(item)
      && Boolean(item.readerPayloadHash)
      && !preservedReaderAnalysis;
    return bindVerifiedReaderContractsForItem(item, analysisDirectionRows(directionAnalysis))
      .filter(row => item.actualSource?.provider === 'TAI888_READER_AUTO'
        && modelEvValue(row) != null
        && !currentBlockedMarkets.has(row.market)
        && (hasDirectionSlots || (row.sourceType === 'ACTUAL_TW_CREDIT' && row.provider === 'TAI888_READER_AUTO')))
      .map(row => {
      const score = formulaScoreValue(row);
      const qaPassed = directionQaPassed(row);
      const qualified = row.evCalibration?.qualified === true;
      const gamePrestart = gameIsPrestartNow(item.game, clockNow);
      const pitConfirmed = item.customData?.pitPersistence?.confirmed === true;
      const currentReaderPrice = capturedReaderContractReady(item, row, clockNow, item.scopeAuthority || liveReaderAuthority);
      const inactiveNotice = !gamePrestart
        ? '比賽已開始｜保留賽前分析與排名｜停止記錄新下注'
        : !pitConfirmed
          ? 'PIT永久保存未確認｜保留模型分析與排名｜實際下注紀錄暫停'
        : !currentReaderPrice
          ? '尚無已驗證的Reader盤口｜保留分析數值｜排名依QA判定｜新增下注紀錄暫停'
          : '';
      const researchPolicy = marketResearchRestriction(row, item.game);
      const rankingEligible = !researchPolicy && currentAnalysisExecutable
        && qualified && qaPassed && row.scoreStatus === 'SHADOW_DIAGNOSTIC_UNCALIBRATED'
        && row.rankingQualified === true;
      const stableKey = (item.scopeDate ? item.scopeDate + "|" : "") + `${item.game.gamePk}|${row.slotId || `${row.market}|${row.direction || row.pick}`}`;
      return { item, row, stableKey, gamePk: item.game.gamePk, matchup: matchup(item.game), market: row.market, pick: row.pick,
        water: row.water, score, weightedEV: modelEvValue(row), robustEV: robustEvValue(row), qaPassed, qualified,
        currentReaderPrice, inactiveNotice, rankingEligible, currentAnalysisExecutable, researchPolicy };
      });
  })
    .sort((left, right) => Number(right.score ?? -Infinity) - Number(left.score ?? -Infinity)
      || Number(right.weightedEV ?? -Infinity) - Number(left.weightedEV ?? -Infinity)
      || Number(right.robustEV ?? -Infinity) - Number(left.robustEV ?? -Infinity));
}

const SoccerMainWorkspace = dynamic(() => import('./soccer/main-workspace.js'), { ssr: false });

export default function Home() {
  const notificationControlRef = useRef(null);
  const notificationPreparingRef = useRef(false);
  const [notificationPreparing, setNotificationPreparing] = useState(false);
  async function startWithCompletionNotification(start) {
    if (notificationPreparingRef.current) return;
    notificationPreparingRef.current = true;
    setNotificationPreparing(true);
    try {
      await notificationControlRef.current?.prepare();
    } finally {
      notificationPreparingRef.current = false;
      setNotificationPreparing(false);
    }
    return start();
  }
  const [league, setLeague] = useState('MLB');
  const [nbaSelected, setNbaSelected] = useState(false);
  const [soccerSelected, setSoccerSelected] = useState('');
  const [soccerEntryScopes, setSoccerEntryScopes] = useState({});
  const soccerScopesRef = useRef({});
  const [soccerScopes, setSoccerScopes] = useState({});
  const [soccerBusyScopes, setSoccerBusyScopes] = useState({});
  const soccerRunning = Object.values(soccerBusyScopes).some(scope => scope?.busy === true);
  const onSoccerBusyChange = useCallback(scope => {
    if (!MAIN_SOCCER_LEAGUES.includes(scope?.league)) return;
    setSoccerBusyScopes(current => current[scope.league]?.date === scope.date && current[scope.league]?.busy === scope.busy ? current : { ...current, [scope.league]: scope });
  }, []);
  const [soccerBetStatuses, setSoccerBetStatuses] = useState({});
  const onSoccerScopeChange = useCallback(scope => {
    if (!MAIN_SOCCER_LEAGUES.includes(scope?.league) || !validSoccerDate(scope.date)) return;
    soccerScopesRef.current[scope.league] = scope;
    setSoccerScopes(current => JSON.stringify(current[scope.league]) === JSON.stringify(scope) ? current : { ...current, [scope.league]: scope });
    setSoccerBetStatuses(current => !current[scope.league] || current[scope.league].date === scope.date ? current : { ...current, [scope.league]: null });
  }, []);
  const onSoccerHighScoreStatusChange = useCallback(summary => {
    if (!MAIN_SOCCER_LEAGUES.includes(summary?.league) || !validSoccerDate(summary.date)) return;
    setSoccerBetStatuses(current => JSON.stringify(current[summary.league]) === JSON.stringify(summary) ? current : { ...current, [summary.league]: summary });
  }, []);
  const [nbaDate, setNbaDate] = useState(taipeiDate());
  const [nbaPreparedScope, setNbaPreparedScope] = useState(null);
  const nbaExplicitDateRef = useRef(false);
  const onNbaDateChange = useCallback((value, explicit) => { nbaExplicitDateRef.current = Boolean(explicit); setNbaDate(value); }, []);
  const [nbaRunning, setNbaRunning] = useState(false);
  const [nbaIndicatorJob, setNbaIndicatorJob] = useState(null);
  const [nbaBoardState, setNbaBoardState] = useState(null);
  const [nbaNotificationJob, setNbaNotificationJob] = useState(null);
  const [nbaBetStatus, setNbaBetStatus] = useState(null);
  useEffect(() => {
    const sync = () => {
      const sport = mainSportSelection(window.location.search);
      setNbaSelected(sport === 'NBA');
      setSoccerSelected(MAIN_SOCCER_LEAGUES.includes(sport) ? sport : '');
      if (MAIN_SOCCER_LEAGUES.includes(sport)) {
        const query = new URLSearchParams(window.location.search);
        setSoccerEntryScopes(current => ({ ...current, [sport]: { date: query.get('date') || '', view: query.get('view') || 'markets', runId: query.get('runId') || '' } }));
      }
    };
    sync(); window.addEventListener('popstate', sync); return () => window.removeEventListener('popstate', sync);
  }, []);
  function selectNba() {
    setSoccerSelected(''); setNbaSelected(true);
    window.history.replaceState(null, '', mainSportHref('NBA', { date: nbaDate }));
  }
  function selectBaseball(id) {
    setSoccerSelected(''); setNbaSelected(false);
    const scopeDate = allLeagueBoardDate(allLeagueRunRef.current, id, leagueDatesRef.current[id] || date);
    window.history.replaceState(null, '', mainSportHref('BASEBALL', { league: id, date: scopeDate }));
    selectLeague(id);
  }
  function selectSoccer(id, requestedScope = null) {
    if (!MAIN_SOCCER_LEAGUES.includes(id)) return;
    // A tab opens every quoted fixture. Only a saved-result link should
    // select a particular day or restore a historical run.
    const scope = requestedScope ? { ...requestedScope, view: requestedScope.view || 'schedule' } : { view: 'markets' };
    setNbaSelected(false); setSoccerSelected(id);
    setSoccerEntryScopes(current => ({ ...current, [id]: scope }));
    window.history.replaceState(null, '', mainSportHref(id, scope));
  }
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [bets, setBets] = useState([]);
  const [, setCalibrationStatus] = useState(null);
  const [betPeriod, setBetPeriod] = useState('TODAY');
  const [performancePeriod, setPerformancePeriod] = useState('ALL');
  const [betLeague, setBetLeague] = useState('ALL');
  const [betMarket, setBetMarket] = useState('ALL');
  const [storageReady, setStorageReady] = useState(false);
  const [cloudLedgerStatus, setCloudLedgerStatus] = useState({ state: 'loading', code: '', message: '' });
  const [cloudLedgerBusy, setCloudLedgerBusy] = useState(true);
  const [settlementNotice, setSettlementNotice] = useState('');
  const [tab, setTab] = useState('board');
  const [notificationResultNotice, setNotificationResultNotice] = useState('');
  const [nhlNotificationScope, setNhlNotificationScope] = useState(null);
  const [date, setDate] = useState(taipeiDate());
  const [schedule, setSchedule] = useState([]);
  const scheduleRequestsRef = useRef(new Map());
  const [personnelObservations, setPersonnelObservations] = useState({});
  const personnelObservationsRef = useRef(personnelObservations);
  personnelObservationsRef.current = personnelObservations;
  const [gamePicker, setGamePicker] = useState({ scope: '', games: [], selected: '', loading: false });
  const gamePickerRequestRef = useRef(0);
  const [board, setBoard] = useState([]);
  const boardRef = useRef(board);
  boardRef.current = board;
  const [readerStatus, setReaderStatus] = useState(null);
  const [readerPolling, setReaderPolling] = useState(false);
  const [readerTrace, setReaderTrace] = useState([]);
  function recordReaderPhase(phase, detail = '') { setReaderTrace(rows => [...rows.slice(-19), { at: new Date().toISOString(), league, date, phase, detail }]); }
  const [queuedAnalysis, setQueuedAnalysis] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ active: false, done: 0, total: 0, label: '' });
  const [allLeagueRun, setAllLeagueRun] = useState(null);
  const [showSavedRun, setShowSavedRun] = useState(false);
  const allLeagueRunRef = useRef(allLeagueRun);
  allLeagueRunRef.current = allLeagueRun;
  // One matching league can restore a receipt spanning several different days.
  // Only a running job belongs on the live board. Keep the full receipt for history.
  const allLeagueRunning = ['preparing', 'running'].includes(String(allLeagueRun?.state || ''));
  const nbaIndicator = nbaLeagueIndicator(nbaDate, nbaIndicatorJob, allLeagueRunning && allLeagueRun?.leagues?.NBA ? {
    ...allLeagueRun.leagues.NBA, runId: allLeagueRun.runId, startedAt: allLeagueRun.startedAt,
  } : null, nbaRunning, nbaBoardState);
  const onNbaBatchProgress = useCallback(batch => {
    const current = allLeagueRunRef.current;
    if (current?.runId !== batch.runId || current.leagues?.NBA?.boardDate !== batch.date) return;
    const finished = batch.results.length === batch.total && !(batch.runningGamePks?.length);
    if (current.state === 'completed' && !finished) return;
    const summary = summarizeAllLeagueBatchResult(batch);
    publishAllLeagueRun(updateAllLeagueAnalysisLeague(current, 'NBA', {
      ...summary, status: finished ? summary.status : 'running', resultLoaded: finished,
      message: finished ? summary.blocked ? '校正資料不足或盤口核對未通過，逐場結果已列出' : '' : `已處理 ${batch.results.length}/${batch.total} 場`,
    }));
  }, []);
  const [allLeaguePreparing, setAllLeaguePreparing] = useState(false);
  const [backgroundJobRevision, setBackgroundJobRevision] = useState(0);
  const requestedRecoveryScopeRef = useRef(null);
  const independentRunsRef = useRef(new Map());
  const [independentRunRevision, setIndependentRunRevision] = useState(0);
  const submittedAllLeagueRunRef = useRef(null);
  const allLeagueBoardsRef = useRef(new Map());

  function resumeSavedAnalysis() {
    if (operationBusyRef.current) return;
    const saved = loadBackgroundJob(league, date, boardRef.current);
    if (!saved?.runId) {
      setNotice('這個日期沒有可接回的伺服器工作；請讀取賽程後手動分析。');
      return;
    }
    completedRecoveryFailuresRef.current.delete(`${league}|||${date}|||${saved.runId}`);
    requestedRecoveryScopeRef.current = `${league}:${date}`;
    setBackgroundJobRevision(value => value + 1);
  }
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [health, setHealth] = useState(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [acknowledgedReaderKey, setAcknowledgedReaderKey] = useState('');
  const snapshots = useRef(new Map());
  const creditRevisionRef = useRef('');
  const lastReferenceRefreshAtRef = useRef(0);
  const officialPrestartCheckedAtRef = useRef(0);
  const operationBusyRef = useRef(false);
  const allLeagueBusyRef = useRef(false);
  const readerPollBusyRef = useRef(false);
  const queuedAnalysisRef = useRef(null);
  const autoAnalyzeHashRef = useRef('');
  const manualAnalysisScopesRef = useRef(new Set());
  const manualDateSelectionRef = useRef(new Set());
  const currentDateRef = useRef(date);
  const currentLeagueRef = useRef(league);
  const leagueDatesRef = useRef(Object.fromEntries(LEAGUE_IDS.map(id => [id, date])));
  const rankingPanelRef = useRef(null);
  const rankingScrollAnchorRef = useRef(null);
  const analysisGenerationRef = useRef(0);
  const readerStatusRef = useRef(null);
  const readerStatusHighWaterRef = useRef(null);
  const betsRef = useRef([]);
  const cloudSyncBusyRef = useRef(false);
  const betMutationBusyRef = useRef(false);
  const [betQueueEntries, setBetQueueEntries] = useState([]);
  const [betAttemptStorageWarning, setBetAttemptStorageWarning] = useState('');
  const betQueueRef = useRef(null);
  const betAttemptJournalWritableRef = useRef(false);
  if (!betQueueRef.current) betQueueRef.current = createBetRecordQueue(entries => {
    setBetQueueEntries(entries);
    // A damaged journal must not be overwritten by a fresh click. Restore its
    // validated subset for readback while retaining the original for recovery.
    if (!betAttemptJournalWritableRef.current) return;
    const saved = saveBetAttemptJournal(entries);
    setBetAttemptStorageWarning(saved.ok ? '' : saved.message);
  });
  useEffect(() => {
    const saved = loadBetAttemptJournal();
    betAttemptJournalWritableRef.current = saved.ok;
    if (saved.ok || saved.entries.length) betQueueRef.current.restore(saved.entries);
    if (!saved.ok) setBetAttemptStorageWarning(`${saved.message} 本次操作僅暫存於頁面，關閉前請確認永久帳本。`);
  }, []);
  const betQueueActive = betQueueEntries.some(entry => ['queued', 'saving'].includes(entry.status));
  useEffect(() => {
    if (!betQueueActive) return;
    markAppOperationBusy(true);
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      markAppOperationBusy(false);
    };
  }, [betQueueActive]);
  useEffect(() => {
    if (cloudLedgerStatus.state !== 'ready') return;
    betQueueRef.current.reconcile({ ok: true, bets });
  }, [bets, betQueueEntries, cloudLedgerStatus.state]);
  const cloudLedgerGenerationRef = useRef(0);
  const cloudSyncRetryAtRef = useRef(0);
  const backgroundJobPollsRef = useRef(new Map());
  const completedRecoveryFailuresRef = useRef(new Set());
  const officialIdentityEvidenceRef = useRef(new Map());
  const [officialIdentityRevision, setOfficialIdentityRevision] = useState(0);
  const coreDataBlockRetryRef = useRef(new Map());
  const restoredBoardNeedsValidationRef = useRef(false);
  const activeLeague = leagueConfig(league);
  const analysisEnabled = activeLeague.capabilities.analysis === true;
  const readerEnabled = activeLeague.capabilities.reader === true;
  const rankingEnabled = activeLeague.capabilities.ranking === true;
  const bettingEnabled = activeLeague.capabilities.bets === true;
  const shadowMode = activeLeague.status === 'shadow';
  const allLeagueProgress = allLeagueAnalysisProgress(allLeagueRun || { leagues: Object.fromEntries(ANALYSIS_LEAGUE_IDS.map(id => [id, {}])) });
  const allLeaguePrechecked = analysisLeagueIdsForRun(allLeagueRun).filter(id => !['idle', 'preparing'].includes(
    String(allLeagueRun?.leagues?.[id]?.status || 'idle'),
  )).length;
  const baseballScopeBusy = allLeaguePreparing || (allLeagueRunning && !baseballScopeReadyForIndependentRun(allLeagueRun, league, date));
  const cloudLedgerActionState = cloudLedgerBusy && !betQueueActive ? 'loading' : cloudLedgerStatus.state;
  const activeLeagueBatchStatus = allLeagueBoardDate(allLeagueRun, league) === date
    ? allLeagueStateForDisplay(allLeagueRun?.leagues?.[league]).status || 'idle'
    : 'idle';
  const readerCoverage = readerCoverageCounts(readerStatus);
  const readerPendingText = coveragePendingText(readerCoverage);
  const liveReaderAuthority = {
    league,
    gameAvailability: readerStatus?.gameAvailability || [],
    observedAt: readerStatus?.observedAt || null,
    pageActivityAt: readerStatus?.pageActivityAt || null,
    fresh: readerStatus?.fresh === true,
    boardDate: readerStatus?.boardDate || null,
    expectedBoardDate: date,
    payloadHash: readerStatus?.payloadHash || null,
  };
  const openBoards = useOpenBoards({
    enabled: storageReady, request: requestJSON, startJob: startBackgroundAnalysisJob,
    prepareBaseball: prepareAllLeagueBatch,
    onBaseball(runId, result) {
      const { league: id, date: day } = result;
      const scope = id + ':' + day;
      const previous = allLeagueBoardsRef.current.get(scope) || loadAnalysisBoardCache(id, day);
      const next = materializeAllLeagueResult(result, previous, compactAnalysisData);
      if (next.some(item => !analysisItemMatchesScope(item, {league:id,date:day}))) throw Error('結果賽事識別不符');
      saveCompletedAnalysisReceipt({runId,league:id,date:day},result);
      allLeagueBoardsRef.current.set(scope, next);
      saveAnalysisBoardCache(id,day,next);
      if (currentLeagueRef.current === id && currentDateRef.current === day) {
        boardRef.current = next;
        setBoard(next);
        setSchedule(next.map(item=>item.game));
      }
    },
  });
  const baseballScope = openBoards.scope(league);
  const openBaseball = useOpenBaseball({
    enabled: storageReady && analysisEnabled && !nbaSelected && !soccerSelected,
    league, scope:baseballScope, now:clockNow,
    load: (id, day) => prepareAllLeagueBatch(id,day,undefined,null,true),
    previous(id,day) {
      const key = id + ':' + day;
      const source = allLeagueBoardsRef.current.get(key) ||
        (currentLeagueRef.current === id && currentDateRef.current === day && boardRef.current.length
          ? boardRef.current : loadAnalysisBoardCache(id,day));
      const evidence = officialIdentityEvidenceRef.current.get(key);
      const rows = evidence ? reconcileOfficialBoardIdentity(source,evidence) : source;
      return rows.filter(item=>!isHistoricalIdentityConflict(item) && analysisItemMatchesScope(item,{league:id,date:day}));
    },
  });
  const identityBoard = useMemo(() => {
    const evidence = officialIdentityEvidenceRef.current.get(`${league}:${date}`);
    return evidence ? reconcileOfficialBoardIdentity(board, evidence) : board;
  }, [board, league, date, officialIdentityRevision]);
  const activeBoard = openBaseball.items;
  const openSelection = activeBoard.find(item => gamePicker.selected === [league,item.scopeDate,item.game.gamePk].join(':'));
  const analysisBusy = notificationPreparing || busy || baseballScopeBusy || openBoards.busy || nbaRunning || soccerRunning;
  const historicalIdentityBoard = useMemo(() => identityBoard.filter(isHistoricalIdentityConflict), [identityBoard]);
  useEffect(() => {
    if (identityBoard === board) return;
    boardRef.current = identityBoard;
    setBoard(identityBoard);
  }, [identityBoard, board]);
  const shadowRanking = useMemo(() => buildShadowRanking(activeBoard, league, clockNow, liveReaderAuthority),
    [activeBoard, clockNow, readerStatus?.fresh, readerStatus?.boardDate, readerStatus?.payloadHash, date]);
  const shadowBetOrder = useMemo(() => buildBetOrderEntries(shadowRanking), [shadowRanking]);
  const shadowBetOrderGames = useMemo(() => groupBetOrderEntries(shadowBetOrder), [shadowBetOrder]);
  // Derive reminders from the same candidate list as the ranking view. This
  // is display state only; Reader execution and record-button gates stay intact.
  const leagueReminderBoards = useMemo(() => Object.fromEntries(LEAGUE_IDS.map(id => {
    const scopeDate = id === league ? date : allLeagueBoardDate(allLeagueRun, id, leagueDatesRef.current[id] || date);
    const items = id === league ? activeBoard : allLeagueBoardsRef.current.get(`${id}:${scopeDate}`)
      || (storageReady ? loadAnalysisBoardCache(id, scopeDate) : []);
    return [id, { date: scopeDate, board: items.filter(item => analysisItemMatchesScope(item, { league: id, date: item.scopeDate || scopeDate }) && !isHistoricalIdentityConflict(item)) }];
  })), [activeBoard, league, date, storageReady, allLeagueRun, independentRunRevision, backgroundJobRevision]);
  const leagueBetStatuses = useMemo(() => ({
    ...Object.fromEntries(LEAGUE_IDS.map(id => {
      const scope = leagueReminderBoards[id];
      const candidates = buildBetOrderEntries(buildShadowRanking(scope.board, id, clockNow, {}));
      const summary = summarizeBaseballHighScoreBets(candidates, {
        bets, league: id, date: scope.date, ledgerReady: cloudLedgerStatus.state === 'ready',
        analysisReady: leagueAnalysisReminderReady(independentRunsRef.current.get(`${id}:${scope.date}`),
          allLeagueBoardDate(allLeagueRun, id) === scope.date ? allLeagueRun?.leagues?.[id] : null, allLeagueRun?.startedAt),
      });
      return [id, { ...summary, league: id, date: scope.date }];
    })),
    NBA: nbaBetStatus?.date === nbaDate ? nbaBetStatus : null,
    ...soccerBetStatuses,
  }), [leagueReminderBoards, clockNow, cloudLedgerStatus.state, bets, nbaBetStatus, nbaDate, soccerBetStatuses, allLeagueRun, independentRunRevision]);
  const rankingLayoutRevision = useMemo(() => shadowRanking
    .map(entry => `${entry.stableKey}:${entry.score ?? ''}:${entry.weightedEV ?? ''}:${entry.robustEV ?? ''}`)
    .join('||'), [shadowRanking]);
  const rankingProvenance = useMemo(() => {
    const modelVersions = [...new Set(activeBoard.map(item => item.customData?.analysis?.modelVersion).filter(Boolean))];
    const lineTimes = activeBoard.flatMap(item => (item.customData?.analysis?.results || []).map(row => row.lineAsOf).filter(Boolean));
    return {
      modelVersions,
      latestLineAsOf: lineTimes.sort().at(-1) || null,
    };
  }, [activeBoard]);

  useLayoutEffect(() => {
    if (!['ranking', 'betOrder'].includes(tab)) {
      rankingScrollAnchorRef.current = null;
      return undefined;
    }
    const pending = rankingScrollAnchorRef.current;
    const container = rankingPanelRef.current;
    if (pending?.tab === tab && container) {
      const target = [...container.querySelectorAll('[data-rank-key]')]
        .find(element => element.dataset.rankKey === pending.key);
      if (target) {
        const delta = target.getBoundingClientRect().top - pending.top;
        if (Math.abs(delta) > 1) window.scrollBy({ top: delta, left: 0, behavior: 'auto' });
      }
    }
    rankingScrollAnchorRef.current = null;
    return () => {
      const current = rankingPanelRef.current;
      if (!current) return;
      const visible = [...current.querySelectorAll('[data-rank-key]')]
        .map(element => ({ element, rect: element.getBoundingClientRect() }))
        .find(({ rect }) => rect.bottom > 0 && rect.top < window.innerHeight);
      if (visible) rankingScrollAnchorRef.current = {
        tab,
        key: visible.element.dataset.rankKey,
        top: visible.rect.top,
      };
    };
  }, [tab, rankingLayoutRevision]);

  function commitReaderStatus(value) {
    const highWater = readerStatusHighWaterRef.current;
    if (!shouldAcceptReaderStatus(highWater, value)) return false;
    readerStatusHighWaterRef.current = mergeReaderStatusHighWater(highWater, value);
    readerStatusRef.current = value;
    setReaderStatus(value);
    return true;
  }

  function invalidateReaderStatus(message) {
    const value = { ...(readerStatusRef.current || {}), fresh: false, message: String(message || '') };
    readerStatusRef.current = value;
    setReaderStatus(value);
  }

  function publishAllLeagueRun(run) {
    allLeagueRunRef.current = run || null;
    setAllLeagueRun(run || null);
    if (run) saveAllLeagueAnalysisRun(run);
  }

  function setLeagueBoardDate(targetLeague, value, { manual = false } = {}) {
    const id = normalizeLeagueId(targetLeague);
    const nextDate = String(value || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return false;
    leagueDatesRef.current[id] = nextDate;
    if (manual) manualDateSelectionRef.current.add(id);
    if (currentLeagueRef.current === id) {
      currentDateRef.current = nextDate;
      setDate(nextDate);
    }
    return true;
  }

  function selectAnalysisDate(value) {
    gamePickerRequestRef.current += 1;
    setGamePicker({ scope: '', games: [], selected: '', loading: false });
    setLeagueBoardDate(league, value, { manual: true });
  }

  async function allLeagueTargetDate(targetLeague, selectedDate) {
    if (manualDateSelectionRef.current.has(targetLeague)) return selectedDate;
    try {
      const latest = await requestJSONWithTransientRetry(
        `/api/reader/status?league=${encodeURIComponent(targetLeague)}&t=${Date.now()}`,
        {},
        20000,
        { delaysMs: [0, 1500, 4000] },
      );
      const readerDate = String(latest?.boardDate || '').trim();
      const readerTime = Date.parse(`${readerDate}T00:00:00Z`);
      const validReaderDate = /^\d{4}-\d{2}-\d{2}$/.test(readerDate)
        && Number.isFinite(readerTime)
        && new Date(readerTime).toISOString().slice(0, 10) === readerDate;
      return latest?.fresh === true && validReaderDate && readerDate > selectedDate
        ? readerDate : selectedDate;
    } catch {
      return selectedDate;
    }
  }

  function acquireOperation() {
    if (operationBusyRef.current || allLeagueBusyRef.current) return false;
    if (readerPollBusyRef.current) {
      setNotice('Reader 正在自動複核最新盤口；完成後即可再次操作。');
      return false;
    }
    operationBusyRef.current = true;
    markAppOperationBusy(true);
    setBusy(true);
    return true;
  }

  function releaseOperation() {
    operationBusyRef.current = false;
    markAppOperationBusy(false);
    setBusy(false);
  }

  function reportCloudLedgerFailure(cause) {
    const retryAt = Date.now() + cloudLedgerRetryDelay(cause);
    cloudSyncRetryAtRef.current = retryAt;
    setCloudLedgerStatus(cloudLedgerFailureState(cause, retryAt));
  }

  async function probeCloudLedgerRecovery() {
    if (cloudSyncBusyRef.current || betMutationBusyRef.current || document.visibilityState !== 'visible') return;
    const generation = ++cloudLedgerGenerationRef.current;
    cloudSyncBusyRef.current = true;
    setCloudLedgerBusy(true);
    try {
      const migrationComplete = cloudBetMigrationComplete();
      if (!migrationComplete) {
        requireCloudLedgerResponse(await requestJSON('/api/bets', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'merge', bets: migrateLegacyLocalBets(betsRef.current) }),
        }, 30000));
      }
      const data = await loadCompactCloudLedger(requestJSON);
      requireCloudLedgerResponse(data);
      if (generation !== cloudLedgerGenerationRef.current || betMutationBusyRef.current) return;
      if (!migrationComplete) markCloudBetMigrationComplete();
      betsRef.current = data.bets;
      setBets(data.bets);
      setCalibrationStatus(data.calibration || null);
      cloudSyncRetryAtRef.current = 0;
      setCloudLedgerStatus({ state: 'ready', code: '', message: '', retryAt: 0 });
      return data;
    } catch (cause) {
      if (generation === cloudLedgerGenerationRef.current) reportCloudLedgerFailure(cause);
    } finally {
      if (generation === cloudLedgerGenerationRef.current) {
        cloudSyncBusyRef.current = false;
        setCloudLedgerBusy(false);
      }
    }
  }

  async function refreshSettlements(targetLeague = '', { force = false } = {}) {
    if (!force && !cloudLedgerAutomaticRefreshAllowed({
      storageReady,
      tab,
      visibilityState: document.visibilityState,
      busy: cloudSyncBusyRef.current,
      now: Date.now(),
      retryAt: cloudSyncRetryAtRef.current,
    })) return;
    if (cloudSyncBusyRef.current || betMutationBusyRef.current) return;
    const generation = ++cloudLedgerGenerationRef.current;
    cloudSyncBusyRef.current = true;
    setCloudLedgerBusy(true);
    try {
      const migrationComplete = cloudBetMigrationComplete();
      const mutate = () => requestJSON('/api/bets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(migrationComplete
          ? { action: 'settleOpen', league: targetLeague, limit: 500 }
          : { action: 'merge', bets: migrateLegacyLocalBets(betsRef.current) }),
      }, 120000);
      // Migration must be acknowledged before discarding any legacy local rows.
      // Settlement can commit even if its response is lost; always read back.
      const result = migrationComplete
        ? await readLedgerAfterSettlement(mutate, () => loadCompactCloudLedger(requestJSON))
        : { settlement: requireCloudLedgerResponse(await mutate()), ledger: await loadCompactCloudLedger(requestJSON) };
      const completeReadback = result.ledger;
      if (generation === cloudLedgerGenerationRef.current && !betMutationBusyRef.current) {
        if (!migrationComplete) markCloudBetMigrationComplete();
        betsRef.current = completeReadback.bets;
        setBets(completeReadback.bets);
        if (result.settlement) setCalibrationStatus(result.settlement.calibration || null);
        setSettlementNotice(result.settlementError
          ? '賽果更新回覆未確認；已重新完整讀取帳本，統計依目前保存的結算顯示。'
          : '');
        cloudSyncRetryAtRef.current = 0;
        setCloudLedgerStatus({ state: 'ready', code: '', message: '' });
      }
    } catch (cause) {
      if (generation === cloudLedgerGenerationRef.current) reportCloudLedgerFailure(cause);
      // A temporary result-provider failure must not erase or rewrite the ledger.
    } finally {
      if (generation === cloudLedgerGenerationRef.current) {
        cloudSyncBusyRef.current = false;
        setCloudLedgerBusy(false);
      }
    }
  }

  useEffect(() => {
    let disposed = false;
    const generation = ++cloudLedgerGenerationRef.current;
    const initial = loadCompactStore();
    const migratedBets = migrateLegacyLocalBets(initial.bets);
    // Same-site sport routes can return to a particular baseball league.
    const entryQuery = new URLSearchParams(window.location.search);
    const requestedLeague = entryQuery.get('league');
    setLeague(LEAGUE_IDS.includes(requestedLeague) ? requestedLeague : initial.activeLeague);
    const entryDate = entryQuery.get('date');
    if (entryQuery.get('analyzeAll') === '1' && validSoccerDate(entryDate)) {
      setDate(entryDate);
      currentDateRef.current = entryDate;
      leagueDatesRef.current = Object.fromEntries(LEAGUE_IDS.map(id => [id, entryDate]));
      setNbaDate(entryDate);
    }
    setSettings(initial.settings);
    betsRef.current = migratedBets;
    setBets(migratedBets);
    setStorageReady(true);
    cloudSyncBusyRef.current = true;
    setCloudLedgerBusy(true);
    const migrationComplete = cloudBetMigrationComplete();
    const initialRead = migrationComplete
      ? loadCompactCloudLedger(requestJSON)
      : requestJSON('/api/bets', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'merge', bets: migratedBets }),
    }, 30000).then(data => {
      requireCloudLedgerResponse(data);
      markCloudBetMigrationComplete();
      return loadCompactCloudLedger(requestJSON);
    });
    initialRead.then(data => {
      requireCloudLedgerResponse(data);
      if (disposed || generation !== cloudLedgerGenerationRef.current || betMutationBusyRef.current) return;
      if (!migrationComplete) markCloudBetMigrationComplete();
      betsRef.current = data.bets;
      setBets(data.bets);
      setCalibrationStatus(data.calibration || null);
      cloudSyncRetryAtRef.current = 0;
      setCloudLedgerStatus({ state: 'ready', code: '', message: '' });
    }).catch(cause => {
      if (!disposed && generation === cloudLedgerGenerationRef.current) reportCloudLedgerFailure(cause);
    }).finally(() => {
      if (!disposed && generation === cloudLedgerGenerationRef.current) {
        cloudSyncBusyRef.current = false;
        setCloudLedgerBusy(false);
      }
    });
    return () => { disposed = true; };
  }, []);
  useEffect(() => {
    betsRef.current = bets;
    if (storageReady) saveCompactStore({ settings, bets, activeLeague: league });
  }, [settings, bets, league, storageReady]);
  useEffect(() => {
    if (!storageReady) return undefined;
    const runId = new URLSearchParams(window.location.search).get('analysisRun');
    if (!runId || !/^[a-zA-Z0-9_:-]{8,300}$/.test(runId)) return undefined;
    let active = true;
    let timer;
    const deadline = Date.now() + 120000;
    async function loadNotificationResult() {
      try {
        const state = await requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(runId)}`, {}, 30000);
        if (!active) return;
        if (state.status !== 'completed') {
          if (['failed', 'cancelled'].includes(state.status) || Date.now() > deadline) throw new Error('工作尚未完成或已中止，請回到分析頁確認。');
          setNotificationResultNotice('正在取得該次分析結果…');
          timer = window.setTimeout(loadNotificationResult, 2000);
          return;
        }
        const batches = state.result?.batches || [state.result];
        // Validate the entire response before changing any board or run state.
        const nbaBatch = batches.find(batch => batch?.league === 'NBA');
        if (nbaBatch) {
          setNbaNotificationJob({ runId, date: nbaBatch.date, startedAt: new Date().toISOString() });
          if (batches.length === 1) selectNba();
        }
        const soccerBatches = batches.filter(batch => isSoccerAnalysisLeague(batch?.league));
        if (soccerBatches.some(batch => !soccerAnalysisResultHref(batch.league, batch.date, runId))) throw new Error('足球通知結果聯盟、日期或工作無效');
        const restored = batches.filter(batch => LEAGUE_IDS.includes(batch?.league)).map(batch => {
          if (!LEAGUE_IDS.includes(batch?.league) || !/^\d{4}-\d{2}-\d{2}$/.test(batch?.date)) throw new Error('通知結果聯盟或日期無效');
          const next = materializeAllLeagueResult(batch, [], compactAnalysisData);
          if (next.some(item => !analysisItemMatchesScope(item, { league: batch.league, date: batch.date }))) throw new Error('通知結果賽事身分不符');
          return { batch, next };
        });
        let first = null;
        let skipped = false;
        const visibleJobBeforeRestore = loadBackgroundJob(currentLeagueRef.current, currentDateRef.current, boardRef.current);
        const ownsVisibleOperation = visibleJobBeforeRestore?.runId === runId
          || independentRunsRef.current.get(`${currentLeagueRef.current}:${currentDateRef.current}`)?.runId === runId;
        let completedRun = allLeagueRunRef.current?.runId === runId
          ? { ...allLeagueRunRef.current, state: 'completed', completedAt: new Date().toISOString() } : null;
        const nhlBatch = batches.find(batch => batch?.league === 'NHL');
        if (nhlBatch) {
          if (!nhlAnalysisResultHref(nhlBatch.date, runId)) throw new Error('NHL 通知結果日期或工作識別無效');
          setNhlNotificationScope({ date: nhlBatch.date, runId });
        }
        if (nhlBatch && completedRun) completedRun = updateAllLeagueAnalysisLeague(completedRun, 'NHL', {
          ...summarizeAllLeagueBatchResult(nhlBatch), resultLoaded: true,
          message: `NHL 賽前影子分析已處理，請開啟 NHL 查看｜${nhlBatch.date}`,
        });
        for (const batch of soccerBatches) if (completedRun) completedRun = updateAllLeagueAnalysisLeague(completedRun, batch.league, {
          ...summarizeAllLeagueBatchResult(batch), boardDate: batch.date, resultLoaded: true, message: '足球研究結果已保存，請開啟該聯盟查看',
        });
        for (const { batch, next } of restored) {
          const scope = `${batch.league}:${batch.date}`;
          const session = independentRunsRef.current.get(scope);
          const pending = loadBackgroundJob(batch.league, batch.date, next);
          // An older notification must never replace a newer job's cards/lock.
          if (completedRun?.leagues?.[batch.league]?.resultSuperseded === true
            || (session && ['preparing', 'running'].includes(session.status) && session.runId !== runId)
            || (pending?.runId && pending.runId !== runId && pending.completedReceipt !== true)) {
            skipped = true;
            continue;
          }
          const receipt = saveCompletedAnalysisReceipt({ runId, league: batch.league, date: batch.date }, batch);
          saveAnalysisBoardCache(batch.league, batch.date, next);
          allLeagueBoardsRef.current.set(scope, next);
          if (!receipt.completed || receipt.stored) clearBackgroundJob(batch.league, batch.date, runId);
          if (session?.runId === runId) {
            session.status = 'completed';
            session.message = batch.ok ? '分析完成' : '分析結束｜部分項目未完成';
            session.needsRecovery = false;
            session.resultLoaded = true;
          }
          if (requestedRecoveryScopeRef.current === scope) requestedRecoveryScopeRef.current = null;
          if (completedRun) completedRun = updateAllLeagueAnalysisLeague(completedRun, batch.league, {
            ...summarizeAllLeagueBatchResult(batch), resultLoaded: true, message: '',
          });
          leagueDatesRef.current[batch.league] = batch.date;
          manualDateSelectionRef.current.add(batch.league);
          if (!first) first = { ...batch, board: next };
        }
        if (completedRun) publishAllLeagueRun(completedRun);
        setIndependentRunRevision(value => value + 1);
        const unrelatedOperation = operationBusyRef.current && !ownsVisibleOperation;
        const unrelatedAllLeague = allLeagueRunRef.current?.runId !== runId
          && ['preparing', 'running'].includes(allLeagueRunRef.current?.state);
        if (first && !unrelatedOperation && !unrelatedAllLeague && !allLeagueBusyRef.current) {
          // Invalidate an in-flight old poll before installing the terminal board.
          analysisGenerationRef.current += 1;
          releaseOperation();
          setProgress({ active: false, done: first.completed, running: 0, total: first.total, label: '分析已完成' });
          currentLeagueRef.current = first.league;
          currentDateRef.current = first.date;
          setLeague(first.league);
          setDate(first.date);
          boardRef.current = first.board;
          setBoard(first.board);
          setSchedule(first.board.map(item => item.game));
          setTab('board');
        }
        setNotificationResultNotice(`${skipped ? '部分聯盟有較新的分析工作，保留該工作；' : ''}已取得通知對應的原始分析，未重新計算：${batches.map(b => `${b.league} ${b.date} 完成 ${b.completed}/${b.total} 場`).join('｜')}。可切換聯盟查看；盤口仍需重新核對。`);
      } catch (error) {
        if (active) setNotificationResultNotice(`通知結果載入失敗：${error.message}。請重新整理重試，不會啟動重算。`);
      }
    }
    loadNotificationResult();
    return () => { active = false; window.clearTimeout(timer); };
  }, [storageReady]);
  useEffect(() => {
    if (!storageReady) return;
    const saved = loadAllLeagueAnalysisRun(date);
    if (isInterruptedPreSubmitRun(saved)) {
      // Without a durable run id there is no server analysis failure to show.
      // Remove the local-only interruption so reload always unlocks the buttons.
      clearAllLeagueAnalysisRun(saved);
      allLeagueRunRef.current = null;
      setAllLeagueRun(null);
      setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
      return;
    }
    setAllLeagueRun(saved);
  }, [date, storageReady]);
  useEffect(() => {
    if (!storageReady || !allLeagueRun?.runId
      || !['preparing', 'running'].includes(String(allLeagueRun.state || ''))) return undefined;
    let active = true;
    let timer;
    const expectedRunId = allLeagueRun.runId;
    const stillCurrentRun = () => active && allLeagueRunRef.current?.runId === expectedRunId;
    const pollSummary = async () => {
      if (!stillCurrentRun()) return;
      try {
        const state = await requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(expectedRunId)}&summary=1&t=${Date.now()}`, {}, 30000);
        if (!stillCurrentRun()) return;
        if (Array.isArray(state.leagueProgress)) {
          publishAllLeagueRun(applyAllLeagueLiveProgress(allLeagueRunRef.current, state.leagueProgress));
        }
        if (state.status === 'completed') {
          const saved = loadAllLeagueAnalysisRun(date);
          const latest = saved?.runId === expectedRunId ? saved : allLeagueRunRef.current;
          let completedRun = {
            ...latest,
            state: 'completed',
            completedAt: new Date().toISOString(),
          };
          const resultByLeague = new Map((state.result?.batches || [])
            .map(batch => [String(batch?.league || '').toUpperCase(), batch]));
          for (const id of analysisLeagueIdsForRun(allLeagueRunRef.current)) {
            const batch = resultByLeague.get(id);
            if (!batch) continue;
            const batchDate = batch.date || allLeagueBoardDate(completedRun, id, completedRun.date);
            const summary = summarizeAllLeagueBatchResult(batch);
            let resultLoaded = Number(batch.total) === 0 || id === 'NHL' || isSoccerAnalysisLeague(id);
            let loadError = '';
            if (LEAGUE_IDS.includes(id) && Number(batch.total) > 0) {
              const superseded = () => completedRun.leagues?.[id]?.resultSuperseded === true
                || allLeagueRunRef.current?.leagues?.[id]?.resultSuperseded === true;
              if (superseded()) continue;
              try {
                const full = await requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(expectedRunId)}&league=${encodeURIComponent(id)}`, {}, 30000);
                if (!stillCurrentRun()) return;
                if (superseded()) continue;
                if (full.status !== 'completed' || full.result?.league !== id || full.result?.date !== batchDate) throw new Error('結果聯盟或日期不符');
                let next = materializeAllLeagueResult(full.result, loadAnalysisBoardCache(id, batchDate), compactAnalysisData);
                if (submittedAllLeagueRunRef.current === expectedRunId
                  && currentLeagueRef.current === id && currentDateRef.current === batchDate) {
                  next = await verifyCompletedBoard(next, id, batchDate, analysisGenerationRef.current);
                  if (!stillCurrentRun()) return;
                }
                if (superseded()) continue;
                if (next.some(item => !analysisItemMatchesScope(item, { league: id, date: batchDate }))) throw new Error('結果賽事識別不符');
                const recovery = saveCompletedAnalysisReceipt({ runId: expectedRunId, league: id, date: batchDate }, full.result);
                allLeagueBoardsRef.current.set(`${id}:${batchDate}`, next);
                saveAnalysisBoardCache(id, batchDate, next);
                if (currentLeagueRef.current === id && currentDateRef.current === batchDate) {
                  boardRef.current = next;
                  setBoard(next);
                  setSchedule(next.map(item => item.game));
                }
                resultLoaded = true;
                if (!recovery.completed || recovery.stored) clearBackgroundJob(id, batchDate, expectedRunId);
              } catch (cause) {
                if (!stillCurrentRun()) return;
                loadError = `結果尚未載入：${String(cause?.message || cause)}。請按「載入先前分析（不重算）」重試。`;
              }
            }
            completedRun = updateAllLeagueAnalysisLeague(completedRun, id, {
              boardDate: batchDate,
              ...summary,
              status: LEAGUE_IDS.includes(id) && !resultLoaded && Number(batch.total) > 0 ? 'result_pending' : summary.status,
              serverStatus: summary.status,
              resultLoaded,
              message: loadError || (isSoccerAnalysisLeague(id) && Number(batch.total) > 0
                ? `研究處理 ${summary.completed}/${summary.total} 場${summary.blocked ? `｜資料不足 ${summary.blocked} 場` : ''}${summary.failed ? `｜失敗 ${summary.failed} 場` : ''}，請開啟足球頁查看`
                : id === 'NHL' && Number(batch.total) > 0
                ? summary.completed > 0 ? `${(batch.results || []).filter(row => row?.saved === true).length}/${summary.completed} 場影子分析已保存，請開啟 NHL 查看；正式盤口評分尚未就緒` : 'NHL 賽前資料不足，請開啟 NHL 查看核對結果'
                : batch.emptyReason === 'no_games' ? '今日沒有賽前場次'
                : batch.emptyReason === 'no_open_markets' ? '今日盤口尚未開出'
                  : LEAGUE_IDS.includes(id) && !resultLoaded ? '伺服器工作已結束；請按「載入先前分析（不重算）」取得結果。' : ''),
            });
          }
          for (const id of LEAGUE_IDS) {
            const latestScope = allLeagueRunRef.current?.leagues?.[id];
            if (latestScope?.resultSuperseded) completedRun = updateAllLeagueAnalysisLeague(completedRun, id, latestScope);
          }
          publishAllLeagueRun(completedRun);
          if (!operationBusyRef.current) setProgress(value => ({ ...value, active: false, running: 0 }));
          setBackgroundJobRevision(value => value + 1);
          return;
        }
        if (['failed', 'cancelled'].includes(String(state.status || '').toLowerCase())) {
          const saved = loadAllLeagueAnalysisRun(date);
          const latest = saved?.runId === expectedRunId ? saved : allLeagueRunRef.current;
          let failedRun = { ...latest, state: 'completed', completedAt: new Date().toISOString() };
          for (const id of analysisLeagueIdsForRun(allLeagueRunRef.current)) {
            const status = failedRun.leagues?.[id]?.status;
            if (!ALL_LEAGUE_TERMINAL_STATUSES.includes(status)) {
              failedRun = updateAllLeagueAnalysisLeague(failedRun, id, {
                status: 'failed', message: '四聯盟伺服器背景工作未完成',
              });
            }
            clearBackgroundJob(id, allLeagueBoardDate(failedRun, id, failedRun.date), expectedRunId);
          }
          publishAllLeagueRun(failedRun);
          setProgress(value => ({ ...value, active: false, running: 0, label: '四聯盟伺服器背景工作未完成' }));
          setBackgroundJobRevision(value => value + 1);
          return;
        }
      } catch (cause) {
        if (!stillCurrentRun()) return;
        const failure = analysisFailureState(cause);
        if (failure.permanent) {
          const saved = loadAllLeagueAnalysisRun(date);
          const latest = saved?.runId === expectedRunId ? saved : allLeagueRunRef.current;
          let failedRun = { ...latest, state: 'completed', completedAt: new Date().toISOString() };
          for (const id of analysisLeagueIdsForRun(allLeagueRunRef.current)) {
            if (!ALL_LEAGUE_TERMINAL_STATUSES.includes(failedRun.leagues?.[id]?.status)) {
              failedRun = updateAllLeagueAnalysisLeague(failedRun, id, {
                status: 'failed',
                message: failure.status === 404 ? '背景工作已失效，請重新執行' : failure.message,
              });
            }
            clearBackgroundJob(id, allLeagueBoardDate(failedRun, id, failedRun.date), expectedRunId);
          }
          publishAllLeagueRun(failedRun);
          setProgress(value => ({ ...value, active: false, running: 0, label: '四聯盟背景工作已停止' }));
          setBackgroundJobRevision(value => value + 1);
          setError(failure.status === 404
            ? '先前的四聯盟背景工作已失效，按鈕已解鎖，請重新分析。'
            : failure.message);
          return;
        }
        // The durable workflow keeps running when the browser temporarily
        // loses its connection. Poll again without resetting any league.
      }
      if (stillCurrentRun()) timer = window.setTimeout(pollSummary, 2500);
    };
    void pollSummary();
    return () => { active = false; window.clearTimeout(timer); };
  }, [storageReady, date, allLeagueRun?.runId, allLeagueRun?.state]);
  useEffect(() => {
    if (!storageReady || !['bets', 'performanceStats'].includes(tab) || cloudLedgerStatus.state !== 'ready') return undefined;
    refreshSettlements('');
    const onVisible = () => { if (document.visibilityState === 'visible') refreshSettlements(''); };
    const timer = window.setInterval(() => refreshSettlements(''), CLOUD_LEDGER_VISIBLE_REFRESH_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [storageReady, tab, league, cloudLedgerStatus.state]);
  useEffect(() => {
    if (!storageReady || cloudLedgerStatus.state !== 'unavailable') return undefined;
    let disposed = false;
    let timer;
    const attemptWhenDue = () => {
      if (disposed || document.visibilityState !== 'visible') return;
      const delay = Math.max(0, Number(cloudLedgerStatus.retryAt || cloudSyncRetryAtRef.current || 0) - Date.now());
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (!disposed) void probeCloudLedgerRecovery(); }, delay);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') attemptWhenDue(); };
    attemptWhenDue();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [storageReady, cloudLedgerStatus.state, cloudLedgerStatus.retryAt]);
  useEffect(() => {
    currentDateRef.current = date;
    currentLeagueRef.current = league;
    leagueDatesRef.current[league] = date;
    analysisGenerationRef.current += 1;
    snapshots.current.clear();
    creditRevisionRef.current = '';
    officialPrestartCheckedAtRef.current = 0;
    autoAnalyzeHashRef.current = '';
    coreDataBlockRetryRef.current.clear();
    setAcknowledgedReaderKey('');
    const restoredBoard = storageReady ? (allLeagueBoardsRef.current.get(`${league}:${date}`) || loadAnalysisBoardCache(league, date)) : [];
    boardRef.current = restoredBoard;
    restoredBoardNeedsValidationRef.current = restoredBoard.length > 0
      && !manualAnalysisScopesRef.current.has(`${league}:${date}`);
    setSchedule(restoredBoard.map(item => item.game));
    setBoard(restoredBoard);
    setError('');
    if (restoredBoard.length) setNotice(`已恢復 ${restoredBoard.length} 場上一版分析；分數保留顯示，未啟動重算，請手動按分析以驗證最新盤口。`);
    readerStatusRef.current = null;
    readerStatusHighWaterRef.current = null;
    setReaderStatus(null);
  }, [date, league, storageReady]);
  useEffect(() => {
    // Switching to a finished league from the explicitly started all-league run
    // still needs current prices; cached display data alone never unlocks bets.
    if (!storageReady || allLeagueRun?.state !== 'completed'
      || submittedAllLeagueRunRef.current !== allLeagueRun?.runId
      || !allLeagueRun?.leagues?.[league]?.resultLoaded
      || !boardRef.current.some(item => item.status === 'done' && !item.readerPayloadHash)) return;
    const generation = analysisGenerationRef.current;
    let active = true;
    void verifyCompletedBoard(boardRef.current, league, date, generation).then(next => {
      if (!active || generation !== analysisGenerationRef.current
        || currentLeagueRef.current !== league || currentDateRef.current !== date) return;
      boardRef.current = next;
      setBoard(next);
    });
    return () => { active = false; };
  }, [storageReady, league, date, allLeagueRun?.state, allLeagueRun?.runId]);
  useEffect(() => {
    if (!storageReady) return undefined;
    let active = true;
    let polling = false;
    let timer;
    const reconcile = async () => {
      if (!active || polling) return;
      window.clearTimeout(timer);
      polling = true;
      try {
        if (document.visibilityState === 'visible') {
          const changed = await reconcileInactiveIndependentRuns(independentRunsRef.current, {
            getVisibleScope: () => `${currentLeagueRef.current}:${currentDateRef.current}`,
            isActive: () => active,
            readStatus: runId => requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(runId)}&summary=1&t=${Date.now()}`, {}, 30000),
            readCompletedResult: (runId, id) => requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(runId)}&league=${encodeURIComponent(id)}`, {}, 30000),
            onCompleted: ({ scope, runId, league: id, date: batchDate, result }) => {
              const previous = allLeagueBoardsRef.current.get(scope) || loadAnalysisBoardCache(id, batchDate);
              const next = materializeAllLeagueResult(result, previous, compactAnalysisData);
              if (next.some(item => !analysisItemMatchesScope(item, { league: id, date: batchDate }))) throw new Error('背景結果賽事識別不符');
              saveCompletedAnalysisReceipt({ runId, league: id, date: batchDate }, result);
              saveAnalysisBoardCache(id, batchDate, next);
              allLeagueBoardsRef.current.set(scope, next);
            },
          });
          if (active && changed) setIndependentRunRevision(value => value + 1);
        }
      } finally {
        polling = false;
        if (active) timer = window.setTimeout(reconcile, 15000);
      }
    };
    const onVisible = () => { if (document.visibilityState === 'visible') void reconcile(); };
    void reconcile();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      active = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [storageReady, league, date, independentRunRevision]);
  useEffect(() => {
    if (!storageReady) return undefined;
    // Restoring a receipt is a network operation, not a reason to lock entry.
    // Only explicit recovery or a run started in this session may attach.
    const sessionRun = independentRunsRef.current.get(`${league}:${date}`);
    if (sessionRun?.status === 'preparing') {
      operationBusyRef.current = true;
      setBusy(true);
      setProgress({ active: true, done: 0, running: 1, total: 1, label: sessionRun.message });
      return undefined;
    }
    if (requestedRecoveryScopeRef.current !== `${league}:${date}`) return undefined;
    const saved = loadBackgroundJob(league, date, boardRef.current);
    if (!saved?.runId) return undefined;
    if (completedRecoveryFailuresRef.current.has(`${league}|||${date}|||${saved.runId}`)) return undefined;
    const locksForeground = saved.batchMode !== 'all-leagues';
    if (locksForeground && operationBusyRef.current) return undefined;
    requestedRecoveryScopeRef.current = null;
    if (Array.isArray(saved.preparedBoard)) {
      setSchedule(saved.preparedBoard.map(item => item?.game).filter(Boolean));
      const current = boardRef.current;
      const prepared = mergePreparedLeagueBoard(current, saved.preparedBoard);
      boardRef.current = prepared;
      setBoard(prepared);
    }
    const generation = analysisGenerationRef.current;
    if (locksForeground) {
      operationBusyRef.current = true;
      markAppOperationBusy(true);
      setBusy(true);
    }
    setProgress({ active: true, done: 0, running: 1, total: Number(saved.total) || 1, label: saved.completedReceipt === true ? '正在接回已完成的伺服器結果' : saved.batchMode === 'all-leagues' ? '四聯盟伺服器背景分析中｜可自由切換' : '伺服器背景分析中｜可離開App' });
    setNotice(saved.completedReceipt === true
      ? '正在接回已完成的伺服器結果；原始分數保留，最新 Reader 盤口會另行核對。'
      : saved.batchMode === 'all-leagues'
      ? `已接回 ${league} 的四聯盟背景工作；完成後分數會保存於各自聯盟。`
      : '已接回尚未完成的伺服器背景分析；可以切換畫面，完成後會自動載入。');
    pollBackgroundJob(saved.runId, generation, date, saved.gamePks, { completedReceipt: saved.completedReceipt === true ? saved : null, displayOnly: saved.batchMode === 'all-leagues' }).then(result => {
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== date) return;
      const resultActuallyLoaded = result?.detached !== true && result?.discarded !== true;
      if (sessionRun?.runId === saved.runId && result?.detached !== true) {
        sessionRun.status = 'completed';
        sessionRun.message = result?.discarded ? '完成｜待重新核對盤口'
          : result?.results?.some(row => !row.ok) ? '分析結束｜部分項目未完成' : '分析完成';
        sessionRun.needsRecovery = false;
        sessionRun.resultLoaded = resultActuallyLoaded;
        setIndependentRunRevision(value => value + 1);
      }
      if (saved.batchMode === 'all-leagues' && resultActuallyLoaded && result?.recoveryPersisted === true) {
        const completedRun = loadAllLeagueAnalysisRun(date);
        if (completedRun?.runId === saved.runId) {
          publishAllLeagueRun(updateAllLeagueAnalysisLeague(completedRun, league, { resultLoaded: true, scopeResultVerified: true, status: completedRun.leagues?.[league]?.serverStatus || summarizeAllLeagueBatchResult(result).status, message: '' }));
        }
      }
      if (!resultActuallyLoaded) {
        setNotice('伺服器分析已完成；Reader盤口已更新，結果保留待重新驗證載入。');
        return;
      }
      const rows = Array.isArray(result?.results) ? result.results : [];
      const completed = rows.filter(row => row?.ok).length;
      const blocked = rows.filter(row => !row?.ok && analysisFailureState(row).blocked).length;
      const failed = Math.max(0, (Number(result?.total) || rows.length) - completed - blocked);
      if (result?.restoredCompleted === true) {
        setNotice(`已接回 ${completed} 場已完成的伺服器結果；原始分數已恢復，最新 Reader 盤口正在核對。`);
        return;
      }
      setNotice(`伺服器背景分析已載入：完成 ${completed} 場${blocked ? `｜資料不足 ${blocked} 場` : ''}${failed ? `｜暫時失敗 ${failed} 場` : ''}。`);
    }).catch(cause => {
      if (generation === analysisGenerationRef.current && currentDateRef.current === date) {
        if (sessionRun?.runId === saved.runId) {
          sessionRun.status = 'failed'; sessionRun.message = String(cause?.message || cause);
          sessionRun.needsRecovery = false;
          setIndependentRunRevision(value => value + 1);
        }
        setError(String(cause?.message || cause));
      }
    }).finally(() => {
      if (locksForeground && generation === analysisGenerationRef.current && currentDateRef.current === date) {
        releaseOperation();
        setProgress(value => ({ ...value, active: false }));
      }
    });
    return undefined;
  }, [date, league, storageReady, busy, backgroundJobRevision]);
  useEffect(() => {
    if (!storageReady || !board.some(item => (
      item.customData?.analysis?.results?.length
      || item.customData?.analysis?.directionSlots?.length
    ))) return;
    saveAnalysisBoardCache(league, date, board);
    allLeagueBoardsRef.current.set(`${league}:${date}`, board.filter(item => analysisItemMatchesScope(item, { league, date })));
  }, [board, date, league, storageReady]);
  useEffect(() => {
    const timer = window.setInterval(() => setClockNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setBoard(current => finalizeReaderBoardAtStart(current, clockNow));
  }, [clockNow]);
  useEffect(() => {
    requestJSON('/api/health', {}, 20000, { allowApplicationFailure: true }).then(setHealth).catch(() => setHealth(null));
  }, []);
  useEffect(() => {
    if (!readerEnabled || !analysisEnabled) return undefined;
    let active = true;
    const refreshReader = async () => {
      try {
        const stamp = Date.now();
        // Completed cards may remain cached after midnight. Their presence must
        // not pin the app to yesterday and hide the new board's full slate.
        const hasCurrentPrestartGame = board.some(item => gameIsPrestartNow(item?.game, stamp));
        const [value, latest] = await Promise.all([
          requestJSON(`/api/reader/status?league=${encodeURIComponent(league)}&date=${encodeURIComponent(date)}&includeMarkets=1&t=${stamp}`, {}, 20000),
          requestJSON(`/api/reader/status?league=${encodeURIComponent(league)}&t=${stamp}`, {}, 20000),
        ]);
        if (!active) return;
        if (latest?.fresh
          && /^\d{4}-\d{2}-\d{2}$/.test(String(latest.boardDate || ''))
          && latest.boardDate > currentDateRef.current
          && !manualDateSelectionRef.current.has(league)
          && !hasCurrentPrestartGame
          && !operationBusyRef.current
          && !allLeagueRunning
          && !allLeagueBusyRef.current
          && !readerPollBusyRef.current) {
          setNotice(`已依 ${league} Tai888 Reader 自動切換至 ${latest.boardDate} 盤口日期。`);
          setLeagueBoardDate(league, latest.boardDate);
          return;
        }
        commitReaderStatus(value);
        if (value?.fresh === true && Array.isArray(value?.games) && value.games.length) {
          const latestByPk = new Map(value.games.map(row => [Number(row?.gamePk), row]));
          setBoard(current => current.map(item => {
            if (!gameIsPrestartNow(item?.game, stamp) || ['running', 'queued'].includes(item?.status)) return item;
            const latest = latestByPk.get(Number(item?.game?.gamePk));
            if (!latest) return item;
            const latestMarkets = Array.isArray(latest?.markets) ? latest.markets : [];
            const sameContract = latestMarkets.length > 0 && sameReaderGameMarkets(item?.customMarkets, latestMarkets);
            if (sameContract) return item;
            const preserve = analysisHasCalculatedDirections(item?.customData);
            if (!preserve) return item;
            return {
              ...item,
              readerPayloadHash: null,
              latestMarketCoverage: latest?.marketCoverage || null,
              latestReaderSource: latest?.source || null,
              latestReaderMarkets: latestMarkets,
              pendingReaderAnalysis: latestMarkets.length > 0,
              preservedCurrentReaderGame: latestMarkets.length === 0,
              readerWaitingHandled: latestMarkets.length === 0,
              status: 'done',
              statusLabel: latestMarkets.length
                ? 'Reader盤口已更新｜保留上一版分析｜等待重新分析'
                : 'Reader目前尚未完整開盤｜保留上一版分析',
              error: '',
            };
          }));
        }
        if (value?.fresh || hasCurrentPrestartGame || operationBusyRef.current
          || allLeagueRunning || allLeagueBusyRef.current || readerPollBusyRef.current) return;
        if (!active || !latest?.fresh || !/^\d{4}-\d{2}-\d{2}$/.test(String(latest.boardDate || ''))) return;
        if (latest.boardDate > currentDateRef.current && !manualDateSelectionRef.current.has(league)) {
          setNotice(`已依 Tai888 Reader 自動切換至 ${latest.boardDate} 盤口日期。`);
          setLeagueBoardDate(league, latest.boardDate);
        }
      } catch (cause) {
        if (active) invalidateReaderStatus(cause?.message || cause);
      }
    };
    refreshReader();
    const timer = window.setInterval(refreshReader, READER_RECHECK_INTERVAL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [date, board.length, league, readerEnabled, analysisEnabled, allLeagueRunning]);
  // Reader polling above is read-only. Analysis/repricing requires an explicit
  // analysis button; neither entry, timers nor a completed job may start it.
  useEffect(() => {
    if (!storageReady || !analysisEnabled) return undefined;
    const scope = `${league}:${date}`;
    let active = true;
    let pending = false;
    const observePersonnelSchedule = async () => {
      if (!active || pending || document.visibilityState !== 'visible'
        || currentLeagueRef.current !== league || currentDateRef.current !== date
        || operationBusyRef.current || readerPollBusyRef.current || allLeagueBusyRef.current || allLeagueRunning
        || ['preparing', 'running'].includes(independentRunsRef.current.get(scope)?.status)) return;
      if (!boardRef.current.some(item => analysisHasCalculatedDirections(item.customData)
        && gameIsPrestartNow(item.game, Date.now()))) return;
      const previous = Date.parse(personnelObservationsRef.current[scope]?.observedAt || '');
      if (Number.isFinite(previous) && Date.now() - previous < PERSONNEL_SCHEDULE_POLL_MS) return;
      pending = true;
      try { await fetchScheduleForLeague(league, date, { monitorOnly: true }); }
      catch { /* Failed observation cannot confirm personnel or erase saved analysis. */ }
      finally { pending = false; }
    };
    void observePersonnelSchedule();
    const timer = window.setInterval(observePersonnelSchedule, PERSONNEL_SCHEDULE_POLL_MS);
    document.addEventListener('visibilitychange', observePersonnelSchedule);
    return () => { active = false; window.clearInterval(timer); document.removeEventListener('visibilitychange', observePersonnelSchedule); };
  }, [league, date, storageReady, analysisEnabled, allLeagueRunning]);
  useEffect(() => {
    // A previous league's poll may release the shared Reader lock after this
    // league queued a manual click. Drain from the active render so the old
    // closure cannot either lose that click or run it for the wrong league.
    if (!queuedAnalysis || readerPolling || busy || allLeaguePreparing || allLeagueRunning
      || !analysisEnabled || readerPollBusyRef.current || operationBusyRef.current
      || queuedAnalysisRef.current !== queuedAnalysis
      || queuedAnalysis.league !== league || queuedAnalysis.date !== date) return;
    queuedAnalysisRef.current = null;
    setQueuedAnalysis(null);
    void oneClickAnalyze('', queuedAnalysis.gamePk);
  }, [queuedAnalysis, readerPolling, busy, allLeaguePreparing, allLeagueRunning, analysisEnabled, league, date]);
  const currentReaderHashKey = readerHashKey(date, readerStatus?.payloadHash);
  const readerExecutable = readerEnabled
    && readerStatus?.fresh === true
    && readerStatus?.boardDate === date
    && Boolean(currentReaderHashKey);
  const visibleBets = useMemo(
    () => bets.filter(bet => normalizeLeagueId(bet?.league) === league),
    [bets, league],
  );
  const recordedScopeBets = useMemo(
    () => visibleBets.filter(bet => activeBoard.some(item => item.scopeDate === bet.date && Number(item.game.gamePk) === Number(bet.gamePk)) && bet.status !== 'CANCELLED')
      .sort((left, right) => Date.parse(right.placedAt || 0) - Date.parse(left.placedAt || 0)),
    [visibleBets, activeBoard],
  );

  function getBetState(item, row) {
    const itemDate = item.scopeDate || date;
    const records = bets.filter(bet => betDisplayMatches(bet, itemDate, item.game.gamePk, row, league))
      .sort((left, right) => Date.parse(right.placedAt || 0) - Date.parse(left.placedAt || 0));
    const activeRecords = records.filter(bet => bet.status !== 'CANCELLED');
    return {
      records,
      queued: betQueueEntries.find(entry => entry.key === betPositionIdentity(itemDate, item.game.gamePk, row, league)),
      latest: activeRecords[0] || null,
      exact: activeRecords.find(bet => betPriceMatches(bet, itemDate, item.game.gamePk, row, league)) || null,
      cancelled: records.find(bet => bet.status === 'CANCELLED') || null,
    };
  }

  function updateBoard(gamePk, updater) {
    setBoard(current => current.map(item => item.game.gamePk === gamePk ? updater(item) : item));
  }

  async function fetchScheduleForLeague(targetLeague, targetDate, { commit = false, monitorOnly = false } = {}) {
    const config = leagueConfig(targetLeague);
    if (!config.scheduleEndpoint) throw new Error(`${config.label}正式賽程尚未接入，不能進行分析`);
    const scope = `${targetLeague}:${targetDate}`;
    let pending = scheduleRequestsRef.current.get(scope);
    if (!pending) {
      pending = requestJSONWithTransientRetry(
        `${config.scheduleEndpoint}?league=${encodeURIComponent(targetLeague)}&date=${encodeURIComponent(targetDate)}&t=${Date.now()}`,
        {}, 40000,
      );
      scheduleRequestsRef.current.set(scope, pending);
    }
    let data;
    try { data = await pending; }
    finally { if (scheduleRequestsRef.current.get(scope) === pending) scheduleRequestsRef.current.delete(scope); }
    const observation = personnelScheduleObservation(data, { league: targetLeague, date: targetDate });
    if (observation) setPersonnelObservations(current => {
      if (Date.parse(current[scope]?.observedAt || '') >= Date.parse(observation.observedAt)) return current;
      return { ...current, [scope]: observation };
    });
    const rows = Array.isArray(data.games) ? data.games.filter(game => gameIsPrestartNow(game, Date.now())) : [];
    if (monitorOnly) return rows;
    if (data.ok === true && data.league === targetLeague && data.date === targetDate
      && Array.isArray(data.identitySlate) && typeof data.identityAsOf === 'string') {
      const evidence = { league: targetLeague, date: targetDate,
        identitySlate: data.identitySlate, identityAsOf: data.identityAsOf };
      officialIdentityEvidenceRef.current.set(`${targetLeague}:${targetDate}`, evidence);
      setOfficialIdentityRevision(value => value + 1);
      if (currentDateRef.current === targetDate && currentLeagueRef.current === targetLeague) {
        const reconciled = reconcileOfficialBoardIdentity(boardRef.current, evidence);
        if (reconciled !== boardRef.current) {
          boardRef.current = reconciled;
          setBoard(reconciled);
        }
      }
    }
    if (commit && currentDateRef.current === targetDate && currentLeagueRef.current === targetLeague) setSchedule(rows);
    return rows;
  }

  async function fetchSchedule(targetDate = date) {
    return fetchScheduleForLeague(league, targetDate, { commit: true });
  }

  async function loadGamePicker() {
    const scope = `${league}:${date}`;
    const request = ++gamePickerRequestRef.current;
    setGamePicker({ scope, games: [], selected: '', loading: true });
    setError('');
    try {
      const games = await fetchScheduleForLeague(league, date);
      if (request !== gamePickerRequestRef.current || `${currentLeagueRef.current}:${currentDateRef.current}` !== scope) return;
      setGamePicker({ scope, games, selected: '', loading: false });
      setNotice(games.length ? '已讀取賽程，尚未執行分析。請選擇一場，或按本日全部分析。' : '這個日期目前沒有可分析的賽前賽事。');
    } catch (cause) {
      if (request !== gamePickerRequestRef.current || `${currentLeagueRef.current}:${currentDateRef.current}` !== scope) return;
      setGamePicker({ scope, games: [], selected: '', loading: false });
      setError(cause?.message || '賽程讀取失敗');
    }
  }

  async function fetchReferenceLines(games, targetDate = date, targetGames = []) {
    if (!Array.isArray(games) || !games.length) {
      return { ok: true, configured: false, games: [], failures: [], message: '今日沒有可配對的賽事' };
    }
    const targetLeague = normalizeLeagueId(games[0]?.leagueId || games[0]?.league || league);
    try {
      const targets = (Array.isArray(targetGames) ? targetGames : []).map(row => ({
        gamePk: Number(row?.gamePk || row?.game?.gamePk),
        markets: (Array.isArray(row?.markets) ? row.markets : []).map(market => ({
          market: String(market?.market || ''),
          pick: String(market?.pick || ''),
        })).filter(market => market.market && market.pick),
      })).filter(row => row.gamePk && row.markets.length);
      const result = await requestJSON('/api/reference-lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() },
        body: JSON.stringify({ league: targetLeague, date: targetDate, schedule: games, targets }),
      }, 60000);
      lastReferenceRefreshAtRef.current = Date.now();
      return result;
    } catch (cause) {
      lastReferenceRefreshAtRef.current = Date.now();
      return { ok: false, configured: false, games: [], receipts: cause?.referenceReceipts || [], failures: [], message: `獨立外部市場取得失敗：${String(cause?.message || cause)}` };
    }
  }

  async function confirmLiveReaderHash(targetDate, payloadHash, generation) {
    const live = await requestJSON(`/api/reader/status?league=${encodeURIComponent(league)}&date=${encodeURIComponent(targetDate)}&t=${Date.now()}`, {}, 20000);
    if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
    commitReaderStatus(live);
    const current = readerStatusRef.current;
    return liveReaderHashMatches(targetDate, current, payloadHash);
  }

  function taskReaderStateIsStale(task) {
    const gamePk = Number(task?.game?.gamePk);
    const currentItem = boardRef.current.find(item => Number(item?.game?.gamePk) === gamePk) || null;
    const taskEvidenceHash = readerGameEvidenceHash(task);
    const currentEvidenceHash = String(currentItem?.pendingReaderEvidenceHash
      || readerGameEvidenceHash(currentItem)
      || '').trim();
    // Reader payloadHash and activity time cover the entire league board. A
    // different NPB game can advance both while this game's signed market is
    // unchanged. Once both sides have per-game evidence, that is the only
    // revision boundary that may discard this game's completed work.
    const gameRevisionStale = readerTaskGameRevisionIsStale(taskEvidenceHash, currentEvidenceHash);
    if (gameRevisionStale != null) return gameRevisionStale;
    const liveReader = readerStatusRef.current || {};
    return readerResultIsStale({
      taskPayloadHash: task?.readerPayloadHash,
      livePayloadHash: liveReader?.payloadHash,
      liveBoardDate: liveReader?.boardDate,
      targetDate: currentDateRef.current,
    }) || readerEvidenceIsOlder(
      task?.actualSource,
      currentItem?.actualSource,
      currentItem?.latestReaderSource,
    );
  }

  function directRepriceAuthorityMatches(item, task, now = Date.now()) {
    if (!item
      || Number(item?.game?.gamePk) !== Number(task?.game?.gamePk)
      || !gameIsPrestartNow(item.game, now)) return false;
    const expectedEvidenceHash = readerGameEvidenceHash(task);
    return Boolean(expectedEvidenceHash)
      && item?.pendingReaderEvidenceHash === expectedEvidenceHash;
  }

  function commitAnalysisPayload(task, baseData) {
    if (task?.game?.gamePk && baseData?.game?.gamePk && !sameAnalysisGame(task.game, baseData.game)) return false;
    const game = analysisGameIdentity(task?.game, baseData?.game);
    if (!game?.gamePk || !baseData?.analysis) return false;
    const commitBoard = updater => {
      const next = updater(boardRef.current);
      boardRef.current = next;
      setBoard(next);
      if (storageReady) saveAnalysisBoardCache(league, currentDateRef.current, next);
    };
    const actualMarkets = task?.actualMarkets || [];
    const currentItem = boardRef.current.find(item => Number(item?.game?.gamePk) === Number(game.gamePk)) || null;
    if (taskReaderStateIsStale(task)) return false;
    const preservePrevious = shouldPreserveCalculatedAnalysis(
      currentItem?.customData,
      baseData,
      actualMarkets,
    );
    const unopenedOnly = analysisIsUnopenedOnly(baseData);
    if (preservePrevious || unopenedOnly) {
      commitBoard(current => current.map(item => {
        if (Number(item?.game?.gamePk) !== Number(game.gamePk)) return item;
        const preserve = preservePrevious && analysisHasCalculatedDirections(item?.customData);
        const readerMissing = actualMarkets.length === 0;
        return {
          ...item,
          game,
          latestMarketCoverage: task?.marketCoverage || null,
          latestReaderSource: task?.actualSource || null,
          readerPayloadHash: null,
          pendingReaderEvidenceHash: null,
          status: preserve ? 'done' : 'unopened',
          statusLabel: task?.unavailableReason === 'reader-identity-unresolved'
            ? '場次待核對｜暫停使用此場盤口'
            : preserve
            ? readerMissing
              ? 'Reader目前未呈現盤口｜保留上一版分析'
              : 'Reader目前部分市場尚未開盤｜保留上一版分析'
            : task?.unavailableReason === 'not-rendered-by-reader'
              ? 'Reader目前未呈現盤口｜持續自動監看'
              : 'Tai888目前尚未開盤｜持續自動監看',
          referenceData: preserve ? item.referenceData : null,
          customData: preserve ? item.customData : null,
          customMarkets: preserve ? item.customMarkets : [],
          restoredFromCache: false,
          analysisFailure: null,
          pendingReaderAnalysis: false,
          preservedCurrentReaderGame: preserve,
          readerWaitingHandled: true,
          error: '',
        };
      }));
      return true;
    }
    coreDataBlockRetryRef.current.delete(coreDataBlockKey(league, currentDateRef.current, game.gamePk, readerGameEvidenceHash(task)));
    snapshots.current.set(game.gamePk, baseData.repriceSnapshot);
    commitBoard(current => {
      const previous = current.find(item => Number(item?.game?.gamePk) === Number(game.gamePk)) || {};
      const completed = {
        ...previous,
        game,
        actualSource: task?.actualSource || previous.actualSource || null,
        marketCoverage: task?.marketCoverage || previous.marketCoverage || null,
        latestMarketCoverage: null,
        latestReaderSource: null,
        latestReaderMarkets: null,
        readerProvenance: task?.readerProvenance || previous.readerProvenance || null,
        readerPayloadHash: task?.readerPayloadHash || previous.readerPayloadHash || null,
        pendingReaderEvidenceHash: null,
        referenceData: compactAnalysisData(baseData),
        mode: 'actual',
        status: 'done',
        statusLabel: Number(baseData?.analysis?.calculatedDirectionCount || 0) === 0
          ? '八方向槽位已保存｜目前尚未開盤或市場資料異常'
          : baseData.pitPersistence?.confirmed
            ? 'Tai888盤口分析完成｜快照保存已確認'
            : '模型分析完成｜PIT未保存、實際下注紀錄暫停',
        customMarkets: actualMarkets,
        verificationMarkets: task?.verificationMarkets || previous.verificationMarkets || [],
        referenceEvidence: task?.referenceEvidence || null,
        customData: compactAnalysisData(baseData),
        restoredFromCache: false,
        analysisFailure: null,
        pendingReaderAnalysis: false,
        preservedCurrentReaderGame: false,
        readerWaitingHandled: false,
        error: '',
      };
      return previous.game
        ? current.map(item => Number(item?.game?.gamePk) === Number(game.gamePk) ? completed : item)
        : [...current, completed];
    });
    return true;
  }

  function commitAnalysisFailure(task, value) {
    const game = task?.game;
    if (!game?.gamePk || taskReaderStateIsStale(task)) return false;
    const failure = analysisFailureState(value);
    const terminalGame = failure.code === 'GAME_ALREADY_STARTED';
    const payloadHash = task?.readerPayloadHash || '';
    const evidenceHash = readerGameEvidenceHash(task);
    const retryAt = failure.blocked ? Date.now() + CORE_DATA_BLOCK_RECHECK_MS : 0;
    if (failure.blocked && evidenceHash) {
      coreDataBlockRetryRef.current.set(
        coreDataBlockKey(league, currentDateRef.current, game.gamePk, evidenceHash),
        retryAt,
      );
    }
    setBoard(current => {
      const previous = current.find(item => Number(item?.game?.gamePk) === Number(game.gamePk)) || {};
      if (terminalGame && !analysisHasCalculatedDirections(previous.customData)) {
        return current.filter(item => Number(item?.game?.gamePk) !== Number(game.gamePk));
      }
      const failed = {
        ...previous,
        game,
        readerPayloadHash: null,
        pendingReaderEvidenceHash: null,
        latestMarketCoverage: terminalGame ? null : previous.latestMarketCoverage || null,
        latestReaderSource: terminalGame ? null : previous.latestReaderSource || null,
        pendingReaderAnalysis: terminalGame ? false : previous.pendingReaderAnalysis === true,
        preservedCurrentReaderGame: terminalGame ? false : previous.preservedCurrentReaderGame === true,
        readerWaitingHandled: terminalGame ? false : previous.readerWaitingHandled === true,
        status: terminalGame ? 'done' : failure.blocked ? 'blocked' : 'failed',
        statusLabel: terminalGame
          ? '比賽已開始、延期或取消｜保留賽前分析｜停止記錄新下注'
          : failure.blocked
          ? previous.customData ? '資料不足｜保留上一版結果' : '資料不足｜QA BLOCK｜不評分'
          : previous.customData ? '更新失敗｜保留上一版結果' : '分析失敗',
        analysisFailure: {
          code: failure.code,
          status: failure.status,
          blocking: failure.blocking,
          warnings: failure.warnings,
          permanent: failure.permanent,
          blocked: failure.blocked,
          readerPayloadHash: terminalGame ? null : payloadHash || previous.readerPayloadHash || null,
          readerEvidenceHash: evidenceHash || null,
          retryAt: retryAt ? new Date(retryAt).toISOString() : null,
        },
        error: failure.message,
      };
      return previous.game
        ? current.map(item => Number(item?.game?.gamePk) === Number(game.gamePk) ? failed : item)
        : [...current, failed];
    });
    return true;
  }

  function releaseTerminalBackgroundCards(gamePks = [], workflowStatus = 'failed') {
    const targets = new Set((Array.isArray(gamePks) ? gamePks : [])
      .map(Number)
      .filter(Number.isFinite));
    const now = Date.now();
    setBoard(current => finalizeReaderBoardAtStart(current.flatMap(item => {
      if (!['queued', 'running'].includes(item?.status)
        || (targets.size && !targets.has(Number(item?.game?.gamePk)))) return [item];
      if (!gameIsPrestartNow(item?.game, now) && !analysisHasCalculatedDirections(item?.customData)) return [];
      const preserve = analysisHasCalculatedDirections(item?.customData);
      const cancelled = String(workflowStatus || '').toLowerCase() === 'cancelled';
      return [{
        ...item,
        readerPayloadHash: null,
        latestMarketCoverage: null,
        latestReaderSource: null,
        pendingReaderEvidenceHash: null,
        pendingReaderAnalysis: false,
        preservedCurrentReaderGame: false,
        readerWaitingHandled: false,
        status: 'failed',
        statusLabel: preserve
          ? `${cancelled ? '背景分析已取消' : '背景分析未完成'}｜保留上一版結果｜等待自動重試`
          : `${cancelled ? '背景分析已取消' : '背景分析未完成'}｜等待自動重試`,
        analysisFailure: {
          code: cancelled ? 'BACKGROUND_JOB_CANCELLED' : 'BACKGROUND_JOB_FAILED',
          status: null,
          blocking: [],
          warnings: [],
          permanent: false,
          blocked: false,
          readerPayloadHash: null,
          readerEvidenceHash: null,
          retryAt: null,
        },
        error: cancelled ? '伺服器背景分析已取消' : '伺服器背景分析未完成',
      }];
    }), now));
  }

  async function verifyCompletedBoard(board, targetLeague, targetDate, generation) {
    const games = board.filter(item => item.status === 'done' && item.customData?.analysis
      && gameIsPrestartNow(item.game)).map(item => item.game);
    if (!games.length) return board;
    try {
      const credit = await requestJSON('/api/credit-lines', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() },
        body: JSON.stringify({ league: targetLeague, date: targetDate, schedule: games }),
      }, 20000);
      if (generation !== analysisGenerationRef.current || currentLeagueRef.current !== targetLeague
        || currentDateRef.current !== targetDate) return board;
      if (credit?.readerStatus) commitReaderStatus({ ...credit.readerStatus,
        fresh: credit.readerFresh === true && credit.blocked !== true,
        boardDate: credit.boardDate, payloadHash: credit.payloadHash,
        rawBoardHash: credit.rawBoardHash, observedAt: credit.observedAt,
        receivedAt: credit.receivedAt, pageActivityAt: credit.pageActivityAt,
      });
      return validateCompletedGamesWithReader(board, credit, { league: targetLeague, date: targetDate });
    } catch {
      // Displayed results survive a failed verification. No new authority is granted.
      return board;
    }
  }

  function pollBackgroundJob(runId, generation, targetDate, gamePks = [], { completedReceipt = null, displayOnly = false } = {}) {
    const pollKey = `${runId}|||${generation}|||${targetDate}`;
    const currentPoll = backgroundJobPollsRef.current.get(pollKey);
    if (currentPoll) return currentPoll;
    const poll = (async () => {
      let readerWaitDelayMs = 2500;
      let lastProgressRevision = -1;
      let lastReaderCheck = 0;
      while (generation === analysisGenerationRef.current && currentDateRef.current === targetDate) {
        try {
          const state = await requestJSON(`/api/analysis-jobs?runId=${encodeURIComponent(runId)}&league=${encodeURIComponent(league)}&afterRevision=${lastProgressRevision}&t=${Date.now()}`, {}, 30000);
          if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) {
            return { detached: true, total: 0, completed: 0, results: [] };
          }
          const scopedResult = displayOnly && state.status === 'running' && state.runId === runId
            && gamePks.length > 0 && state.progress?.total === gamePks.length
            && state.progress?.results?.length === gamePks.length
            && Array.isArray(state.progress.runningGamePks) && !state.progress.runningGamePks.length ? state.progress : null;
          if (state.status === 'completed' || scopedResult) {
            const result = scopedResult || state.result || {};
            const rows = Array.isArray(result.results) ? result.results : [];
            if (displayOnly && !completedReceipt) {
              if (result.league !== league || result.date !== targetDate) throw Object.assign(new Error('結果聯盟或日期不符'), { backgroundFatal: true });
              let next = scopedResult
                ? applyAnalysisJobProgress(result, boardRef.current, { league, date: targetDate, gamePks }, compactAnalysisData).board
                : materializeAllLeagueResult(result, boardRef.current, compactAnalysisData);
              if (next.some(item => !analysisItemMatchesScope(item, { league, date: targetDate }))) throw Object.assign(new Error('結果賽事識別不符'), { backgroundFatal: true });
              next = await verifyCompletedBoard(next, league, targetDate, generation);
              if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return { detached: true };
              const recovery = saveCompletedAnalysisReceipt({ runId, league, date: targetDate }, result);
              allLeagueBoardsRef.current.set(`${league}:${targetDate}`, next);
              boardRef.current = next;
              setBoard(next);
              setSchedule(next.map(item => item.game));
              saveAnalysisBoardCache(league, targetDate, next);
              if (!recovery.completed || recovery.stored) clearBackgroundJob(league, targetDate, runId);
              setProgress(value => ({ ...value, active: false, running: 0 }));
              return { ...result, recoveryPersisted: true };
            }
            if (completedReceipt) {
              const verified = createCompletedAnalysisReceipt(completedReceipt, result);
              if (!verified || completedReceipt.gamePks.some(gamePk => !verified.gamePks.includes(gamePk)
                || verified.gameVersions?.[gamePk]?.fingerprint !== completedReceipt.gameVersions?.[gamePk]?.fingerprint)) {
                const failure = new Error('已完成背景結果與保存的聯盟／日期／賽事識別不符；未載入異常資料。');
                failure.backgroundFatal = true;
                throw failure;
              }
              const missing = new Set(completedReceipt.missingGamePks || completedReceipt.gamePks);
              const restoredRows = rows.filter(row => row?.ok === true && missing.has(Number(row?.task?.game?.gamePk)));
              const entry = createAnalysisBoardCacheEntry({ league, date: targetDate, board: restoredRows.map(row => (
                preserveCompletedReaderResult(null, row, null, compactAnalysisData(row.payload))
              )).filter(Boolean) });
              const restored = restoreAnalysisBoardCache(entry, { league, date: targetDate });
              const current = boardRef.current;
              const byPk = new Map(current.map(item => [Number(item?.game?.gamePk), item]));
              for (const item of restored) {
                const previous = byPk.get(Number(item.game.gamePk));
                if (!completedReceiptGameMatches(previous, completedReceipt, Number(item.game.gamePk))) {
                  byPk.set(Number(item.game.gamePk), item);
                }
              }
              const next = [...byPk.values()].sort((left, right) => Date.parse(left?.game?.gameDate || '') - Date.parse(right?.game?.gameDate || ''));
              boardRef.current = next;
              setBoard(next);
              setSchedule(next.map(item => item.game));
              saveAnalysisBoardCache(league, targetDate, next);
              // Identical to an ordinary cache restore: retain immutable
              // displayed values, then let the existing Reader poll validate
              // current execution authority and refresh stale core inputs.
              restoredBoardNeedsValidationRef.current = false;
              return { ...result, results: restoredRows, restoredCompleted: true, recoveryPersisted: true };
            }
            const completedRecovery = saveCompletedAnalysisReceipt({ runId, league, date: targetDate }, result);
            const clearCompletedJobAfterReceipt = () => {
              if (!completedRecovery.completed || (completedRecovery.stored && !completedRecovery.retainJob)) {
                clearBackgroundJob(result.league || league, result.date || targetDate, runId);
              }
            };
            let applicableRows = rows;
            const discardedReaderPks = new Set();
            const expectedReaderHashes = [...new Set(applicableRows
              .map(row => String(row?.task?.readerPayloadHash || '').trim()).filter(Boolean))];
            if (expectedReaderHashes.length) {
              const officialGames = await fetchSchedule(targetDate);
              if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) {
                return { detached: true, total: 0, completed: 0, results: [] };
              }
              const officialPks = new Set(officialGames.map(game => Number(game.gamePk)));
              const obsoletePks = new Set(applicableRows
                .filter(row => row?.task?.readerPayloadHash)
                .map(row => Number(row?.task?.game?.gamePk))
                .filter(gamePk => Number.isFinite(gamePk) && !officialPks.has(gamePk)));
              if (obsoletePks.size) {
                obsoletePks.forEach(gamePk => discardedReaderPks.add(gamePk));
                setBoard(current => current.flatMap(item => {
                  if (!obsoletePks.has(Number(item?.game?.gamePk))) return [item];
                  if (!analysisHasCalculatedDirections(item.customData)) return [];
                  return [{
                    ...item,
                    readerPayloadHash: null,
                    latestMarketCoverage: null,
                    latestReaderSource: null,
                    pendingReaderAnalysis: false,
                    preservedCurrentReaderGame: false,
                    readerWaitingHandled: false,
                    status: 'done',
                    statusLabel: '場次已開始、延期或取消｜保留賽前分析｜停止記錄新下注',
                    error: '',
                  }];
                }));
                applicableRows = applicableRows.filter(row => !obsoletePks.has(Number(row?.task?.game?.gamePk)));
              }
              if (!officialGames.length) {
                clearCompletedJobAfterReceipt();
                setBoard(current => finalizeReaderBoardAtStart(current, Date.now(), { noPrestartGames: true }));
                setProgress({ active: false, done: 0, running: 0, total: Number(result.total) || rows.length, label: '背景結果已停止｜場次已開始、延期或取消' });
                return { ...result, discarded: true, results: [] };
              }
              if (!applicableRows.length) {
                clearCompletedJobAfterReceipt();
                setProgress({ active: false, done: 0, running: 0, total: Number(result.total) || rows.length, label: '背景結果已停止｜該批場次已開始、延期或取消' });
                return { ...result, discarded: true, results: [] };
              }
              const credit = await requestJSONWithTransientRetry('/api/credit-lines', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() },
                body: JSON.stringify({ league, date: targetDate, schedule: officialGames }),
              }, 60000, { delaysMs: ANALYSIS_TRANSIENT_RETRY_DELAYS_MS });
              if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) {
                return { detached: true, total: 0, completed: 0, results: [] };
              }
              if (credit?.code === 'NO_PRESTART_GAMES') {
                clearCompletedJobAfterReceipt();
                const taskPks = new Set(applicableRows
                  .map(row => Number(row?.task?.game?.gamePk))
                  .filter(Number.isFinite));
                setBoard(current => current.flatMap(item => {
                  if (!taskPks.has(Number(item?.game?.gamePk))) return [item];
                  if (!analysisHasCalculatedDirections(item?.customData)) return [];
                  return [{
                    ...item,
                    readerPayloadHash: null,
                    latestMarketCoverage: null,
                    latestReaderSource: null,
                    pendingReaderAnalysis: false,
                    preservedCurrentReaderGame: false,
                    readerWaitingHandled: false,
                    status: 'done',
                    statusLabel: '場次已開始、延期或取消｜保留賽前分析｜停止記錄新下注',
                    error: '',
                  }];
                }));
                return { ...result, discarded: true, results: [] };
              }
              if (credit?.blocked === true || credit?.readerFresh !== true || !credit?.payloadHash) {
                setNotice('伺服器分析已完成；正在等待 Reader 驗證同一份盤口後載入。');
                await new Promise(resolve => window.setTimeout(resolve, readerWaitDelayMs));
                readerWaitDelayMs = Math.min(30000, readerWaitDelayMs * 2);
                continue;
              }
              if (credit?.readerStatus) commitReaderStatus({
                ...credit.readerStatus,
                boardDate: credit.boardDate,
                payloadHash: credit.payloadHash,
                rawBoardHash: credit.rawBoardHash,
                observedAt: credit.observedAt,
                receivedAt: credit.receivedAt,
                pageActivityAt: credit.pageActivityAt,
              });
              const currentOpenByPk = new Map((credit.games || []).map(row => [Number(row.gamePk), row]));
              const currentReaderByPk = new Map([
                ...(credit.unopenedGames || []).map(row => [Number(row.gamePk), row]),
                ...currentOpenByPk,
              ]);
              applicableRows = applicableRows.flatMap(row => {
                if (!row?.task?.readerPayloadHash) return [row];
                const gamePk = Number(row?.task?.game?.gamePk);
                const liveGame = currentOpenByPk.get(gamePk);
                const taskEvidenceHash = readerGameEvidenceHash(row.task);
                const liveEvidenceHash = readerGameEvidenceHash(liveGame);
                if (!liveGame || !taskEvidenceHash || taskEvidenceHash !== liveEvidenceHash) {
                  if (Number.isFinite(gamePk)) discardedReaderPks.add(gamePk);
                  return [];
                }
                return [{
                  ...row,
                  task: {
                    ...row.task,
                    actualMarkets: liveGame.markets || row.task.actualMarkets || [],
                    actualSource: liveGame.source || row.task.actualSource || null,
                    marketCoverage: liveGame.marketCoverage || row.task.marketCoverage || null,
                    readerProvenance: liveGame.readerProvenance || row.task.readerProvenance || null,
                    readerPayloadHash: credit.payloadHash,
                  },
                }];
              });
              if (discardedReaderPks.size) {
                const completedDisplayRows = rows.filter(row => (
                  discardedReaderPks.has(Number(row?.task?.game?.gamePk))
                  && row?.ok === true
                  && row?.payload?.analysis
                ));
                setBoard(current => {
                  let next = current.map(item => {
                    const gamePk = Number(item?.game?.gamePk);
                    if (!discardedReaderPks.has(gamePk) || obsoletePks.has(gamePk)) return item;
                    const liveGame = currentReaderByPk.get(gamePk) || null;
                    const liveOpen = Boolean(liveGame?.markets?.length);
                    const preserve = analysisHasCalculatedDirections(item?.customData);
                    return {
                      ...item,
                      readerPayloadHash: null,
                      latestMarketCoverage: liveGame?.marketCoverage || null,
                      latestReaderSource: liveGame?.source || null,
                      pendingReaderAnalysis: preserve && liveOpen,
                      preservedCurrentReaderGame: preserve && !liveOpen,
                      readerWaitingHandled: !liveOpen,
                      status: preserve ? 'done' : liveOpen ? 'queued' : 'unopened',
                      statusLabel: liveOpen
                        ? preserve
                          ? 'Reader盤口已更新｜保留上一版分析｜等待重新計算'
                          : 'Reader盤口已更新｜等待重新計算'
                        : preserve
                          ? 'Reader目前尚未完整開盤｜保留上一版分析'
                          : 'Reader目前尚未完整開盤｜持續自動監看',
                      analysisFailure: null,
                      error: '',
                    };
                  });
                  for (const row of completedDisplayRows) {
                    const gamePk = Number(row?.task?.game?.gamePk);
                    const liveGame = currentReaderByPk.get(gamePk) || null;
                    const previousIndex = next.findIndex(item => Number(item?.game?.gamePk) === gamePk);
                    const previous = previousIndex >= 0 ? next[previousIndex] : null;
                    const preserved = preserveCompletedReaderResult(
                      previous,
                      row,
                      liveGame,
                      compactAnalysisData(row.payload),
                    );
                    if (!preserved) continue;
                    if (previousIndex >= 0) next[previousIndex] = preserved;
                    else next.push(preserved);
                  }
                  return next.sort((left, right) => (
                    Date.parse(left?.game?.gameDate || '') - Date.parse(right?.game?.gameDate || '')
                  ));
                });
              }
              if (!applicableRows.length) {
                clearCompletedJobAfterReceipt();
                setProgress({ active: false, done: 0, running: 0, total: Number(result.total) || rows.length, label: '舊盤分析已逐場丟棄｜Reader已有新盤' });
                return {
                  ...result,
                  discarded: true,
                  results: rows.map(row => discardedReaderPks.has(Number(row?.task?.game?.gamePk))
                    ? { ...row, ok: false, discarded: true, code: 'STALE_READER_RESULT', error: 'Reader已有新盤' }
                    : row),
                };
              }
            }
            // Legacy/quota-reduced reconnect handles can omit prepared task
            // metadata. Only a task just re-attested against the live Reader
            // may fill a missing revision; never replace an explicit newer one.
            const reattestedTasks = new Map(applicableRows
              .filter(row => row?.task?.readerPayloadHash)
              .map(row => [Number(row.task.game.gamePk), row.task]));
            const rebound = boardRef.current.map(item => {
              const task = reattestedTasks.get(Number(item?.game?.gamePk));
              if (!task || item.pendingReaderEvidenceHash
                || !['queued', 'running'].includes(item.status)
                || !sameAnalysisGame(item.game, task.game)) return item;
              return { ...item, pendingReaderEvidenceHash: readerGameEvidenceHash(task) || null };
            });
            boardRef.current = rebound;
            setBoard(rebound);
            const rejectedRows = [];
            applicableRows.forEach(row => {
              const committed = row?.ok ? commitAnalysisPayload(row.task, row.payload) : commitAnalysisFailure(row?.task, row);
              if (!committed) rejectedRows.push(row);
            });
            if (rejectedRows.length) {
              // A server success is not a loaded client result. Keep its
              // recovery handle/receipt until the exact result is accepted.
              const ownedRejectedPks = rejectedRows.filter(row => {
                const item = boardRef.current.find(item => Number(item?.game?.gamePk) === Number(row?.task?.game?.gamePk));
                return !item?.pendingReaderEvidenceHash
                  || item.pendingReaderEvidenceHash === readerGameEvidenceHash(row?.task);
              }).map(row => row?.task?.game?.gamePk);
              if (ownedRejectedPks.length) releaseTerminalBackgroundCards(ownedRejectedPks, 'failed');
              setProgress(value => ({ ...value, active: false, running: 0,
                label: '分析結果尚未載入｜原始結果已保留，可重新複核' }));
              throw Object.assign(new Error('伺服器分析結果與目前場次或盤口版本不符，尚未載入；原始結果已保留，請重新複核此場。'), { backgroundCommitRejected: true });
            }
            clearCompletedJobAfterReceipt();
            const total = Number(result.total) || rows.length;
            const succeeded = applicableRows.filter(row => row?.ok).length;
            const blocked = applicableRows.filter(row => analysisFailureState(row).blocked).length;
            setProgress({
              active: false,
              done: succeeded,
              running: 0,
              total,
              label: blocked ? `伺服器背景分析結束｜${blocked}場資料不足` : '伺服器背景分析完成',
            });
            const applicableByPk = new Map(applicableRows.map(row => [Number(row?.task?.game?.gamePk), row]));
            return {
              ...result,
              recoveryPersisted: completedRecovery.stored,
              results: rows.map(row => {
                const gamePk = Number(row?.task?.game?.gamePk);
                if (discardedReaderPks.has(gamePk)) {
                  return { ...row, ok: false, discarded: true, code: 'STALE_READER_RESULT', error: 'Reader已有新盤' };
                }
                return applicableByPk.get(gamePk) || row;
              }),
            };
          }
          if (['failed', 'cancelled'].includes(String(state.status || '').toLowerCase())) {
            clearBackgroundJob(league, targetDate, runId);
            releaseTerminalBackgroundCards(gamePks, state.status);
            const failure = new Error('伺服器背景分析未完成，請按更新後重試');
            failure.backgroundFatal = true;
            throw failure;
          }
          if (completedReceipt) throw new Error('伺服器尚未回覆這份已完成結果');
          if (state.progress && state.progress.revision > lastProgressRevision) {
            const partial = applyAnalysisJobProgress(state.progress, boardRef.current,
              { league, date: targetDate, gamePks }, compactAnalysisData);
            if (partial.board.some(item => !analysisItemMatchesScope(item, { league, date: targetDate }))) throw new Error('進度賽事識別不符');
            boardRef.current = partial.board;
            setBoard(partial.board);
            allLeagueBoardsRef.current.set(`${league}:${targetDate}`, partial.board);
            setProgress({ active: true, done: partial.settled, running: partial.running, total: partial.total,
              label: `分析進度：成功 ${partial.completed} 場${partial.failed ? `｜失敗或資料不足 ${partial.failed} 場` : ''}｜處理中 ${partial.running} 場｜排隊 ${partial.queued} 場` });
            lastProgressRevision = state.progress.revision;
            lastReaderCheck = 0;
          } else if (lastProgressRevision < 0) {
            setProgress(value => ({ ...value, active: true, running: 0, label: '伺服器背景分析中｜等待逐場進度' }));
          }
          // Recheck finished games while the remaining games are still running.
          // Retry even without a new progress revision (Reader may recover).
          if (Date.now() - lastReaderCheck >= 10000
            && boardRef.current.some(item => item.status === 'done' && item.customData?.analysis)) {
            lastReaderCheck = Date.now();
            const next = await verifyCompletedBoard(boardRef.current, league, targetDate, generation);
            if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return { detached: true };
            boardRef.current = next;
            setBoard(next);
            allLeagueBoardsRef.current.set(`${league}:${targetDate}`, next);
          }
        } catch (cause) {
          if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) {
            return { detached: true, total: 0, completed: 0, results: [] };
          }
          if (cause?.backgroundCommitRejected) throw cause;
          if (completedReceipt && !cause?.backgroundFatal && ![401, 403, 404].includes(Number(cause?.status))) {
            // A finished job cannot make progress by retrying forever. Keep its
            // receipt intact for a later explicit retry and release the controls.
            throw new Error(`先前結果暫時無法載入，已保留紀錄。可稍後再按「載入先前分析」，或直接手動分析。${cause?.message || ''}`);
          }
          if (cause?.backgroundFatal || [401, 403, 404].includes(Number(cause?.status))) {
            completedRecoveryFailuresRef.current.add(`${league}|||${targetDate}|||${runId}`);
            markBackgroundResultUnavailable(league, targetDate, runId);
            if (completedReceipt) {
              clearCompletedAnalysisReceipt(league, targetDate, runId);
            }
            clearBackgroundJob(league, targetDate, runId);
            releaseTerminalBackgroundCards(gamePks, cause?.backgroundFatal ? 'failed' : 'unavailable');
            if (generation === analysisGenerationRef.current && currentDateRef.current === targetDate) {
              setProgress(value => ({ ...value, active: false, running: 0, label: '伺服器背景分析已停止' }));
            }
            throw cause;
          }
          if (generation === analysisGenerationRef.current && currentDateRef.current === targetDate) {
            setNotice('伺服器仍在背景分析；目前網路暫時無法取得進度，回到App後會自動再接續。');
          }
        }
        await new Promise(resolve => window.setTimeout(resolve, 2500));
      }
      return { detached: true, total: 0, completed: 0, results: [] };
    })().finally(() => backgroundJobPollsRef.current.delete(pollKey));
    backgroundJobPollsRef.current.set(pollKey, poll);
    return poll;
  }

  async function runDurableAnalysisTasks(tasks, generation, targetDate, {
    progressLabel = '分析今日全部盤口',
    noticeLabel = '',
  } = {}) {
    if (!Array.isArray(tasks) || !tasks.length) return { ok: true, total: 0, completed: 0, results: [] };
    setProgress({ active: true, done: 0, running: 0, total: tasks.length, label: progressLabel });
    const job = await startBackgroundAnalysisJob({
      league,
      date: targetDate,
      tasks: tasks.map(task => ({ ...task, requestId: uid(), generation: undefined })),
    });
    const reconnectSaved = saveBackgroundJob({
      runId: job.runId,
      league,
      date: targetDate,
      total: tasks.length,
      gamePks: tasks.map(task => Number(task?.game?.gamePk)).filter(Number.isFinite),
      preparedBoard: tasks.map(task => ({
        game: task.game, mode: 'actual', readerPayloadHash: null,
        pendingReaderEvidenceHash: readerGameEvidenceHash(task) || null,
        customMarkets: [], status: 'queued',
        statusLabel: '等待伺服器背景分析', error: '',
      })),
      startedAt: new Date().toISOString(),
    });
    setNotice(reconnectSaved
      ? `${noticeLabel || `已交給伺服器背景分析 ${tasks.length} 場`}；現在可以離開App或鎖定手機。`
      : `${noticeLabel || `伺服器已開始分析 ${tasks.length} 場`}；此裝置無法保存工作編號，完成前請保持App開啟。`);
    return pollBackgroundJob(
      job.runId,
      generation,
      targetDate,
      tasks.map(task => Number(task?.game?.gamePk)).filter(Number.isFinite),
    );
  }

  async function analyzeBoardItem(task, index, total, retry = false, trackProgress = true) {
    if (task.generation !== analysisGenerationRef.current) return false;
    const game = task.game;
    const actualMarkets = task.actualMarkets || [];
    if (trackProgress) setProgress(value => ({ ...value, running: (Number(value.running) || 0) + 1 }));
    updateBoard(game.gamePk, item => ({
      ...item,
      status: 'running',
      statusLabel: item.customData
        ? '後台更新中｜保留目前分數'
        : retry ? '重新建立驗證用比分分布中…' : '建立驗證用比分分布中…',
    }));
    try {
      const requestId = uid();
      const baseData = await requestAnalysisWithResume({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId },
        body: JSON.stringify({
          league,
          game,
          markets: actualMarkets,
          readerProvenance: task.readerProvenance || null,
          verificationMarkets: task.verificationMarkets || [],
          referenceEvidence: task.referenceEvidence || null,
          settings: { ...settings, rebateRate: 0.015, candidateThreshold: 7.2, strongestThreshold: 8.5, expertMode: 'off' },
        }),
      });
      if (task.generation !== analysisGenerationRef.current) return false;
      return commitAnalysisPayload(task, baseData);
    } catch (cause) {
      if (task.generation !== analysisGenerationRef.current) return false;
      const failure = analysisFailureState(cause);
      task.retryable = !failure.permanent;
      commitAnalysisFailure(task, cause);
      return false;
    } finally {
      if (trackProgress && task.generation === analysisGenerationRef.current) {
        setProgress(value => ({
          ...value,
          done: Math.min(total, Number(value.done || 0) + 1),
          running: Math.max(0, Number(value.running || 0) - 1),
        }));
      }
    }
  }

  async function prepareAllLeagueBatch(targetLeague, targetDate, onWaiting, selectedGamePk = null, preview = false) {
    const config = leagueConfig(targetLeague);
    if (config.capabilities.analysis !== true || config.capabilities.reader !== true) {
      throw new Error(`${config.label}尚未啟用分析`);
    }
    const { games, credit, emptyReason } = await prepareLeagueReaderPreflight({
      loadSchedule: async () => {
        const official = await fetchScheduleForLeague(targetLeague, targetDate);
        if (selectedGamePk == null) return official;
        const selected = official.filter(game => Number(game.gamePk) === Number(selectedGamePk));
        if (!selected.length) throw new Error('選中的比賽已開賽、取消或不屬於目前日期；未啟動其他場次分析。');
        return selected;
      },
      loadCredit: schedule => {
        const creditRequestId = uid();
        return requestJSONWithTransientRetry('/api/credit-lines', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Idempotency-Key': creditRequestId },
          body: JSON.stringify({ league: targetLeague, date: targetDate, schedule }),
        }, 60000);
      },
      onWaiting,
      ...(preview ? { delaysMs: [] } : {}),
    });
    if (credit && (credit.league !== targetLeague || (credit.boardDate && credit.boardDate !== targetDate)))
      throw Error('Reader 回傳聯盟或盤日不符');
    if (preview) { setClockNow(Date.now()); return {games, credit}; }
    if (emptyReason === 'no_games') {
      return { league: targetLeague, date: targetDate, tasks: [], preparedBoard: [], emptyReason: 'no_games' };
    }
    const readerReady = credit?.provider === 'TAI888_READER_AUTO'
      && credit?.readerFresh === true
      && credit?.blocked !== true;
    const references = await fetchReferenceLines(games, targetDate, credit.games || []);
    const referenceByPk = referenceGameMap(references);
    const openByPk = new Map((readerReady ? credit.games || [] : [])
      .map(row => [Number(row.gamePk), row]));
    const unopenedByPk = new Map((readerReady ? credit.unopenedGames || [] : [])
      .map(row => [Number(row.gamePk), row]));
    const readerByPk = new Map([...unopenedByPk, ...openByPk]);
    const cachedByPk = new Map(loadAnalysisBoardCache(targetLeague, targetDate)
      .map(item => [Number(item?.game?.gamePk), item]));
    const preparedBoard = games.map(game => {
      const readerGame = readerByPk.get(Number(game.gamePk));
      const hasOpenMarkets = Boolean(readerGame?.markets?.length);
      const hasPrevious = Boolean(cachedByPk.get(Number(game.gamePk))?.customData?.analysis);
      const unavailableReason = readerGame?.unavailableReason === 'reader-identity-unresolved'
        ? 'Reader場次待核對'
        : readerGame?.unavailableReason === 'not-rendered-by-reader'
        ? 'Reader目前未呈現盤口'
        : 'Tai888目前尚未開盤';
      return {
        game,
        mode: 'actual',
        actualSource: readerGame?.source || null,
        marketCoverage: readerGame?.marketCoverage || null,
        readerProvenance: readerGame?.readerProvenance || null,
        readerPayloadHash: null,
        pendingReaderEvidenceHash: hasOpenMarkets ? readerGameEvidenceHash(readerGame) || null : null,
        customMarkets: [],
        verificationMarkets: referenceByPk.get(Number(game.gamePk))?.markets || [],
        referenceEvidence: referenceByPk.get(Number(game.gamePk))?.referenceEvidence || null,
        status: hasOpenMarkets ? 'queued' : hasPrevious ? 'done' : 'unopened',
        statusLabel: hasOpenMarkets
          ? hasPrevious ? '四聯盟背景更新中｜保留目前分數' : '等待四聯盟背景分析'
          : hasPrevious ? `${unavailableReason}｜保留上一版分析` : `${unavailableReason}｜持續自動監看`,
        error: '',
      };
    });
    const tasks = games.flatMap(game => {
      const readerGame = openByPk.get(Number(game.gamePk));
      if (!readerGame?.markets?.length) return [];
      return [{
        game,
        actualMarkets: readerGame.markets,
        actualSource: readerGame.source,
        marketCoverage: readerGame.marketCoverage,
        readerProvenance: readerGame.readerProvenance,
        readerPayloadHash: credit.payloadHash,
        verificationMarkets: referenceByPk.get(Number(game.gamePk))?.markets || [],
        referenceEvidence: referenceByPk.get(Number(game.gamePk))?.referenceEvidence || null,
      }];
    });
    return {
      league: targetLeague,
      date: targetDate,
      tasks,
      preparedBoard,
      emptyReason: tasks.length ? null : 'no_open_markets',
    };
  }

  async function prepareNbaBatch(targetDate) {
    const board = await loadNbaUpcomingBoard({
      selectedDate: targetDate, manual: nbaExplicitDateRef.current,
      loadReader: () => requestJSON('/api/nba/reader', {}, 20000),
      loadBoard: value => requestJSON(`/api/nba/analysis-board?date=${encodeURIComponent(value)}`, {}, 60000),
    });
    if (board.readOnly === true || board.scheduleStatus === 'unavailable') {
      throw Object.assign(new Error('NBA 賽程來源暫時無法核對，已保存分析可查看。'), { code: 'NBA_SCHEDULE_UNAVAILABLE' });
    }
    setNbaDate(board.date);
    setNbaPreparedScope({ date: board.date });
    return { league: 'NBA', date: board.date, tasks: board.tasks, emptyReason: board.emptyReason, readerStatus: board.readerStatus, preparedBoard: [] };
  }

  async function prepareNhlBatch(targetDate) {
    const board = await requestJSON(`/api/nhl/analysis-board?date=${encodeURIComponent(targetDate)}&upcoming=1`, {}, 30000);
    if (board.league !== 'NHL' || !/^\d{4}-\d{2}-\d{2}$/.test(board.date) || !Array.isArray(board.tasks)) throw new Error('NHL 賽程身分或日期無效');
    return { league: 'NHL', date: board.date, tasks: board.tasks, emptyReason: board.emptyReason, preparedBoard: [] };
  }

  async function prepareSoccerBatch(id, selectedDate) {
    const batch = await requestJSON(`/api/soccer/analysis-tasks?${new URLSearchParams({ league: id, date: selectedDate, upcoming: '1' })}`, {}, 60000);
    if (batch.league !== id || !/^\d{4}-\d{2}-\d{2}$/.test(batch.date) || !Array.isArray(batch.tasks)) throw new Error('足球聯盟或盤日身分無效');
    return { league: id, date: batch.date, tasks: batch.tasks, emptyReason: batch.emptyReason, preparedBoard: [] };
  }

  async function oneClickAnalyzeAll(requestedDate = null) {
    if (readerPollBusyRef.current) {
      setNotice('Reader 正在自動複核最新盤口；複核完成後請再按一次「一鍵分析全部聯盟」。');
      return false;
    }
    if ([...independentRunsRef.current.values()].some(run => ['preparing', 'running'].includes(run.status))
      || allLeagueBusyRef.current || operationBusyRef.current || allLeagueRunning || nbaRunning || soccerRunning) {
      setNotice('目前已有分析工作進行中；完成後即可重新分析全部聯盟。');
      return false;
    }
    const targetDate = typeof requestedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : leagueDatesRef.current.MLB || date;
    const previousRun = loadAllLeagueAnalysisRun(targetDate) || allLeagueRun;
    if (previousRun?.runId) clearAllLeagueBackgroundJobs(previousRun);
    analysisGenerationRef.current += 1;
    restoredBoardNeedsValidationRef.current = false;
    allLeagueBusyRef.current = true;
    markAppOperationBusy(true);
    setAllLeaguePreparing(true);
    setError('');
    setNotice('正在準備七個聯盟的賽程與盤口。');
    let run = createAllLeagueAnalysisRun(targetDate, Date.now(), ANALYSIS_LEAGUE_IDS);
    for (const id of ANALYSIS_LEAGUE_IDS) {
      run = updateAllLeagueAnalysisLeague(run, id, {
        status: 'preparing',
        boardDate: id === 'NBA' ? nbaDate : ['MLB', 'NHL', 'EPL', 'UCL'].includes(id) ? targetDate : (leagueDatesRef.current[id] || date),
        message: id === 'NHL' ? '預查 NHL 官方賽前場次' : '並行預查官方賽程與Reader盤口',
      });
    }
    publishAllLeagueRun(run);
    const batches = [];
    try {
      const prepared = await Promise.all(ANALYSIS_LEAGUE_IDS.map(async id => {
        const selectedDate = id === 'NBA' ? nbaDate : ['MLB', 'NHL', 'EPL', 'UCL'].includes(id) ? targetDate : (leagueDatesRef.current[id] || date);
        let batchDate = selectedDate;
        try {
          batchDate = LEAGUE_IDS.includes(id) ? await allLeagueTargetDate(id, selectedDate) : selectedDate;
          clearBackgroundJob(id, batchDate);
          leagueDatesRef.current[id] = batchDate;
          manualAnalysisScopesRef.current.add(`${id}:${batchDate}`);
          const batch = id === 'NBA' ? await prepareNbaBatch(batchDate)
            : id === 'NHL' ? await prepareNhlBatch(batchDate)
              : isSoccerAnalysisLeague(id) ? await prepareSoccerBatch(id, batchDate) : await prepareAllLeagueBatch(id, batchDate, waiting => {
            run = updateAllLeagueAnalysisLeague(run, id, {
              status: 'preparing', boardDate: batchDate,
              message: `等待Reader同步，第${waiting.attempt}次重查（${waiting.delayMs / 1000}秒後）：${waiting.message}`,
            });
            publishAllLeagueRun(run);
          });
          if (!LEAGUE_IDS.includes(id)) {
            batchDate = batch.date;
            leagueDatesRef.current[id] = batchDate;
            manualAnalysisScopesRef.current.add(`${id}:${batchDate}`);
          }
          run = updateAllLeagueAnalysisLeague(run, id, {
            ...allLeagueStateForDisplay({ status: batch.emptyReason || 'queued', readerStatus: batch.readerStatus }),
            boardDate: batchDate,
            total: batch.tasks.length,
            completed: 0,
            blocked: 0,
            failed: 0,
            message: allLeagueStateForDisplay({ status: batch.emptyReason, readerStatus: batch.readerStatus }).status === 'waiting_reader'
              ? (batch.readerStatus === 'stale' ? 'Reader盤口已過期，等待重新同步' : '尚未收到此盤日的Reader盤口，等待同步')
              : batch.emptyReason === 'no_games' ? '今日沒有賽前場次'
              : batch.emptyReason === 'no_open_markets' ? 'Reader持續等待開盤'
                : `已排入 ${batch.tasks.length} 場`,
          });
          publishAllLeagueRun(run);
          return { id, batchDate, batch };
        } catch (cause) {
          run = updateAllLeagueAnalysisLeague(run, id, {
            ...allLeaguePreflightFailureState(cause),
            boardDate: batchDate,
          });
          publishAllLeagueRun(run);
          return { id, batchDate, cause };
        }
      }));
      for (const result of prepared) {
        if (result.batch) batches.push(result.batch);
      }
      if (!batches.length) {
        run = { ...run, state: 'completed', completedAt: new Date().toISOString() };
        publishAllLeagueRun(run);
        setError('全部聯盟的賽程或Reader預查都失敗；可切到個別聯盟重新執行。');
        return false;
      }
      if (!batches.some(batch => batch.tasks.length)) {
        run = { ...run, state: 'completed', completedAt: new Date().toISOString() };
        publishAllLeagueRun(run);
        setNotice('全部聯盟預查已結束，目前沒有可送出的分析場次；各聯盟原因見下方。');
        return false;
      }
      const job = await startBackgroundAnalysisJob({
        mode: 'all-leagues',
        date: targetDate,
        requestedLeagues: ANALYSIS_LEAGUE_IDS,
        batches: batches.map(batch => ({
          league: batch.league,
          date: batch.date,
          emptyReason: batch.emptyReason,
          tasks: batch.tasks,
        })),
      });
      run = {
        ...run,
        runId: job.runId,
        state: 'running',
      };
      submittedAllLeagueRunRef.current = job.runId;
      let reconnectSaved = true;
      for (const batch of batches) {
        if (batch.tasks.length) {
          run = updateAllLeagueAnalysisLeague(run, batch.league, {
            status: 'queued', message: `已排入 ${batch.tasks.length} 場｜等待伺服器開始此聯盟`,
          });
        }
        if (!LEAGUE_IDS.includes(batch.league)) continue;
        reconnectSaved = saveBackgroundJob({
          runId: job.runId,
          batchMode: 'all-leagues',
          league: batch.league,
          date: batch.date,
          total: batch.tasks.length,
          gamePks: batch.tasks.map(task => Number(task?.game?.gamePk)).filter(Number.isFinite),
          preparedBoard: batch.preparedBoard,
          startedAt: run.startedAt,
        }) && reconnectSaved;
      }
      publishAllLeagueRun(run);
      const visibleBatch = batches.find(batch => batch.league === currentLeagueRef.current
        && batch.date === currentDateRef.current && batch.tasks.length);
      if (visibleBatch) requestedRecoveryScopeRef.current = `${visibleBatch.league}:${visibleBatch.date}`;
      setBackgroundJobRevision(value => value + 1);
      const failedPreparations = ANALYSIS_LEAGUE_IDS.filter(id => run.leagues?.[id]?.status === 'failed').length;
      setNotice(reconnectSaved
        ? `全部聯盟背景分析已開始${failedPreparations ? `；${failedPreparations}個聯盟預查失敗，可稍後單獨重試` : ''}。現在可以自由切換聯盟或離開App。`
        : '全部聯盟背景分析已開始，但此裝置無法保存工作編號；完成前請保持 App 開啟。');
      return true;
    } catch (cause) {
      for (const id of ANALYSIS_LEAGUE_IDS) {
        if (['preparing', 'queued', 'running'].includes(run.leagues?.[id]?.status)) {
          run = updateAllLeagueAnalysisLeague(run, id, { status: 'failed', message: String(cause?.message || cause) });
        }
      }
      run = { ...run, state: 'completed', completedAt: new Date().toISOString() };
      publishAllLeagueRun(run);
      setError(`全部聯盟背景工作未能送出：${String(cause?.message || cause)}；可切到個別聯盟重新執行。`);
      return false;
    } finally {
      allLeagueBusyRef.current = false;
      markAppOperationBusy(false);
      setAllLeaguePreparing(false);
    }
  }

  useEffect(() => {
    if (!storageReady || !date || readerPolling || busy || allLeaguePreparing || allLeagueRunning || nbaRunning) return;
    if (readerPollBusyRef.current || operationBusyRef.current || allLeagueBusyRef.current) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('analyzeAll') !== '1') return;
    const requestedDate = url.searchParams.get('date');
    url.searchParams.delete('analyzeAll');
    window.history.replaceState(null, '', url);
    const saved = loadAllLeagueAnalysisRun(validSoccerDate(requestedDate) ? requestedDate : date);
    if (saved?.runId && ['preparing', 'running'].includes(saved.state)) {
      publishAllLeagueRun(saved);
      setNotice('已接回目前的全部聯盟背景工作。');
      return;
    }
    void openBoards.run(ANALYSIS_LEAGUE_IDS);
  }, [storageReady, date, readerPolling, busy, allLeaguePreparing, allLeagueRunning, nbaRunning]);

  function recheckReaderItem(item) {
    const gamePk = Number(item?.game?.gamePk);
    if (!Number.isSafeInteger(gamePk) || gamePk <= 0) {
      setError('此場缺少有效賽事識別；未啟動任何場次分析。');
      return;
    }
    if (item.scopeDate) return openBoards.run([league], {league,date:item.scopeDate,gamePk});
    return oneClickAnalyze('', gamePk);
  }

  // Preparation belongs to a league/date, never to the currently visible tab.
  async function startIndependentAnalysis(selectedGamePk = null) {
    const targetLeague = league;
    const targetDate = date;
    const scope = `${targetLeague}:${targetDate}`;
    const existing = independentRunsRef.current.get(scope);
    if (existing && ['preparing', 'running'].includes(existing.status)) {
      if (existing.status === 'running') {
        requestedRecoveryScopeRef.current = scope;
        setBackgroundJobRevision(value => value + 1);
      }
      return false;
    }
    if (!analysisEnabled || allLeagueBusyRef.current) return false;
    if (allLeagueRunning) {
      const batch = allLeagueRunRef.current;
      if (!baseballScopeReadyForIndependentRun(batch, targetLeague, targetDate)) return false;
      const pending = loadBackgroundJob(targetLeague, targetDate, boardRef.current);
      if (batch.leagues[targetLeague].resultSuperseded && pending?.runId && pending.runId !== batch.runId && !pending.completedReceipt) {
        requestedRecoveryScopeRef.current = scope;
        setBackgroundJobRevision(value => value + 1);
        return false;
      }
      publishAllLeagueRun(updateAllLeagueAnalysisLeague(batch, targetLeague, { resultSuperseded: true }));
    }
    const run = { status: 'preparing', message: '準備資料中', startedAt: new Date().toISOString() };
    independentRunsRef.current.set(scope, run);
    const visible = () => currentLeagueRef.current === targetLeague && currentDateRef.current === targetDate;
    const publish = () => setIndependentRunRevision(value => value + 1);
    // Invalidate old screen work, but not another league's independent preparation.
    analysisGenerationRef.current += 1;
    manualAnalysisScopesRef.current.add(scope);
    restoredBoardNeedsValidationRef.current = false;
    operationBusyRef.current = true;
    markAppOperationBusy(true);
    setBusy(true);
    setError('');
    setProgress({ active: true, done: 0, running: 1, total: 1, label: '準備資料中｜可切換聯盟' });
    publish();
    try {
      const batch = await prepareAllLeagueBatch(targetLeague, targetDate, waiting => {
        run.message = waiting.message || '等待Reader盤口';
        publish();
      }, selectedGamePk);
      const previous = allLeagueBoardsRef.current.get(scope) || loadAnalysisBoardCache(targetLeague, targetDate);
      batch.preparedBoard = batch.preparedBoard.map(item => ({ ...item,
        statusLabel: item.statusLabel.replaceAll('四聯盟', '伺服器'),
      }));
      const selectedPks = new Set(batch.tasks.map(task => Number(task.game.gamePk)));
      const prepared = mergePreparedLeagueBoard(previous, batch.preparedBoard, { replacePendingRevision: true }).map(item => selectedPks.has(Number(item.game.gamePk))
        ? { ...item, readerPayloadHash: null, pendingReaderAnalysis: true, status: 'queued', statusLabel: '等待伺服器背景分析｜保留目前分數' }
        : item);
      allLeagueBoardsRef.current.set(scope, prepared);
      if (visible()) {
        boardRef.current = prepared;
        setBoard(prepared);
        setSchedule(prepared.map(item => item.game));
      }
      if (!batch.tasks.length) {
        run.status = 'completed';
        run.message = batch.emptyReason === 'no_games' ? '目前沒有可分析的賽前場次' : '目前沒有可分析的已開盤場次';
        if (visible()) setNotice(run.message);
        return true;
      }
      const job = await startBackgroundAnalysisJob({
        league: targetLeague, date: targetDate,
        tasks: batch.tasks.map(task => ({ ...task, requestId: uid() })),
      });
      run.runId = job.runId;
      run.status = 'running';
      run.message = '分析中';
      saveBackgroundJob({ runId: job.runId, league: targetLeague, date: targetDate,
        total: batch.tasks.length, gamePks: batch.tasks.map(task => Number(task.game.gamePk)),
        preparedBoard: prepared, startedAt: run.startedAt });
      if (visible()) {
        requestedRecoveryScopeRef.current = scope;
        setNotice(`${targetLeague} 已送出背景分析；可繼續切換其他聯盟分析。`);
        setBackgroundJobRevision(value => value + 1);
      }
      return true;
    } catch (cause) {
      run.status = 'failed';
      run.message = String(cause?.message || cause);
      if (visible()) setError(run.message);
      return false;
    } finally {
      if (visible()) {
        releaseOperation();
        setProgress(value => ({ ...value, active: false }));
      }
      publish();
    }
  }

  async function oneClickAnalyze(automaticKey = '', selectedGamePk = null) {
    if (!automaticKey) return startIndependentAnalysis(selectedGamePk);
    if (allLeagueRunning) {
      setNotice('四聯盟背景分析正在進行；完成後即可重新分析目前聯盟。');
      return false;
    }
    if (readerPollBusyRef.current) {
      const queued = { league, date, gamePk: selectedGamePk };
      queuedAnalysisRef.current = queued;
      setQueuedAnalysis(queued);
      setError('');
      setNotice(`Reader 正在複核最新盤口；已排隊，複核完成後會自動開始 ${activeLeague.id} 分析。`);
      return true;
    }
    const savedBatchJob = loadBackgroundJob(league, date, boardRef.current);
    if (savedBatchJob?.runId && savedBatchJob?.batchMode === 'all-leagues' && allLeagueRunning) {
      setBackgroundJobRevision(value => value + 1);
      setNotice('這個聯盟已包含在四聯盟背景分析中；畫面會自動接續目前工作。');
      return false;
    }
    if (!analysisEnabled) {
      setError(`${activeLeague.label}尚未完成正式賽程與Reader驗證，目前不能分析。`);
      return false;
    }
    if (!acquireOperation()) return false;
    queuedAnalysisRef.current = null;
    setQueuedAnalysis(null);
    manualAnalysisScopesRef.current.add(`${league}:${date}`);
    restoredBoardNeedsValidationRef.current = false;
    const requestedAutoKey = typeof automaticKey === 'string' ? automaticKey : '';
    const targetDate = date;
    const generation = analysisGenerationRef.current;
    const previousByPk = new Map(boardRef.current.map(item => [Number(item.game.gamePk), item]));
    // Rechecks also start from ranking views; keep the mounted view and its scroll anchor.
    setError(''); setNotice('');
    setBoard(current => current.map(item => (selectedGamePk == null || Number(item.game.gamePk) === Number(selectedGamePk)) && item.actualSource?.provider === 'TAI888_READER_AUTO'
      ? { ...item, readerPayloadHash: null, status: 'running', statusLabel: '後台重新驗證中｜保留目前分數｜停止下注', error: '' }
      : item));
    try {
      setProgress({ active: true, done: 0, running: 1, total: 1, label: `取得今日${activeLeague.shortLabel}賽事` });
      const officialGames = await fetchSchedule(targetDate);
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
      const games = selectedGamePk == null ? officialGames : officialGames.filter(game => Number(game.gamePk) === Number(selectedGamePk));
      if (selectedGamePk != null && !games.length) throw new Error('選中的比賽已開賽、取消或不屬於目前日期；請重新讀取賽程。未啟動其他場次分析。');
      if (!games.length) {
        creditRevisionRef.current = '';
        officialPrestartCheckedAtRef.current = Date.now();
        autoAnalyzeHashRef.current = requestedAutoKey
          || readerHashKey(targetDate, readerStatusRef.current?.payloadHash);
        setSchedule([]);
        setBoard(current => finalizeReaderBoardAtStart(current, Date.now(), { noPrestartGames: true }));
        setNotice(`這個日期目前沒有可分析的賽前${activeLeague.shortLabel}賽事；空白等待卡已移除。`);
        setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
        return true;
      }

      setProgress({ active: true, done: 0, running: 1, total: 1, label: '取得Tai888信用盤' });
      const credit = await requestJSONWithTransientRetry('/api/credit-lines', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() }, body: JSON.stringify({ league, date: targetDate, schedule: games }),
      }, 60000, { delaysMs: ANALYSIS_TRANSIENT_RETRY_DELAYS_MS });
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;

      if (credit?.readerStatus) commitReaderStatus({
        ...credit.readerStatus,
        boardDate: credit.boardDate,
        payloadHash: credit.payloadHash,
        rawBoardHash: credit.rawBoardHash,
        rawGameCount: credit.rawGameCount,
        matchedGameCount: credit.matchedGameCount,
        unopenedGameCount: credit.unopenedGameCount,
        scheduleGameCount: credit.scheduleGameCount,
        observedAt: credit.observedAt,
        receivedAt: credit.receivedAt,
        pageActivityAt: credit.pageActivityAt,
      });

      if (credit?.code === 'NO_PRESTART_GAMES') {
        if (selectedGamePk != null) throw new Error('選中的比賽目前已無可分析的賽前盤口；未啟動其他場次分析。');
        creditRevisionRef.current = '';
        officialPrestartCheckedAtRef.current = Date.now();
        autoAnalyzeHashRef.current = requestedAutoKey || readerHashKey(targetDate, credit.payloadHash);
        setSchedule([]);
        setBoard(current => finalizeReaderBoardAtStart(current, Date.now(), { noPrestartGames: true }));
        setNotice(credit.message || '目前已無尚未開賽場次；空白等待卡已移除。');
        setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
        return true;
      }
      if (credit?.blocked === true) {
        creditRevisionRef.current = '';
        officialPrestartCheckedAtRef.current = Date.now();
        autoAnalyzeHashRef.current = requestedAutoKey || readerHashKey(targetDate, credit.payloadHash);
        setBoard(current => current.map(item => selectedGamePk != null && Number(item.game.gamePk) !== Number(selectedGamePk) ? item : markReaderBoardVerificationBlocked(item)));
        setNotice(credit.message || 'Reader資料驗證未通過；已停止分析與下注。');
        setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
        return false;
      }

      setProgress({ active: true, done: 0, running: 1, total: 1, label: '取得獨立國際市場同合約參考盤' });
      const references = await fetchReferenceLines(games, targetDate, credit.games || []);
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
      const referenceByPk = referenceGameMap(references);

      const readerCreditReady = credit?.provider === 'TAI888_READER_AUTO'
        && credit?.readerFresh === true
        && credit?.blocked !== true;
      const creditByPk = new Map((readerCreditReady ? credit.games || [] : []).map(row => [Number(row.gamePk), row]));
      const unopenedByPk = new Map((readerCreditReady ? credit.unopenedGames || [] : []).map(row => [Number(row.gamePk), row]));
      const readerGameByPk = new Map([...unopenedByPk, ...creditByPk]);
      const activeItems = games.map(game => {
        const previous = previousByPk.get(Number(game.gamePk));
        const foundCredit = readerGameByPk.get(Number(game.gamePk));
        const foundReference = referenceByPk.get(Number(game.gamePk));
        const represented = Boolean(foundCredit);
        const hasOpenRows = Boolean(foundCredit?.markets?.length);
        const previousBlocked = analysisFailureState(previous?.analysisFailure || {}).blocked;
        const coverageRegression = hasOpenRows
          && readerMarketsLoseCalculatedCoverage(previous?.customData, foundCredit.markets);
        const preservePreviousReaderAnalysis = Boolean(previous)
          && analysisHasCalculatedDirections(previous?.customData)
          && (!hasOpenRows || coverageRegression);
        const resumed = hasOpenRows && !coverageRegression && previous && !previousBlocked
          && previous?.customData?.pitPersistence?.confirmed === true
          && readerPitMatchesGameRevision(previous, foundCredit?.readerProvenance?.readerGameMarketHash)
          ? advanceUnchangedReaderGame(previous, foundCredit.markets, credit.payloadHash, credit.pageActivityAt, Date.now(), {
            actualSource: foundCredit.source,
            marketCoverage: foundCredit.marketCoverage,
            readerProvenance: foundCredit.readerProvenance,
          })
          : null;
        const capturedHistoricalPit = !resumed
          && hasOpenRows
          && !coverageRegression
          && previous?.customData?.pitPersistence?.confirmed === true
          && readerPitMatchesGameRevision(previous, foundCredit?.readerProvenance?.readerGameMarketHash)
          && foundCredit?.source?.provider === 'TAI888_READER_AUTO'
          && foundCredit?.readerProvenance?.provider === 'TAI888_READER_AUTO'
          && foundCredit.readerProvenance.payloadHash === credit.payloadHash
          && foundCredit.readerProvenance.boardDate === targetDate;
        const pendingReaderAnalysis = Boolean(previous)
          && analysisHasCalculatedDirections(previous?.customData)
          && hasOpenRows
          && !coverageRegression
          && !resumed;
        const retainingPreviousRevision = preservePreviousReaderAnalysis || pendingReaderAnalysis;
        const waitingForReader = preservePreviousReaderAnalysis
          || (represented && (!hasOpenRows || coverageRegression));
        const pendingMarketNames = [...new Set((foundCredit?.markets || []).map(row => row?.market).filter(Boolean))];
        const currentMarketCoverage = foundCredit?.marketCoverage || (waitingForReader || pendingReaderAnalysis ? {
          openMarkets: pendingMarketNames.length,
          availableMarkets: pendingMarketNames,
          blockedMarkets: [],
        } : null);
        const waitingReason = foundCredit?.unavailableReason === 'reader-identity-unresolved'
          ? 'Reader場次待核對'
          : foundCredit?.unavailableReason === 'not-rendered-by-reader'
          ? 'Reader目前未呈現盤口'
          : coverageRegression ? 'Reader目前部分市場尚未開盤' : 'Tai888目前尚未開盤';
        return {
          game,
          mode: 'actual',
          actualSource: resumed?.actualSource || (capturedHistoricalPit ? foundCredit?.source : retainingPreviousRevision ? previous?.actualSource : foundCredit?.source) || previous?.actualSource || null,
          marketCoverage: retainingPreviousRevision ? previous?.marketCoverage || null : foundCredit?.marketCoverage || previous?.marketCoverage || null,
          latestMarketCoverage: waitingForReader || pendingReaderAnalysis ? currentMarketCoverage : null,
          latestReaderSource: waitingForReader || pendingReaderAnalysis ? foundCredit?.source || null : null,
          latestReaderMarkets: waitingForReader || pendingReaderAnalysis ? foundCredit?.markets || [] : null,
          readerProvenance: capturedHistoricalPit ? foundCredit.readerProvenance : retainingPreviousRevision ? previous?.readerProvenance || null : foundCredit?.readerProvenance || previous?.readerProvenance || null,
          readerPayloadHash: resumed?.readerPayloadHash || (capturedHistoricalPit ? credit.payloadHash : null),
          pendingReaderEvidenceHash: hasOpenRows && !resumed ? readerGameEvidenceHash(foundCredit) || null : null,
          customMarkets: resumed?.customMarkets || (capturedHistoricalPit ? foundCredit.markets : retainingPreviousRevision ? previous?.customMarkets || [] : represented ? foundCredit.markets || [] : previous?.customMarkets || []),
          verificationMarkets: retainingPreviousRevision ? previous?.verificationMarkets || [] : foundReference?.markets || [],
          referenceEvidence: retainingPreviousRevision ? previous?.referenceEvidence || null : foundReference?.referenceEvidence || null,
          referenceSource: retainingPreviousRevision ? previous?.referenceSource || null : foundReference?.source || previous?.referenceSource || null,
          status: resumed || capturedHistoricalPit || preservePreviousReaderAnalysis ? 'done' : represented && hasOpenRows ? 'queued' : 'unopened',
          statusLabel: represented
            ? resumed ? 'Tai888盤口未變｜接續完成'
              : capturedHistoricalPit ? '已取得目前Reader盤口｜舊分析等待複核'
              : preservePreviousReaderAnalysis ? `${waitingReason}｜保留上一版分析`
                : hasOpenRows ? previous?.customData ? '後台更新中｜保留目前分數' : '等待分析'
                  : `${waitingReason}｜持續自動監看`
            : previous?.customData ? 'Reader未呈現｜保留上一版結果' : '目前尚無可配對盤口',
          referenceData: resumed?.referenceData
            || (waitingForReader ? preservePreviousReaderAnalysis ? previous?.referenceData || null : null : previous?.referenceData || null),
          customData: resumed?.customData
            || (waitingForReader ? preservePreviousReaderAnalysis ? previous?.customData || null : null : previous?.customData || null),
          restoredFromCache: resumed ? false : previous?.restoredFromCache,
          resumedCurrentReaderGame: Boolean(resumed),
          preservedCurrentReaderGame: preservePreviousReaderAnalysis,
          pendingReaderAnalysis,
          readerWaitingHandled: waitingForReader,
          error: '',
        };
      });
      const activeGamePks = new Set(activeItems.map(item => Number(item.game.gamePk)));
      const retainedFinishedItems = [...previousByPk.values()]
        .filter(item => !activeGamePks.has(Number(item?.game?.gamePk))
          && analysisHasCalculatedDirections(item?.customData))
        .map(item => ({
          ...item,
          readerPayloadHash: null,
          latestMarketCoverage: null,
          latestReaderSource: null,
          latestReaderMarkets: null,
          pendingReaderAnalysis: false,
          preservedCurrentReaderGame: false,
          readerWaitingHandled: false,
          status: 'done',
          statusLabel: '目前已不在官方賽前清單｜保留賽前分析與排名｜停止記錄新下注',
          error: '',
        }));
      const byStartTime = (left, right) => Date.parse(left?.game?.gameDate || '') - Date.parse(right?.game?.gameDate || '');
      const items = [
        ...activeItems.sort(byStartTime),
        ...(selectedGamePk != null ? [...previousByPk.values()].filter(item => Number(item.game.gamePk) !== Number(selectedGamePk)) : retainedFinishedItems).sort(byStartTime),
      ];
      setBoard(items);

      const tasks = items.map(item => {
        if (!activeGamePks.has(Number(item.game.gamePk))) return null;
        const actual = readerGameByPk.get(Number(item.game.gamePk));
        return actual?.markets?.length && !item.resumedCurrentReaderGame && !item.preservedCurrentReaderGame ? {
          game: item.game,
          actualMarkets: actual.markets || [],
          actualSource: actual.source,
          marketCoverage: actual.marketCoverage,
          readerProvenance: actual.readerProvenance,
          readerPayloadHash: credit.payloadHash,
          unavailableReason: actual.unavailableReason || null,
          verificationMarkets: referenceByPk.get(Number(item.game.gamePk))?.markets || item.verificationMarkets || [],
          referenceEvidence: referenceByPk.get(Number(item.game.gamePk))?.referenceEvidence || null,
          generation,
        } : null;
      }).filter(Boolean);
      const coverage = readerCoverageCounts({
        rawGameCount: credit.rawGameCount,
        matchedGameCount: credit.matchedGameCount ?? tasks.length,
        unopenedGameCount: credit.unopenedGameCount,
        scheduleGameCount: credit.scheduleGameCount || games.length,
      });
      const sourceWarnings = [
        credit.error ? `Tai888信用盤：${credit.error}` : '',
        credit.blocked && credit.message ? `Tai888信用盤：${credit.message}` : '',
        references.message ? `獨立參考盤：${references.message}` : '',
        ...(references.failures || []).map(message => `獨立參考盤：${message}`),
        ...(credit.warnings || []),
      ].filter(Boolean);

      if (!tasks.length) {
        if (items.some(item => item.resumedCurrentReaderGame || item.preservedCurrentReaderGame || item.readerWaitingHandled)) {
          const completedKey = readerHashKey(targetDate, credit.payloadHash);
          const acknowledged = credit?.blocked === true
            ? false
            : await confirmLiveReaderHash(targetDate, credit.payloadHash, generation);
          if (acknowledged) {
            creditRevisionRef.current = completedKey;
            autoAnalyzeHashRef.current = completedKey;
            setAcknowledgedReaderKey(completedKey);
          }
          setNotice(`Reader讀取 ${coverage.captured}/${coverage.total} 場｜目前沒有需要重算的已開盤場次｜${coveragePendingText(coverage)}。`);
          setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
          return acknowledged;
        }
        setNotice(sourceWarnings.join('；') || credit.message || `目前 Tai888 Reader 沒有可分析的${activeLeague.shortLabel}信用盤。`);
        setProgress({ active: false, done: 0, running: 0, total: 0, label: '' });
        return false;
      }

      const backgroundResult = await runDurableAnalysisTasks(tasks, generation, targetDate, {
        progressLabel: selectedGamePk != null ? '分析選定單場比賽' : '分析本日全部盤口',
      });
      const resultRows = Array.isArray(backgroundResult?.results) ? backgroundResult.results : [];
      const outcomes = tasks.map((task, index) => Boolean(resultRows[index]?.ok));
      const blockedCount = tasks.filter((task, index) => analysisFailureState(resultRows[index]).blocked).length;
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
      const creditCount = tasks.length;
      const completedCreditCount = outcomes.filter(Boolean).length;
      const failedCreditCount = creditCount - completedCreditCount;
      const readerHashRequired = Boolean(credit?.readerFresh && creditCount > 0);
      const hashEligible = readerHashRequired && shouldAcknowledgeReaderHash({
        payloadHash: credit.payloadHash,
        expectedCount: creditCount,
        completedCount: completedCreditCount,
        failedCount: failedCreditCount,
      });
      let readerHashAcknowledged = !readerHashRequired;
      const creditRevision = readerHashKey(targetDate, credit.payloadHash);
      if (hashEligible && await confirmLiveReaderHash(targetDate, credit.payloadHash, generation)) {
        creditRevisionRef.current = creditRevision;
        const completedKey = readerHashKey(targetDate, credit.payloadHash);
        autoAnalyzeHashRef.current = completedKey;
        setAcknowledgedReaderKey(completedKey);
        if (requestedAutoKey && requestedAutoKey !== completedKey) autoAnalyzeHashRef.current = completedKey;
        readerHashAcknowledged = true;
      }
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
      const analysisSucceeded = outcomes.every(Boolean);
      const allSucceeded = analysisSucceeded && readerHashAcknowledged;
      const completedCount = outcomes.filter(Boolean).length;
      const failedCount = Math.max(0, tasks.length - completedCount - blockedCount);
      if (allSucceeded) {
        setNotice(`Reader讀取 ${coverage.captured}/${coverage.total} 場｜完成 ${tasks.length} 場驗證分析｜${coveragePendingText(coverage)}${sourceWarnings.length ? `｜提醒：${sourceWarnings.join('；')}` : ''}`);
      } else if (analysisSucceeded && !readerHashAcknowledged) {
        setNotice(`Reader讀取 ${coverage.captured}/${coverage.total} 場｜已完成 ${tasks.length} 場分析｜${coveragePendingText(coverage)}，但 Reader 在分析期間出現新盤；目前結果保留顯示。`);
        setError('Reader 最新盤面版本尚未完成驗證；請手動分析需要更新的場次，原始分數會保留。');
      } else {
        setNotice(`Reader讀取 ${coverage.captured}/${coverage.total} 場｜完成 ${completedCount} 場｜資料不足 ${blockedCount} 場${failedCount ? `｜暫時失敗 ${failedCount} 場` : ''}｜${coveragePendingText(coverage)}${sourceWarnings.length ? `｜提醒：${sourceWarnings.join('；')}` : ''}`);
        if (blockedCount) {
          setError(`${blockedCount} 場官方先發身分、左右投或獨立表現資料不足，QA 已停止評分；請按單場或「分析本日全部 ${activeLeague.id}」手動重驗。${failedCount ? `另有 ${failedCount} 場暫時分析失敗。` : ''}`);
        } else {
          const readerHashPending = Boolean(credit?.readerFresh && creditCount > 0 && failedCreditCount > 0);
          setError(`${failedCount} 場暫時分析失敗${readerHashPending ? '，Reader 最新盤面版本尚未承認' : ''}；已保留成功場次與上一版結果。`);
        }
      }
      return allSucceeded;
    } catch (cause) {
      if (generation !== analysisGenerationRef.current || currentDateRef.current !== targetDate) return false;
      setBoard(current => current.map(item => (selectedGamePk == null || Number(item.game.gamePk) === Number(selectedGamePk)) && item.customData && ['running', 'queued'].includes(item.status)
        ? { ...item, status: 'failed', statusLabel: '更新失敗｜保留上一版結果' }
        : item));
      setError(`${String(cause?.message || cause)}；已保留上一版分數。`);
      return false;
    }
    finally {
      if (generation === analysisGenerationRef.current && currentDateRef.current === targetDate) {
        releaseOperation();
        setProgress(value => ({ ...value, active: false }));
      }
    }
  }

  function blockedReaderHashRecheckDue(payloadHash, now = Date.now()) {
    return boardRef.current.some(item => {
      const failure = analysisFailureState(item?.analysisFailure || {});
      if (!failure.blocked || item?.analysisFailure?.readerPayloadHash !== payloadHash) return false;
      const evidenceHash = item?.analysisFailure?.readerEvidenceHash || payloadHash;
      const retryKey = coreDataBlockKey(league, date, item?.game?.gamePk, evidenceHash);
      const storedRetryAt = Number(coreDataBlockRetryRef.current.get(retryKey));
      const itemRetryAt = Date.parse(item?.analysisFailure?.retryAt || '');
      const retryAt = Number.isFinite(storedRetryAt) && storedRetryAt > 0 ? storedRetryAt : itemRetryAt;
      return !Number.isFinite(retryAt) || retryAt <= now;
    });
  }

  function readerBoardNeedsCoreRefresh(now = Date.now()) {
    return boardRef.current.some(item => {
      if (gameIsPrestartNow(item?.game, now) && readerAnalysisNeedsRevalidation(item)) return true;
      if (!gameIsPrestartNow(item?.game, now)
        || !item?.readerPayloadHash
        || !item?.customData?.context
        || assessCoreSnapshotFreshnessV109(item.customData.context, now).fresh) return false;
      const failure = analysisFailureState(item?.analysisFailure || {});
      if (!failure.blocked) return true;
      const evidenceHash = item?.analysisFailure?.readerEvidenceHash
        || item?.analysisFailure?.readerPayloadHash;
      const retryKey = coreDataBlockKey(league, date, item?.game?.gamePk, evidenceHash);
      const storedRetryAt = Number(coreDataBlockRetryRef.current.get(retryKey));
      const itemRetryAt = Date.parse(item?.analysisFailure?.retryAt || '');
      const retryAt = Number.isFinite(storedRetryAt) && storedRetryAt > 0 ? storedRetryAt : itemRetryAt;
      return !Number.isFinite(retryAt) || retryAt <= now;
    });
  }

  async function pollReaderAndReprice() {
    if (operationBusyRef.current || readerPollBusyRef.current || allLeagueBusyRef.current
      || allLeagueRunning || !boardRef.current.length) {
      if (boardRef.current.length) recordReaderPhase('等待其他工作完成', readerPollBusyRef.current ? '前次Reader複核仍在執行' : '分析工作占用中');
      return;
    }
    const targetDate = date;
    const generation = analysisGenerationRef.current;
    const stillCurrent = () => generation === analysisGenerationRef.current && currentDateRef.current === targetDate;
    readerPollBusyRef.current = true;
    markAppOperationBusy(true);
    setReaderPolling(true);
    recordReaderPhase('讀取Reader狀態');
    let fullSlateRecoveryNeeded = false;
    try {
      const status = await requestJSON(`/api/reader/status?league=${encodeURIComponent(league)}&date=${encodeURIComponent(targetDate)}&t=${Date.now()}`, {}, 20000);
      if (!stillCurrent()) return;
      commitReaderStatus(status);
      const currentStatus = readerStatusRef.current;
      const statusRevision = readerHashKey(targetDate, currentStatus?.payloadHash);
      const referenceRefreshDue = league === 'MLB'
        && Date.now() - Number(lastReferenceRefreshAtRef.current || 0) >= REFERENCE_REFRESH_INTERVAL_MS;
      if (!currentStatus?.fresh || !statusRevision) { recordReaderPhase('等待有效Reader資料'); return; }
      if (statusRevision === creditRevisionRef.current
        && !blockedReaderHashRecheckDue(currentStatus.payloadHash)
        && !readerBoardNeedsCoreRefresh()
        && !referenceRefreshDue
        && Date.now() - officialPrestartCheckedAtRef.current < OFFICIAL_PRESTART_RECHECK_MS) {
        setBoard(current => current.map(item => touchReaderHeartbeat(
          item,
          currentStatus.payloadHash,
          currentStatus.pageActivityAt,
        )));
        return;
      }
      // A restored card is an immutable historical snapshot, not today's
      // official request identity. Provider IDs may change as links appear or
      // disappear, so every credit verification uses a freshly fetched slate.
      recordReaderPhase('核對官方賽程');
      const games = await fetchSchedule(targetDate);
      if (!stillCurrent()) return;
      if (!games.length) {
        officialPrestartCheckedAtRef.current = Date.now();
        creditRevisionRef.current = '';
        setSchedule([]);
        setBoard(current => finalizeReaderBoardAtStart(current, Date.now(), { noPrestartGames: true }));
        setNotice('目前已無官方賽前場次；先前分析保留查閱，停止驗證新的下注盤口。');
        return;
      }
      recordReaderPhase('伺服器驗證盤口');
      const credit = await requestJSONWithTransientRetry('/api/credit-lines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() },
        body: JSON.stringify({ league, date: targetDate, schedule: games }),
      }, 60000, { delaysMs: ANALYSIS_TRANSIENT_RETRY_DELAYS_MS });
      if (!stillCurrent()) return;
      officialPrestartCheckedAtRef.current = Date.now();
      if (credit?.code === 'NO_PRESTART_GAMES') {
        creditRevisionRef.current = '';
        autoAnalyzeHashRef.current = readerHashKey(targetDate, credit.payloadHash || currentStatus?.payloadHash);
        setSchedule([]);
        setBoard(current => finalizeReaderBoardAtStart(current, Date.now(), { noPrestartGames: true }));
        setNotice(credit.message || '目前已無尚未開賽場次；空白等待卡已移除。');
        return;
      }
      if (credit?.blocked === true) {
        creditRevisionRef.current = '';
        autoAnalyzeHashRef.current = readerHashKey(targetDate, credit.payloadHash || currentStatus?.payloadHash);
        setBoard(current => current.map(markReaderBoardVerificationBlocked));
        setNotice(credit.message || 'Reader資料驗證未通過；已停止分析與下注。');
        return;
      }
      const creditRevision = readerHashKey(targetDate, credit.payloadHash);
      if (credit.provider !== 'TAI888_READER_AUTO' || !credit.readerFresh || !creditRevision) return;
      if (creditRevision === creditRevisionRef.current
        && !blockedReaderHashRecheckDue(credit.payloadHash)
        && !readerBoardNeedsCoreRefresh()
        && !referenceRefreshDue) {
        setBoard(current => current.map(item => touchReaderHeartbeat(item, credit.payloadHash, credit.pageActivityAt)));
        return;
      }
      const creditByPk = new Map((credit.games || []).map(row => [Number(row.gamePk), row]));
      const unopenedByPk = new Map((credit.unopenedGames || []).map(row => [Number(row.gamePk), row]));
      const readerGameByPk = new Map([...unopenedByPk, ...creditByPk]);
      const references = await fetchReferenceLines(games, targetDate, credit.games || []);
      if (!stillCurrent()) return;
      const currentBoard = boardRef.current;
      const referenceByPk = referenceGameMap(references);
      const boardPks = new Set(currentBoard.filter(item => !isHistoricalIdentityConflict(item)).map(item => Number(item.game.gamePk)));
      const missingReaderGameCount = [...readerGameByPk.keys()].filter(gamePk => !boardPks.has(gamePk)).length;
      if (missingReaderGameCount > 0) {
        fullSlateRecoveryNeeded = true;
        setNotice(`Reader有 ${readerGameByPk.size} 場、目前畫面缺少 ${missingReaderGameCount} 場；正在自動補齊完整賽程。`);
        return;
      }
      const expectedItems = currentBoard.filter(item => !isHistoricalIdentityConflict(item) && gameIsPrestartNow(item.game, Date.now())
        && (readerGameByPk.has(Number(item.game.gamePk)) || item.actualSource?.provider === 'TAI888_READER_AUTO'));
      let failed = 0;
      let blocked = 0;
      let completed = 0;
      let updated = 0;
      let removed = 0;
      const rebuildTasks = [];
      await runPool(currentBoard, 2, async item => {
        if (!stillCurrent()) return;
        if (isHistoricalIdentityConflict(item)) return;
        if (!gameIsPrestartNow(item.game, Date.now())) return;
        const actual = readerGameByPk.get(Number(item.game.gamePk));
        if (!actual) {
          if (item.actualSource?.provider === 'TAI888_READER_AUTO') {
            const preserve = analysisHasCalculatedDirections(item.customData);
            setBoard(current => current.flatMap(currentItem => {
              if (Number(currentItem?.game?.gamePk) !== Number(item.game.gamePk)) return [currentItem];
              return preserve ? [{
                ...currentItem,
                readerPayloadHash: null,
                latestMarketCoverage: null,
                latestReaderSource: null,
                pendingReaderAnalysis: false,
                preservedCurrentReaderGame: false,
                readerWaitingHandled: false,
                status: 'done',
                statusLabel: '目前已不在官方賽前清單｜保留賽前分析｜停止記錄新下注',
                error: '',
              }] : [];
            }));
            if (item.customMarkets?.length) removed += 1;
            completed += 1;
          }
          return;
        }
        const coverageRegression = readerMarketsLoseCalculatedCoverage(item?.customData, actual.markets || []);
        if (!actual.markets?.length || coverageRegression) {
          const preserve = analysisHasCalculatedDirections(item?.customData);
          updateBoard(item.game.gamePk, current => ({
            ...current,
            latestMarketCoverage: actual.marketCoverage || null,
            latestReaderSource: actual.source || null,
            latestReaderMarkets: actual.markets || [],
            readerPayloadHash: null,
            pendingReaderAnalysis: false,
            preservedCurrentReaderGame: preserve,
            readerWaitingHandled: true,
            status: preserve ? 'done' : 'unopened',
            statusLabel: actual.unavailableReason === 'reader-identity-unresolved'
              ? '場次待核對｜暫停使用此場盤口'
              : preserve
              ? !actual.markets?.length
                ? 'Reader目前未呈現盤口｜保留上一版分析'
                : 'Reader目前部分市場尚未開盤｜保留上一版分析'
              : actual.unavailableReason === 'not-rendered-by-reader'
                ? 'Reader目前未呈現盤口｜持續自動監看'
                : 'Tai888目前尚未開盤｜持續自動監看',
            referenceData: preserve ? current.referenceData : null,
            customData: preserve ? current.customData : null,
            customMarkets: preserve ? current.customMarkets : [],
            restoredFromCache: false,
            analysisFailure: null,
            error: '',
          }));
          if (item.customMarkets?.length) removed += 1;
          completed += 1;
          return;
        }
        const rebuildTask = {
          game: item.game,
          actualMarkets: actual.markets,
          actualSource: actual.source,
          marketCoverage: actual.marketCoverage,
          readerProvenance: actual.readerProvenance,
          readerPayloadHash: credit.payloadHash,
          verificationMarkets: referenceByPk.get(Number(item.game.gamePk))?.markets || item.verificationMarkets || [],
          referenceEvidence: referenceByPk.get(Number(item.game.gamePk))?.referenceEvidence || null,
          generation,
        };
        const priorFailure = analysisFailureState(item.analysisFailure || {});
        const currentEvidenceHash = readerGameEvidenceHash(rebuildTask);
        const priorEvidenceHash = item.analysisFailure?.readerEvidenceHash
          || item.analysisFailure?.readerPayloadHash;
        const sameBlockedEvidence = priorFailure.blocked
          && Boolean(currentEvidenceHash)
          && priorEvidenceHash === currentEvidenceHash;
        if (sameBlockedEvidence) {
          const retryKey = coreDataBlockKey(league, targetDate, item.game.gamePk, currentEvidenceHash);
          const storedRetryAt = Number(coreDataBlockRetryRef.current.get(retryKey));
          const itemRetryAt = Date.parse(item.analysisFailure?.retryAt || '');
          const retryAt = Number.isFinite(storedRetryAt) && storedRetryAt > 0 ? storedRetryAt : itemRetryAt;
          if (Number.isFinite(retryAt) && retryAt > Date.now()) {
            blocked += 1;
            return;
          }
          coreDataBlockRetryRef.current.set(retryKey, Date.now() + CORE_DATA_BLOCK_RECHECK_MS);
          updateBoard(item.game.gamePk, current => ({
            ...current,
            readerPayloadHash: null,
            latestMarketCoverage: actual.marketCoverage || null,
            latestReaderSource: actual.source || null,
            pendingReaderAnalysis: true,
            preservedCurrentReaderGame: false,
            readerWaitingHandled: false,
            status: 'running',
            statusLabel: '後台重新驗證中｜保留目前分數｜停止下注',
            error: '',
          }));
          rebuildTasks.push(rebuildTask);
          return;
        }
        if (item.readerPayloadHash === credit.payloadHash && coreSnapshotReusable(item)
          && !readerAnalysisNeedsRevalidation(item)) {
          updateBoard(item.game.gamePk, current => touchReaderHeartbeat(current, credit.payloadHash, credit.pageActivityAt));
          completed += 1;
          return;
        }
        const unchanged = actual.markets?.length
          ? advanceUnchangedReaderGame(item, actual.markets, credit.payloadHash, credit.pageActivityAt, Date.now(), {
            actualSource: actual.source,
            marketCoverage: actual.marketCoverage,
            readerProvenance: actual.readerProvenance,
          })
          : null;
        if (unchanged) {
          updateBoard(item.game.gamePk, () => unchanged);
          completed += 1;
          return;
        }
        const snapshot = snapshots.current.get(item.game.gamePk);
        if (!snapshot || !item.referenceData || !coreSnapshotReusable(item)) {
          updateBoard(item.game.gamePk, current => ({
            ...current,
            readerPayloadHash: null,
            latestMarketCoverage: actual.marketCoverage || null,
            latestReaderSource: actual.source || null,
            pendingReaderAnalysis: true,
            preservedCurrentReaderGame: false,
            readerWaitingHandled: false,
            status: 'running',
            statusLabel: '後台重新驗證中｜保留目前分數｜停止下注',
            error: '',
          }));
          rebuildTasks.push(rebuildTask);
          return;
        }
        try {
          const directRepriceTask = rebuildTask;
          const directRepriceEvidenceHash = readerGameEvidenceHash(directRepriceTask);
          updateBoard(item.game.gamePk, current => ({
            ...current,
            readerPayloadHash: null,
            latestMarketCoverage: actual.marketCoverage || null,
            latestReaderSource: actual.source || null,
            latestReaderMarkets: actual.markets || [],
            pendingReaderEvidenceHash: directRepriceEvidenceHash || null,
            pendingReaderAnalysis: true,
            preservedCurrentReaderGame: false,
            readerWaitingHandled: false,
            status: 'running',
            statusLabel: '盤口快速重算中｜保留目前分數｜停止下注',
            error: '',
          }));
          recordReaderPhase('重算已驗證盤口', String(item.game.gamePk));
          const data = await requestJSON('/api/reprice', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Idempotency-Key': uid() },
            body: JSON.stringify({
              league,
              snapshot,
              markets: actual.markets || [],
              readerProvenance: actual.readerProvenance || null,
              previousMarkets: item.customMarkets || [],
              verificationMarkets: referenceByPk.get(Number(item.game.gamePk))?.markets || item.verificationMarkets || [],
              referenceEvidence: referenceByPk.get(Number(item.game.gamePk))?.referenceEvidence || null,
              settings: { ...settings, rebateRate: 0.015, candidateThreshold: 7.2, strongestThreshold: 8.5, expertMode: 'off' },
            }),
          }, 120000);
          if (!stillCurrent()) return;
          const currentDirectItem = boardRef.current.find(current => (
            Number(current?.game?.gamePk) === Number(item.game.gamePk)
          )) || null;
          if (taskReaderStateIsStale(directRepriceTask)
            || !directRepriceAuthorityMatches(currentDirectItem, directRepriceTask)) {
            failed += 1;
            return;
          }
          setBoard(items => {
            const currentItem = items.find(current => (
              Number(current?.game?.gamePk) === Number(item.game.gamePk)
            )) || null;
            if (!directRepriceAuthorityMatches(currentItem, directRepriceTask)) return items;
            snapshots.current.set(item.game.gamePk, data.repriceSnapshot);
            return items.map(current => Number(current?.game?.gamePk) === Number(item.game.gamePk) ? {
              ...current,
              actualSource: actual.source,
              marketCoverage: actual.marketCoverage || current.marketCoverage || null,
              latestMarketCoverage: null,
              latestReaderSource: null,
              latestReaderMarkets: null,
              pendingReaderEvidenceHash: null,
              readerProvenance: actual.readerProvenance || current.readerProvenance || null,
              readerPayloadHash: credit.payloadHash,
              customMarkets: actual.markets || [],
              verificationMarkets: referenceByPk.get(Number(item.game.gamePk))?.markets || item.verificationMarkets || [],
              referenceEvidence: referenceByPk.get(Number(item.game.gamePk))?.referenceEvidence || null,
              referenceSource: referenceByPk.get(Number(item.game.gamePk))?.source || item.referenceSource || null,
              customData: compactAnalysisData(data),
              restoredFromCache: false,
              analysisFailure: null,
              pendingReaderAnalysis: false,
              preservedCurrentReaderGame: false,
              readerWaitingHandled: false,
              status: 'done',
              statusLabel: Number(data?.analysis?.calculatedDirectionCount || 0) === 0
                ? '八方向槽位已更新｜目前尚未開盤或市場資料異常'
                : 'Tai888最新盤快速重算完成',
              error: '',
            } : current);
          });
          if (item.customMarkets?.length && !actual.markets?.length) removed += 1;
          updated += 1;
          completed += 1;
        } catch (cause) {
          if (!stillCurrent()) return;
          const currentDirectItem = boardRef.current.find(current => (
            Number(current?.game?.gamePk) === Number(item.game.gamePk)
          )) || null;
          if (taskReaderStateIsStale(rebuildTask)
            || !directRepriceAuthorityMatches(currentDirectItem, rebuildTask)) {
            failed += 1;
            return;
          }
          if (Number(cause?.status) === 409 && cause?.code === 'CORE_REFRESH_REQUIRED') {
            // A server-confirmed expired or incompatible frozen core cannot
            // be repriced again. Rebuild from current sources through the
            // existing durable analysis path, preserving the prior display.
            snapshots.current.delete(item.game.gamePk);
            updateBoard(item.game.gamePk, current => !stillCurrent() ? current : ({
              ...current,
              readerPayloadHash: null,
              pendingReaderAnalysis: true,
              status: 'running',
              statusLabel: '資料或模型版本已更新｜重新取得資料中｜保留上一版分析',
              error: '',
            }));
            rebuildTasks.push(rebuildTask);
            return;
          }
          const failure = analysisFailureState(cause);
          if (failure.blocked) {
            blocked += 1;
          } else {
            failed += 1;
          }
          commitAnalysisFailure(rebuildTask, cause);
        }
      });
      if (rebuildTasks.length && stillCurrent()) {
        operationBusyRef.current = true;
        markAppOperationBusy(true);
        setBusy(true);
        try {
          const rebuilt = await runDurableAnalysisTasks(rebuildTasks, generation, targetDate, {
            progressLabel: '伺服器背景重建比分分布',
            noticeLabel: `已交給伺服器背景重建 ${rebuildTasks.length} 場比分分布`,
          });
          const rows = Array.isArray(rebuilt?.results) ? rebuilt.results : [];
          const rebuiltCompleted = rows.filter(row => row?.ok).length;
          const rebuiltBlocked = rows.filter(row => !row?.ok && analysisFailureState(row).blocked).length;
          const rebuiltFailed = Math.max(0, rebuildTasks.length - rebuiltCompleted - rebuiltBlocked);
          completed += rebuiltCompleted;
          updated += rebuiltCompleted;
          blocked += rebuiltBlocked;
          failed += rebuiltFailed;
        } catch (cause) {
          failed += rebuildTasks.length;
          if (stillCurrent()) setError(`伺服器背景重建暫時失敗：${String(cause?.message || cause)}；已保留上一版分數。`);
        } finally {
          if (generation === analysisGenerationRef.current && currentDateRef.current === targetDate) releaseOperation();
        }
      }
      if (!stillCurrent()) return;
      const hashEligible = shouldAcknowledgeReaderHash({ payloadHash: credit.payloadHash, expectedCount: expectedItems.length, completedCount: completed, failedCount: failed });
      const acknowledged = hashEligible && await confirmLiveReaderHash(targetDate, credit.payloadHash, generation);
      if (!stillCurrent()) return;
      if (acknowledged) {
        creditRevisionRef.current = creditRevision;
        const completedKey = readerHashKey(targetDate, credit.payloadHash);
        autoAnalyzeHashRef.current = completedKey;
        setAcknowledgedReaderKey(completedKey);
      }
      if (updated || removed || blocked) {
        setNotice(`Tai888盤口處理完成：${updated}場更新${removed ? '｜' + removed + '場已下架但保留舊結果' : ''}${blocked ? '｜' + blocked + '場核心資料不足' : ''}${failed ? '｜' + failed + '場暫時失敗' : ''}。`);
      }
      if (blocked) {
        setError(`${blocked}場官方先發身分、左右投或獨立表現資料不足，QA 已停止評分；請按單場或「分析本日全部 ${activeLeague.id}」手動重驗。${failed ? `另有 ${failed} 場盤口更新暫時失敗。` : ''}`);
      } else if (failed) {
        setError(`${failed}場盤口更新暫時失敗；已保留上一版分數，下次輪詢只重試暫時失敗場次。`);
      }
    } catch (cause) {
      if (stillCurrent()) { recordReaderPhase('複核失敗', String(cause?.message || cause)); invalidateReaderStatus(cause?.message || cause); }
    } finally {
      if (stillCurrent()) recordReaderPhase('本次複核結束', '是否可用仍依各場QA與盤口驗證結果');
      readerPollBusyRef.current = false;
      markAppOperationBusy(false);
      setReaderPolling(false);
      const queued = queuedAnalysisRef.current;
      const queuedForCurrentBoard = queued?.league === currentLeagueRef.current
        && queued?.date === currentDateRef.current;
      // Queued manual work is drained by the active render's effect. A
      // detached old poll must never consume another league's queued click.
      // Recovery is manual-only; never expand a refresh into full-slate analysis.
    }
  }

  async function recordBet(item, row) {
    if (isHistoricalIdentityConflict(item)) {
      setError('此分析屬於歷史場次識別，不能用來記錄目前 Reader 盤口。');
      return;
    }
    if (!bettingEnabled) {
      setError(`${activeLeague.label}目前不可寫入實際下注紀錄`);
      return;
    }
    const itemDate = item.scopeDate || date;
    const state = getBetState(item, row);
    if (state.latest) {
      setNotice(`此方向已經記錄；盤口或水位變動也不再新增：${translateTeamText(row.pick)}`);
      return;
    }
    const now = Date.now();
    if (cloudLedgerStatus.state !== 'ready') {
      setError(cloudLedgerStatus.state === 'loading'
        ? '永久雲端帳本仍在同步；完成前不會送出下注紀錄'
        : '永久雲端帳本目前無法寫入；系統不會把未保存的下注顯示成成功');
      return;
    }
    if ((cloudSyncBusyRef.current || cloudLedgerBusy) && !betQueueRef.current.running) {
      setNotice('永久雲端帳本正在同步；完成後才能記錄下注。');
      return;
    }
    if (betMutationBusyRef.current && !betQueueRef.current.running) {
      setNotice('上一筆帳本操作仍在確認中，請稍候。');
      return;
    }
    const action = evaluateBetAction({
      item,
      row,
      now,
      betsEnabled: bettingEnabled,
      cloudLedgerState: 'ready',
      latest: state.latest,
      cancelled: state.cancelled,
      queued: state.queued,
      readerAuthority: item.scopeAuthority || liveReaderAuthority,
    });
    if (!action.recordable) {
      setError(action.title || '目前未通過實際下注記錄條件');
      return;
    }
    const identity = betIdentity(itemDate, item.game.gamePk, row, league);
    const positionIdentity = betPositionIdentity(itemDate, item.game.gamePk, row, league);
    const readerCapture = readerCaptureForBet(item, row, itemDate);
    if (!readerCapture.payloadHash || !readerCapture.revision) {
      setError('目前 Reader 證據版本不一致；請先同步最新盤口再記錄下注');
      return;
    }
    const bet = {
      id: uid(),
      identity,
      positionIdentity,
      league,
      date: itemDate,
      gamePk: item.game.gamePk,
      gameNumber: item.game.gameNumber || 1,
      officialDate: item.game.officialDate || itemDate,
      matchup: `${teamNameZh(item.game.away)} 對 ${teamNameZh(item.game.home)}`,
      gameDate: item.game.gameDate,
      away: teamNameZh(item.game.away),
      home: teamNameZh(item.game.home),
      market: row.market,
      pick: row.pick,
      water: row.water,
      stake: settings.unitValue,
      unit: null,
      rebateRate: settings.rebateRate,
      betSource: 'TAI888_READER_AUTO',
      analysisMode: 'SHADOW',
      score: null,
      scoreStatus: 'SHADOW_DIAGNOSTIC_NOT_FORMAL',
      formulaDiagnosticScore: row.formulaDiagnosticScore ?? null,
      shadowDiagnosticScore: row.shadowDiagnosticScore ?? null,
      legacyDiagnosticScore: row.legacyDiagnosticScore ?? null,
      weightedEV: modelEvValue(row),
      robustEV: robustEvValue(row),
      rawModelWeightedEV: modelEvValue(row),
      rawModelRobustEV: robustEvValue(row),
      qaStatus: row.scoreAudit?.ok === false ? 'BLOCK' : 'SHADOW_DIAGNOSTIC',
      placedContractSnapshot: {
        pick: row.pick,
        water: row.water,
        market: row.market,
        sourceType: row.sourceType,
        lineAsOf: row.lineAsOf || null,
      },
      lineAsOf: row.lineAsOf || null,
      readerPayloadHash: readerCapture.payloadHash,
      rawBoardHash: readerCapture.rawBoardHash,
      readerRevision: readerCapture.revision,
      snapshotId: item.customData?.analysis?.snapshotId || null,
      pitSnapshotId: item.customData?.analysis?.pitSnapshotId || null,
      pitPersistenceStatus: item.customData?.pitPersistence?.status || null,
      analysisAsOf: item.customData?.analysis?.analysisAsOf || null,
      dataAsOf: item.customData?.analysis?.dataAsOf || item.customData?.context?.fetchedAt || null,
      inputHash: item.customData?.analysis?.inputHash || item.customData?.analysis?.snapshotId || null,
      coreFingerprint: item.customData?.analysis?.coreFingerprint || null,
      priceFingerprint: item.customData?.analysis?.priceFingerprint || null,
      distributionHash: item.customData?.analysis?.distributionHash || null,
      featureObservedAts: calibrationFeatureTimes(item.customData?.context),
      modelVersion: item.customData?.analysis?.modelVersion || row.modelVersion || null,
      scoreFormulaVersion: row.scoreFormulaVersion || item.customData?.analysis?.scoreFormulaVersion || null,
      settlementRuleVersion: row.settlementRuleVersion || null,
      qa: { scoreAudit: row.scoreAudit || null, pairAudit: row.pairAudit || null, thirdAudit: row.thirdAudit || null },
      placedAt: new Date().toISOString(),
      status: 'OPEN',
    };
    // Capture at click time, before the user switches league/date/amount.
    const capturedBet = JSON.parse(JSON.stringify(bet));
    if (!betQueueRef.current.enqueue(positionIdentity, `${bet.matchup}｜${translateTeamText(bet.pick)}`, () => persistQueuedBet(capturedBet), capturedBet)) {
      setNotice(betQueueRef.current.lastError?.message || '此方向已在記錄隊列中；不會重複新增。');
    }
  }

  async function persistQueuedBet(bet) {
    let reconcileAfterMutation = false;
    let refreshReaderAfterMutation = false;
    let uncertainOutcome = false;
    let outcome = { status: 'confirmed', message: '已寫入並回讀永久帳本' };
    betMutationBusyRef.current = true;
    setCloudLedgerBusy(true);
    markAppOperationBusy(true);
    cloudLedgerGenerationRef.current += 1;
    setError('');
    setNotice('正在寫入並回讀永久帳本；確認完成前不會顯示已記錄。');
    try {
      const postData = await requestJSON('/api/bets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'upsert', bet }) }, 30000);
      const receipt = await confirmCloudBetMutation(postData, bet,
        () => requestJSON(`/api/bets?confirmBetId=${encodeURIComponent(postData.betId)}`, {}, 30000));
      outcome.betId = receipt.bet.id;
      const data = receipt.data;
      const knownRecords = mergeKnownLedgerRecords(betsRef.current, data.bets);
      betsRef.current = knownRecords;
      setBets(knownRecords);
      setCalibrationStatus(data.calibration || null);
      cloudSyncRetryAtRef.current = 0;
      setCloudLedgerStatus({ state: 'ready', code: '', message: '' });
      setError('');
      setNotice(`${receipt.idempotent ? '已讀回原有紀錄，未重複新增' : '已寫入並回讀永久帳本'}：${translateTeamText(receipt.bet.pick)}｜${Number(receipt.bet.water).toFixed(3)}｜${Number(receipt.bet.stake).toLocaleString()}元`);
    } catch (cause) {
      outcome = { status: 'failed', message: cause?.message || '雲端下注紀錄更新失敗' };
      outcome.requiresRecheck = ['READER_CONTRACT_MISMATCH', 'READER_HASH_MISMATCH', 'READER_GAME_MISSING', 'READER_RAW_HASH_MISMATCH', 'PIT_EVIDENCE_REQUIRED'].includes(String(cause?.code || ''));
      outcome.rejectedPitSnapshotId = bet.pitSnapshotId;
      setNotice('');
      if (String(cause?.code || '').startsWith('DATABASE_') || Number(cause?.status) >= 500) {
        reportCloudLedgerFailure(cause);
      }
      refreshReaderAfterMutation = ['READER_CONTRACT_MISMATCH', 'READER_HASH_MISMATCH', 'READER_GAME_MISSING']
        .includes(String(cause?.code || ''));
      if (refreshReaderAfterMutation) {
        creditRevisionRef.current = '';
        setError('Tai888盤口已更新；請手動分析這一場或本日全部後再記錄。原分析分數會保留。');
      } else {
        setError(cause?.message || '雲端下注紀錄更新失敗');
      }
      uncertainOutcome = cloudBetMutationOutcomeUncertain(cause);
      if (uncertainOutcome) outcome.status = 'uncertain';
      reconcileAfterMutation = Number(cause?.status) === 409 || uncertainOutcome;
      if (uncertainOutcome) setError(`${cause?.message || '帳本回覆中斷'}。寫入結果尚未確認，正在回讀帳本；請勿重複新增。`);
    } finally {
      betMutationBusyRef.current = false;
      setCloudLedgerBusy(false);
      markAppOperationBusy(false);
    }
    if (reconcileAfterMutation) {
      const recovered = await probeCloudLedgerRecovery();
      if (uncertainOutcome && recovered) {
        const persisted = findConfirmedRecordedBet(recovered, bet);
        if (persisted) {
          outcome = { status: 'confirmed', betId: persisted.id, message: '已從永久帳本確認紀錄存在' };
          setError('');
          setNotice(`已從永久帳本確認紀錄存在：${translateTeamText(persisted.pick)}｜${Number(persisted.water).toFixed(3)}｜${Number(persisted.stake).toLocaleString()}元；未重複新增。`);
        } else {
          setError('本次寫入尚未確認：帳本未讀回相同盤口與金額的紀錄。請先回讀帳本，勿重複新增。');
        }
      } else if (uncertainOutcome) {
        setError('本次寫入結果尚未確認，帳本暫時無法回讀。請稍後重新確認；目前不會顯示成功。');
      }
    }
    // A failed bet must never implicitly start analysis or repricing.
    return outcome;
  }

  async function cancelBet(bet) {
    if (betQueueRef.current.running) { setNotice('記錄隊列處理中，完成後才能取消紀錄。'); return; }
    if (!bet?.id || bet.status !== 'OPEN') return;
    if (!window.confirm(`確定取消這筆下注？\n${translateTeamText(bet.pick)}｜${waterText(bet.water)}`)) return;
    if (cloudLedgerStatus.state !== 'ready') {
      setError(cloudLedgerStatus.state === 'loading'
        ? '永久雲端帳本仍在同步；取消尚未送出'
        : '永久雲端帳本目前無法更新；取消尚未送出');
      return;
    }
    if (cloudSyncBusyRef.current || cloudLedgerBusy) {
      setNotice('永久雲端帳本正在同步；完成後才能取消下注。');
      return;
    }
    if (betMutationBusyRef.current) {
      setNotice('上一筆帳本操作仍在確認中，請稍候。');
      return;
    }
    let reconcileAfterMutation = false;
    let uncertainOutcome = false;
    betMutationBusyRef.current = true;
    setCloudLedgerBusy(true);
    markAppOperationBusy(true);
    cloudLedgerGenerationRef.current += 1;
    setError('');
    setNotice('正在取消並回讀永久帳本；確認完成前保留原紀錄狀態。');
    try {
      const postData = await requestJSON('/api/bets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'cancel', id: bet.id }),
      }, 30000);
      requireCloudLedgerResponse(postData);
      const data = await requestJSON(`/api/bets?confirmBetId=${encodeURIComponent(bet.id)}`, {}, 30000);
      requireCancelledBet(data, bet.id);
      const knownRecords = mergeKnownLedgerRecords(betsRef.current, data.bets);
      betsRef.current = knownRecords;
      setBets(knownRecords);
      setCalibrationStatus(data.calibration || null);
      setCloudLedgerStatus({ state: 'ready', code: '', message: '' });
      setError('');
      setNotice(`已取消下注：${translateTeamText(bet.pick)}；原始下注證據仍保留。`);
    } catch (cause) {
      setNotice('');
      if (String(cause?.code || '').startsWith('DATABASE_') || Number(cause?.status) >= 500) {
        reportCloudLedgerFailure(cause);
      }
      setError(cause?.message || '取消下注失敗');
      uncertainOutcome = cloudBetMutationOutcomeUncertain(cause);
      reconcileAfterMutation = Number(cause?.status) === 409 || uncertainOutcome;
    } finally {
      betMutationBusyRef.current = false;
      setCloudLedgerBusy(false);
      markAppOperationBusy(false);
    }
    if (reconcileAfterMutation) {
      const recovered = await probeCloudLedgerRecovery();
      if (recovered?.bets?.some(row => row.id === bet.id && row.status === 'CANCELLED')) {
        setError('');
        setNotice(`已從永久帳本確認取消：${translateTeamText(bet.pick)}；原始下注證據仍保留。`);
      } else if (uncertainOutcome) {
        setError('本次取消尚未確認；請重新確認帳本後重試，目前不會顯示取消成功。');
      }
    }
  }

  function selectLeague(value) {
    gamePickerRequestRef.current += 1;
    setGamePicker({ scope: '', games: [], selected: '', loading: false });
    const nextLeague = normalizeLeagueId(value);
    if (nextLeague === league) return;
    const nextDate = allLeagueBoardDate(allLeagueRun, nextLeague, leagueDatesRef.current[nextLeague] || date);
    // Analysis runs are durable server jobs. Switching the visible league only
    // detaches this screen from the old poll; it does not cancel the server run.
    // The saved job is reattached when the user returns to that league/date.
    if (operationBusyRef.current) {
      operationBusyRef.current = false;
      markAppOperationBusy(false);
      setBusy(false);
      setProgress(value => ({ ...value, active: false, running: 0 }));
    }
    queuedAnalysisRef.current = null;
    setQueuedAnalysis(null);
    const returningRun = independentRunsRef.current.get(`${nextLeague}:${nextDate}`);
    if (returningRun?.status === 'running' || returningRun?.needsRecovery === true
      || (allLeagueRun?.state === 'running' && ['queued', 'running', 'result_pending'].includes(allLeagueRun?.leagues?.[nextLeague]?.status) && !allLeagueRun.leagues[nextLeague].resultSuperseded)) {
      requestedRecoveryScopeRef.current = `${nextLeague}:${nextDate}`;
    }
    currentLeagueRef.current = nextLeague;
    currentDateRef.current = nextDate;
    leagueDatesRef.current[nextLeague] = nextDate;
    analysisGenerationRef.current += 1;
    // Clear synchronously as well as in the league/date effect. Otherwise a
    // fast click can start the new league analysis with the previous league's
    // completed cards still present in boardRef.current.
    boardRef.current = [];
    setBoard([]);
    setSchedule([]);
    setError('');
    setNotice('');
    setTab('board');
    setLeague(nextLeague);
    if (nextDate !== date) setDate(nextDate);
  }

  function analyzeAllOpen() {
    return openBoards.run(ANALYSIS_LEAGUE_IDS);
  }
  return <main className="appShell">
    <header className="appHeader">
      <div><div className="eyebrow">SPORTS DATA & ANALYSIS</div><h1>{soccerSelected ? `${soccerSelected === 'EPL' ? '英超' : '歐冠 UCL'}｜盤口與分析系統` : nbaSelected ? 'NBA 籃球｜盤口與分析系統' : `${activeLeague.label}｜盤口與實際下注系統`}</h1></div>
      <div className="headerBadges"><a className="analystLink" href="/analyst" target="_blank" rel="noopener">AI 分析師中心 ↗</a><details><summary>系統資訊</summary><span className={health?.ready ? 'health ok' : 'health warn'}>{health == null ? '系統檢查中' : health.ready ? '必要設定已提供｜PIT寫入依逐場狀態' : `系統設定未完成｜${(health.readinessReasons || ['設定待確認'])[0]}`}</span><span className={`state ${activeLeague.status}`}>{soccerSelected ? '足球研究｜模型驗證中' : nbaSelected ? '季前・例行四盤｜模型驗證中' : activeLeague.statusLabel}</span><a href="/model-validation">查看四聯盟驗證結果</a></details><button type="button" className="appRefreshButton" title="重新整理並取得最新版" onClick={() => window.location.reload()}>↻ 更新</button><span className="version">v{VERSION}</span></div>
    </header>
    {shadowMode && <p className="muted" role="note">模型尚在驗證；分數與 EV 僅供研究，不是正式投注建議。</p>}
    {notificationResultNotice && <p role="status">{notificationResultNotice}{nhlNotificationScope && <a href={nhlAnalysisResultHref(nhlNotificationScope.date, nhlNotificationScope.runId)}>查看這次 NHL 分析</a>}</p>}

    <nav className="leagueTabs" aria-label="聯盟切換">
      {LEAGUE_IDS.map(id => {
        const config = leagueConfig(id);
        const scopeDate = leagueReminderBoards[id].date;
        const independentStatus = independentRunsRef.current.get(`${id}:${scopeDate}`);
        const batchStatus = allLeagueRunning && allLeagueBoardDate(allLeagueRun, id) === scopeDate
          ? allLeagueStateForDisplay(allLeagueRun?.leagues?.[id]).status || 'idle'
          : 'idle';
        return <button key={id} className={!nbaSelected && !soccerSelected && league === id ? 'active' : ''} onClick={() => selectBaseball(id)} aria-pressed={!nbaSelected && !soccerSelected && league === id}>
          <span className={`leagueDot ${config.status} batch-${batchStatus}`}/><b>{id}</b><small>{config.shortLabel}{independentStatus ? `｜${({ preparing: '準備中', running: '分析中', completed: independentStatus.message || '程序結束', failed: '失敗，可重試' })[independentStatus.status]}` : ''}{batchStatus !== 'idle' ? `｜${allLeagueStatusLabel(batchStatus)}` : ''}</small><LeagueBetBadge summary={leagueBetStatuses[id]}/>
        </button>;
      })}
      <button type="button" className={nbaSelected ? 'active' : ''} onClick={selectNba} aria-pressed={nbaSelected}><span className={`leagueDot batch-${nbaIndicator.status}`}/><b>NBA</b><small>籃球{nbaIndicator.label ? `｜${nbaIndicator.label}` : ''}</small><LeagueBetBadge summary={leagueBetStatuses.NBA}/></button>
      {MAIN_SOCCER_LEAGUES.map(id => {
        const batch = allLeagueRunning ? allLeagueStateForDisplay(allLeagueRun?.leagues?.[id]) : null;
        const scopeDate = soccerScopes[id]?.date || batch?.boardDate || taipeiDate();
        const batchStatus = batch?.boardDate === scopeDate ? batch?.status || 'idle' : 'idle';
        return <button type="button" key={id} className={soccerSelected === id ? 'active' : ''} aria-pressed={soccerSelected === id} onClick={() => selectSoccer(id)}>
          <span className={`leagueDot batch-${batchStatus}`}/><b>{id}</b><small>{id === 'EPL' ? '英超' : '歐洲冠軍聯賽'}{batchStatus !== 'idle' ? `｜${allLeagueStatusLabel(batchStatus)}` : ''}</small><LeagueBetBadge summary={leagueBetStatuses[id]?.date === scopeDate ? leagueBetStatuses[id] : null}/>
        </button>;
      })}
      <Link prefetch={false} className="sportModuleLink" href="/external-audit"><b>外部來源</b><small>獨立稽核，不改評分</small></Link>
      <Link prefetch={false} className="sportModuleLink" href="/market-line-history"><b>歷史盤口</b><small>原盤口與變盤紀錄</small></Link>
    </nav>

    <OpenBoardProgress boards={openBoards}/>
    <NbaMainWorkspace openScope={openBoards.scope('NBA')} active={nbaSelected} allRun={allLeagueRun} preparedScope={nbaPreparedScope} notificationJob={nbaNotificationJob} onAnalyzeAll={analyzeAllOpen} otherBusy={openBoards.busy || busy || soccerRunning || allLeaguePreparing || allLeagueRunning} onBusyChange={setNbaRunning} onDateChange={onNbaDateChange} onBatchProgress={onNbaBatchProgress} onJobChange={setNbaIndicatorJob} onBoardStateChange={setNbaBoardState} onHighScoreStatusChange={setNbaBetStatus} allLeagueBetStatuses={leagueBetStatuses} onSelectSoccer={selectSoccer}/>
    {soccerSelected && (allLeaguePreparing || allLeagueRunning) && notice && <div className="noticeBox" role="status">{notice}</div>}
    {soccerSelected && allLeagueRunning && <AllLeagueProgress run={allLeagueRun} betStatuses={leagueBetStatuses} onSelectSoccer={selectSoccer}/>}
    {MAIN_SOCCER_LEAGUES.map(id => <SoccerMainWorkspace key={id} openScope={openBoards.scope(id)} trackBetStatus={storageReady} active={soccerSelected === id} embedded selectedLeague={id} requestedScope={soccerEntryScopes[id]} allRun={allLeagueRun} onAnalyzeAll={analyzeAllOpen} otherBusy={openBoards.busy || busy || nbaRunning || soccerRunning || allLeaguePreparing || allLeagueRunning} onScopeChange={onSoccerScopeChange} onBusyChange={onSoccerBusyChange} onHighScoreStatusChange={onSoccerHighScoreStatusChange} onSelectSoccer={selectSoccer} allLeagueBetStatuses={leagueBetStatuses}/>)}
    <div hidden={nbaSelected || Boolean(soccerSelected)}>
    <nav className="mainTabs">
      <button className={tab === 'board' ? 'active' : ''} onClick={() => setTab('board')}>已開盤口</button>
      <button className={tab === 'ranking' || tab === 'betOrder' ? 'active' : ''} onClick={() => setTab('ranking')}>影子排名</button>
      <button className={tab === 'bets' ? 'active' : ''} onClick={() => setTab('bets')}>下注紀錄</button>
      <button className={tab === 'scorePerformance' ? 'active' : ''} onClick={() => setTab('scorePerformance')}>分數績效</button>
      <button className={tab === 'performanceStats' ? 'active' : ''} onClick={() => setTab('performanceStats')}>績效統計</button>
      <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>設定</button>
    </nav>


    {error && <div className="errorBox global" role="alert"><strong>發生問題</strong><span>{error}</span><button onClick={() => setError('')}>關閉</button></div>}
    {notice && <div className="noticeBox" role="status" aria-live="polite">{notice}</div>}
    {['board', 'ranking', 'betOrder'].includes(tab) && recordedScopeBets.length > 0 && <details className="panel recordedBetsSummary">
      <summary>{league} 已開盤賽事｜已知已下注紀錄 {recordedScopeBets.length} 筆{cloudLedgerStatus.state !== 'ready' ? '｜帳本待同步' : ''}</summary>
      {cloudLedgerStatus.state !== 'ready' && <p className="muted">保留上次取得的紀錄；目前雲端狀態尚待確認，不代表同步完成。</p>}
      {recordedScopeBets.map(bet => <div className="betRow" key={bet.id}>
        <div><strong>已下注 ✓｜{translateTeamText(bet.pick)}｜{waterText(bet.water)}</strong><span>{translateTeamText(bet.matchup)}｜{bet.market}</span><small>{localTime(bet.placedAt)}｜{statusText(bet.status)}</small></div>
      </div>)}
    </details>}
    {betAttemptStorageWarning && <p role="alert">{betAttemptStorageWarning}</p>}
    {betQueueEntries.length > 0 && <details className="panel queueSummary" aria-label="下注紀錄隊列">
      <summary><span>紀錄狀態</span><span aria-live="polite">{[
        ['處理中', betQueueEntries.filter(entry => ['queued', 'saving'].includes(entry.status)).length],
        ['失敗', betQueueEntries.filter(entry => entry.status === 'failed').length],
        ['待確認', betQueueEntries.filter(entry => entry.status === 'uncertain').length],
        ['已記錄', betQueueEntries.filter(entry => entry.status === 'confirmed').length],
      ].filter(([, count]) => count > 0).map(([label, count]) => `${label} ${count} 筆`).join('・')}</span></summary>
      <ul>{betQueueEntries.map(entry => <li key={entry.key}>{entry.label}：{({ queued: '排隊中', saving: '儲存確認中', confirmed: '已記錄 ✓', failed: '記錄失敗', uncertain: '結果待確認，請先回讀帳本，勿重複新增' })[entry.status]}{entry.message && entry.status !== 'confirmed' && <><span>{/FEATURE_FROM_FUTURE/.test(entry.message) ? '｜資料時間驗證未通過' : ''}</span><details><summary>詳細資訊</summary><p style={{ overflowWrap: 'anywhere' }}>{entry.message}</p></details></>}</li>)}</ul>
    </details>}

    {cloudLedgerStatus.state === 'unavailable' && <div className="noticeBox" role="status"><span>帳本尚未同步完成：{cloudLedgerStatus.message} </span><button type="button" className="mini" disabled={cloudLedgerBusy} onClick={() => probeCloudLedgerRecovery()}>{cloudLedgerBusy ? '正在回讀帳本…' : '重新讀取帳本'}</button></div>}
    {betQueueEntries.some(entry => entry.status === 'uncertain') && <button type="button" className="secondary" disabled={cloudLedgerBusy || betQueueActive} onClick={() => probeCloudLedgerRecovery()}>回讀帳本確認待確認紀錄（不重新送出）</button>}
    <LoadingLine progress={progress}/>

    {tab === 'board' && <>
      <section className="heroCard">
        <div className="heroCopy"><span className="kicker">賽前分析｜台灣時間</span><h2>{activeLeague.id} 已開盤口</h2></div>
        <AnalysisNotificationControl ref={notificationControlRef}/>
        {notificationPreparing && <p role="status">正在設定分析完成通知，請回應手機的通知提示…</p>}
        <div className="heroControls">
          <button className="primary giant" disabled={analysisBusy || !analysisEnabled} onClick={() => startWithCompletionNotification(baseballScope.analyze)}>
            {openBoards.busy ? '分析中…' : '分析全部 ' + league + ' 已開盤口'}
          </button>
          <button className="secondary allLeagueAnalyzeButton" disabled={analysisBusy || allLeagueRunning} onClick={() => startWithCompletionNotification(analyzeAllOpen)}>一鍵分析全部聯盟</button>
          {openBoards.busy && <div className="heroActionStatus" role="status" aria-live="polite">{openBoards.progress?.label}</div>}
          <button className="secondary" disabled={openBaseball.loading || openBoards.busy} onClick={baseballScope.refresh}>重新讀取盤口</button>
          <label>選擇單場比賽<select style={{ width: '100%', minWidth: 0, maxWidth: '100%' }} value={openSelection ? gamePicker.selected : ''} disabled={analysisBusy || !activeBoard.length} onChange={event => { const selected = event.target.value; setGamePicker(current => ({...current, selected})); }}>
            <option value="">請選擇已開盤的比賽</option>
            {activeBoard.map(({game,scopeDate}) => <option key={scopeDate + ':' + game.gamePk} value={[league,scopeDate,game.gamePk].join(':')}>{localTime(game.gameDate)}｜{matchup(game)}｜{game.gamePk}</option>)}
          </select></label>
          <button className="primary" disabled={analysisBusy || !openSelection} onClick={() => startWithCompletionNotification(() => recheckReaderItem(openSelection))}>只分析這一場</button>
          <button className="secondary" disabled={analysisBusy} onClick={async () => { await resumeSavedAnalysis(); await baseballScope.refresh(); }}>載入先前分析（不重算）</button>
          <a className="secondary readerDownload" href={READER_DOWNLOAD_PATH} download>下載 Reader v2.1.98</a>
          <details className="details"><summary>Reader更新紀錄（本分頁）</summary><pre>{JSON.stringify(readerTrace.filter(row => row.league === league), null, 2)}</pre></details>
        </div>
        <div className={'providerState ' + (activeBoard.length ? 'ready' : 'missing')}>
          <strong>{openBaseball.loading || baseballScope.loading ? '正在核對盤口…' : activeBoard.length ? '盤口已同步｜已開盤 ' + activeBoard.length + ' 場' : '尚無有效盤口'}</strong>
          <span>{baseballScope.error || openBaseball.error || '列出所有日期已讀到的賽前盤口，依台灣開賽時間排序。'}</span>
        </div>
        {allLeagueRunning && allLeagueRunContainsDate(allLeagueRun, date) && <div className="allLeagueState" aria-live="polite"><div><strong>全部聯盟工作｜已結束 {allLeagueProgress.terminal}/{allLeagueProgress.total}</strong><span>{allLeagueAnalysisOutcomeText(allLeagueProgress)}</span><span>{allLeagueRunning ? allLeagueLivePhase(allLeagueProgress) : '保存的工作結果'}｜{localTime(allLeagueRun?.completedAt || allLeagueRun?.startedAt)}｜不代表 Reader 即時狀態</span><span>目前聯盟：{activeLeague.id}｜盤日 {date}｜{allLeagueStatusLabel(activeLeagueBatchStatus)}</span></div><div className="allLeaguePills">{analysisLeagueIdsForRun(allLeagueRun).map(id => {
          const state = allLeagueStateForDisplay(allLeagueRun?.leagues?.[id]);
          return <span className={`batch-${state.status || 'idle'}`} title={state.message || ''} key={id}>{id} {state.boardDate || '—'}｜{allLeagueStatusLabel(state.status, state)}<LeagueBetBadge summary={leagueBetStatuses[id]?.date === state.boardDate ? leagueBetStatuses[id] : null}/>{id === 'NHL' && state.boardDate && <a href={nhlAnalysisResultHref(state.boardDate, allLeagueRun?.runId || '')}>查看 NHL</a>}{isSoccerAnalysisLeague(id) && state.boardDate && <a href={soccerAnalysisResultHref(id, state.boardDate, allLeagueRun?.runId || '')} onClick={event => { if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); selectSoccer(id, { date: state.boardDate, runId: allLeagueRun?.runId || '' }); }}>查看{id === 'EPL' ? '英超' : '歐冠'}</a>}{state.status === 'preparing' && state.message?.startsWith('等待Reader') && <small>{state.message}</small>}</span>;
        })}</div>{analysisLeagueIdsForRun(allLeagueRun).some(id => ['failed', 'waiting_reader'].includes(allLeagueStateForDisplay(allLeagueRun?.leagues?.[id]).status)) && <div className="allLeagueErrors">{analysisLeagueIdsForRun(allLeagueRun).filter(id => ['failed', 'waiting_reader'].includes(allLeagueStateForDisplay(allLeagueRun?.leagues?.[id]).status)).map(id => <small key={id}>{id} {allLeagueRun.leagues[id].boardDate || '—'}：{allLeagueStateForDisplay(allLeagueRun.leagues[id]).message || '分析失敗'}</small>)}</div>}</div>}
      </section>
      {allLeagueRunning && allLeagueRunContainsDate(allLeagueRun, date) && LEAGUE_IDS.filter(id => allLeagueRun?.leagues?.[id]?.status === 'result_pending').map(id => <div className="noticeBox" role="status" key={`pending-${id}`}>{id}：{allLeagueRun.leagues[id].message || '結果待載入，請切至此聯盟按「載入先前分析（不重算）」。'}</div>)}
      {!analysisEnabled && <LeagueSetupPanel config={activeLeague}/>}

      {analysisEnabled && !activeBoard.length && <section className="emptyBoard"><div>⚾</div><h2>{openBaseball.loading || baseballScope.loading ? '正在讀取盤口' : '目前沒有可核對的賽前盤口'}</h2><p>Reader 讀到新盤口後會自動列出。</p></section>}
      {analysisEnabled && activeBoard.map(item => <GameCard key={`${league}-${item.scopeDate}-${item.game.gamePk}`} item={item} onBet={recordBet} onCancel={cancelBet} onRecheck={recheckReaderItem} recoveryBusy={analysisBusy || readerPolling} getBetState={getBetState} now={clockNow} betsEnabled={bettingEnabled} shadowMode={shadowMode} cloudLedgerState={cloudLedgerActionState} readerAuthority={item.scopeAuthority || liveReaderAuthority} personnelObservation={personnelObservations[`${league}:${item.scopeDate || date}`]}/>) }
      {analysisEnabled && historicalIdentityBoard.length > 0 && <details className="panel historicalIdentityPanel">
        <summary>歷史識別衝突｜{historicalIdentityBoard.length} 場原始分析保留</summary>
        <p>官方最新清單使用另一個場次識別。以下原始分析僅供查閱，不列入今日盤口、影子排名或候選順序，也不能作為目前 Reader 的下注身分。原下注紀錄與 PIT 均保持原樣。</p>
        {historicalIdentityBoard.map(item => <div key={`historical-${league}-${item.game.gamePk}`} data-historical-identity={item.game.gamePk}>
          <div className="noticeBox">原場次 {item.game.gamePk}｜最新官方清單識別 {item.identityConflict.officialGamePk}｜歷史資料，不可建立新下注</div>
          <GameCard item={item} onBet={recordBet} onCancel={cancelBet} getBetState={getBetState} now={clockNow} betsEnabled={false} shadowMode={shadowMode} cloudLedgerState={cloudLedgerActionState} readerAuthority={{ ...liveReaderAuthority, fresh: false }}/>
        </div>)}
      </details>}
    </>}

    {tab === 'ranking' && <section className="panel" ref={rankingPanelRef}><div className="rankingViewTabs" aria-label="影子排名檢視"><button className="active" onClick={() => setTab('ranking')}>全部方向</button><button onClick={() => setTab('betOrder')}>影子候選順序</button></div><div className="panelHead"><h2>全部方向｜分數由高到低</h2><span className="state shadow">模型估計</span></div>
      <div className="rankingMeta">{date}｜盤口時間 {rankingProvenance.latestLineAsOf ? localTime(rankingProvenance.latestLineAsOf) : '—'}</div>
      <details className="rankingDetails rankingSourceDetails"><summary>資料與排序說明</summary>
        <p>依 S 分數、W、R 排序；保留全部已分析方向，不代表推薦。僅比較同一版盤口。</p>
        <small>W：模型估計 EV｜R：保守估計 EV</small>
        <small>Reader覆蓋 {activeBoard.length} 場｜盤口雜湊 {Array.from(new Set(activeBoard.map(item => item.scopeDate + " " + String(item.scopeAuthority?.payloadHash || "").slice(0, 12)))).join("、") || "—"}｜模型 {rankingProvenance.modelVersions.length ? rankingProvenance.modelVersions.join('、') : '—'}</small>
      </details>
      {shadowRanking.length ? shadowRanking.map((entry, index) => {
        const betState = getBetState(entry.item, entry.row);
        const action = evaluateBetAction({ item: entry.item, row: entry.row, now: clockNow, betsEnabled: bettingEnabled, cloudLedgerState: cloudLedgerActionState, latest: betState.latest, cancelled: betState.cancelled, readerAuthority: entry.item.scopeAuthority || liveReaderAuthority, queued: betState.queued });
        const scoreText = entry.score == null ? '—' : entry.score.toFixed(1);
        const warnings = diagnosticWarnings(entry.row);
        const icon = entry.researchPolicy ? '🧪' : scoreIcon(entry.score, entry.qaPassed && entry.qualified);
        return <div className={`rankRow ${entry.researchPolicy ? 'researchOnlyRow' : ''} ${betState.latest ? 'betRecorded' : ''}`} data-rank-key={entry.stableKey} key={entry.stableKey}>
          <b>{entry.researchPolicy ? '研究' : index + 1}</b>
          <strong className={`rankScore ${entry.researchPolicy ? 'researchOnlyScore' : entry.score != null && entry.score >= 8.5 ? 'strongest' : ''}`} title="固定S分數">{icon} {scoreText}</strong>
          <div><span>{localTime(entry.item.game.gameDate)}（台灣）｜{entry.matchup}｜{entry.market}｜{translateTeamText(entry.pick)}｜{waterText(entry.water)}</span><RankingDiagnostics entry={entry} warnings={warnings}/><PersonnelFreshness item={entry.item} observation={personnelObservations[`${league}:${date}`]} now={clockNow} onRecheck={recheckReaderItem} busy={busy || readerPolling || baseballScopeBusy} compact/>{entry.inactiveNotice && <small>{entry.inactiveNotice}</small>}</div>
          <div className="rankActionStack"><button className={`mini ${action.kind === 'cancel' ? 'cancel' : betState.latest ? 'recorded' : action.recordable ? entry.researchPolicy ? 'researchLedger' : 'green' : 'unavailable'}`} disabled={action.disabled} title={action.title} onClick={() => action.kind === 'cancel' ? cancelBet(betState.latest) : recordBet(entry.item, entry.row)}>{researchLedgerActionText(action, entry.researchPolicy)}</button><ReaderRecovery action={action} onRecheck={() => recheckReaderItem(entry.item)} busy={busy || readerPolling || baseballScopeBusy}/>{betState.latest && <BetPriceComparison bet={betState.latest} currentRow={entry.row} game={entry.item.game}/>}</div>
        </div>;
      }) : <div className="emptySmall">目前沒有已完成分析的Reader實際盤方向。</div>}
    </section>}

    {tab === 'betOrder' && <section className="panel" ref={rankingPanelRef}><div className="rankingViewTabs" aria-label="影子排名檢視"><button onClick={() => setTab('ranking')}>全部方向</button><button className="active" onClick={() => setTab('betOrder')}>影子候選順序</button></div><div className="panelHead"><h2>影子候選順序｜7.0分以上・W/R為正</h2><span className="state shadow">依開賽時間｜非推薦</span></div>
      <details className="rankingDetails rankingSourceDetails"><summary>排序說明</summary><p>依開賽時間排列；同場依全場讓分、全場大小、上半讓分、上半大小排序，同市場按分數排序，時間未定排最後。</p><small>候選條件：S ≥ 7.0、W、R 均大於 0｜W：模型估計 EV｜R：保守估計 EV</small></details>
      {shadowBetOrderGames.length ? shadowBetOrderGames.map((group, gameIndex) => <div className="betOrderGame" key={group.key}>
        <div className="betOrderGameHead"><div><span>第 {gameIndex + 1} 場</span><strong>{group.matchup}</strong></div><time>{localTime(group.gameDate)}</time></div>
        {group.entries.map(entry => {
          const betState = getBetState(entry.item, entry.row);
          const action = evaluateBetAction({ item: entry.item, row: entry.row, now: clockNow, betsEnabled: bettingEnabled, cloudLedgerState: cloudLedgerActionState, latest: betState.latest, cancelled: betState.cancelled, readerAuthority: entry.item.scopeAuthority || liveReaderAuthority, queued: betState.queued });
          const scoreText = entry.score.toFixed(1);
          const warnings = diagnosticWarnings(entry.row);
          const icon = scoreIcon(entry.score, entry.qaPassed && entry.qualified);
          return <div className={`rankRow betOrderRow ${betState.latest ? 'betRecorded' : ''}`} data-rank-key={entry.stableKey} key={entry.stableKey}><b>{entry.betOrderIndex}</b><strong className={`rankScore ${entry.score >= 8.5 ? 'strongest' : ''}`} title="固定S分數">{icon} {scoreText}</strong><div><span>{entry.market}｜{translateTeamText(entry.pick)}｜{waterText(entry.water)}</span><RankingDiagnostics entry={entry} warnings={warnings}/><PersonnelFreshness item={entry.item} observation={personnelObservations[`${league}:${date}`]} now={clockNow} onRecheck={recheckReaderItem} busy={busy || readerPolling || baseballScopeBusy} compact/>{entry.inactiveNotice && <small>{entry.inactiveNotice}</small>}</div><div className="rankActionStack"><button className={`mini ${action.kind === 'cancel' ? 'cancel' : betState.latest ? 'recorded' : action.recordable ? 'green' : 'unavailable'}`} disabled={action.disabled} title={action.title} onClick={() => action.kind === 'cancel' ? cancelBet(betState.latest) : recordBet(entry.item, entry.row)}>{action.text}</button><ReaderRecovery action={action} onRecheck={() => recheckReaderItem(entry.item)} busy={busy || readerPolling || baseballScopeBusy}/></div></div>;
        })}
      </div>) : <div className="emptySmall">目前沒有公式分數達 {BET_ORDER_MIN_SCORE.toFixed(1)} 且 W、R 都大於 0 的Reader實際盤方向。</div>}
    </section>}

    {tab === 'bets' && <BetLedgerDashboard bets={bets} cloudLedgerStatus={cloudLedgerStatus} cloudLedgerBusy={cloudLedgerBusy} settlementNotice={settlementNotice} onRetryLedger={probeCloudLedgerRecovery} period={betPeriod} setPeriod={setBetPeriod} selectedLeague={betLeague} setSelectedLeague={setBetLeague} selectedMarket={betMarket} setSelectedMarket={setBetMarket} refreshSettlements={refreshSettlements} onCancel={cancelBet}/>}

    {tab === 'scorePerformance' && <ScorePerformanceDashboard bets={bets} cloudLedgerStatus={cloudLedgerStatus}/>}

    {tab === 'performanceStats' && <BetLedgerDashboard bets={bets} cloudLedgerStatus={cloudLedgerStatus} cloudLedgerBusy={cloudLedgerBusy} settlementNotice={settlementNotice} onRetryLedger={probeCloudLedgerRecovery} period={performancePeriod} setPeriod={setPerformancePeriod} selectedLeague={betLeague} setSelectedLeague={setBetLeague} selectedMarket={betMarket} setSelectedMarket={setBetMarket} refreshSettlements={refreshSettlements} onCancel={cancelBet}/>}

    {tab === 'settings' && <section className="panel"><div className="panelHead"><h2>{activeLeague.label}｜設定</h2><span className={`state ${activeLeague.status}`}>{nbaSelected ? '全場大小分析｜模型驗證中' : activeLeague.statusLabel}</span></div><div className="settingsGrid"><label>每筆實際下注金額<input type="number" value={settings.unitValue} min="100" step="100" onChange={event => setSettings(value => ({ ...value, unitValue: Number(event.target.value) || 10000 }))}/></label></div><div className="settingsNote"><b>模型：{activeLeague.modelFamily}</b><br/>每場正反方向、讓分大小、全場與上半場共用一份PIT凍結聯合比分分布；Tai888只提供待評估的成交盤口與水位，不改寫模型概率。前台固定以S分數為主，W與R是模型估計，不是實際收益率；Tai888差距、外部市場方向與極高EV只作WARNING，不改原始S。全場大分正常保留於分析與候選順序，仍依原有門檻與 QA 判定；資料、合約、比分分布、正反鏡像與逐腿結算等實質QA錯誤仍會BLOCK。此金額只供實際下注帳本紀錄；帳本仍依台灣信用盤逐腿結算與每萬退150規則計算。</div></section>}

    </div>
    {allLeagueRun && !allLeagueRunning && <details className="panel" onToggle={event => setShowSavedRun(event.currentTarget.open)}>
      <summary>上次全部聯盟分析紀錄｜{localTime(allLeagueRun.completedAt || allLeagueRun.startedAt)}</summary>
      {showSavedRun && <AllLeagueProgress run={allLeagueRun} onSelectSoccer={selectSoccer}/>}
    </details>}
  </main>;
}
