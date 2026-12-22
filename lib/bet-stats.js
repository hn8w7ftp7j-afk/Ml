import { parseTaiwanLine } from './markets.js';

export const BET_STATS_VERSION = 'BASEBALL-BET-STATS-2026-09-v1.0.2';

const isSoccerPerformanceBet = bet => ['EPL', 'UCL'].includes(bet?.league)
  && bet?.ledgerSource === 'SOCCER_MANUAL_V1';
const isNativePerformanceBet = bet => isSoccerPerformanceBet(bet)
  || bet?.league === 'NBA' && bet?.ledgerSource === 'NBA_MANUAL_V1';

// Extra views of the existing ledger; never new market identities or tickets.
export const FIRST5_TOTAL_STAT_FILTERS = Object.freeze([
  Object.freeze({ id: 'FIRST5_TOTAL_OVER', label: '上半場大分' }),
  Object.freeze({ id: 'FIRST5_TOTAL_UNDER', label: '上半場小分' }),
]);

export function first5TotalStatDirection(bet) {
  if (String(bet?.market || '').trim() !== '上半大小') return null;
  if (isNativePerformanceBet(bet)) return nativeStatDirection(bet, 'FIRST5');
  const parsed = parseTaiwanLine(bet?.pick);
  if (!parsed.valid || !parsed.isTotal) return null;
  const direction = parsed.isOver ? 'OVER' : 'UNDER';
  // Do not silently put contradictory or unparseable evidence into either side.
  if (bet?.direction != null && String(bet.direction).trim()
    && String(bet.direction).trim().toUpperCase() !== direction) return null;
  if (bet?.slotId && bet.slotId !== `FIRST5_TOTAL_${direction}`) return null;
  return direction;
}

export const FULL_TOTAL_STAT_FILTERS = Object.freeze([
  Object.freeze({ id: 'FULL_TOTAL_OVER', label: '全場大分' }),
  Object.freeze({ id: 'FULL_TOTAL_UNDER', label: '全場小分' }),
]);

export function fullTotalStatDirection(bet) {
  if (String(bet?.market || '').trim() !== '全場大小') return null;
  if (isNativePerformanceBet(bet)) return nativeStatDirection(bet, 'FULL');
  const parsed = parseTaiwanLine(bet?.pick);
  if (!parsed.valid || !parsed.isTotal) return null;
  const direction = parsed.isOver ? 'OVER' : 'UNDER';
  // Do not silently put contradictory or unparseable evidence into either side.
  if (bet?.direction != null && String(bet.direction).trim()
    && String(bet.direction).trim().toUpperCase() !== direction) return null;
  if (bet?.slotId && bet.slotId !== `FULL_TOTAL_${direction}`) return null;
  return direction;
}

function nativeStatDirection(bet, period) {
  const direction = bet?.statDirection;
  return ['OVER', 'UNDER'].includes(direction) && bet.direction === direction
    && bet.slotId === `${period}_TOTAL_${direction}` ? direction : null;
}

export function matchesBetStatMarket(bet, selected = 'ALL') {
  if (selected === 'ALL') return true;
  const spread = RUNLINE_STAT_GROUPS.flatMap(group => group.filters)
    .find(filter => filter.id === selected);
  if (spread) return bet?.market === spread.market && runlineStatRole(bet) === spread.role;
  if (selected === 'FULL_TOTAL_OVER') return fullTotalStatDirection(bet) === 'OVER';
  if (selected === 'FULL_TOTAL_UNDER') return fullTotalStatDirection(bet) === 'UNDER';
  if (selected === 'FIRST5_TOTAL_OVER') return first5TotalStatDirection(bet) === 'OVER';
  if (selected === 'FIRST5_TOTAL_UNDER') return first5TotalStatDirection(bet) === 'UNDER';
  return bet?.market === selected;
}

export function betStatMarketLabel(selected) {
  return selected === 'ALL' ? '全部市場'
    : [...FULL_TOTAL_STAT_FILTERS, ...FIRST5_TOTAL_STAT_FILTERS, ...RUNLINE_STAT_GROUPS.flatMap(group => group.filters)].find(row => row.id === selected)?.label || selected;
}

// Display-only partitions of the original ticket, never new market identities.
export const RUNLINE_STAT_GROUPS = Object.freeze([
  ['FULL', '全場讓分', '全場'],
  ['FIRST5', '上半讓分', '上半場'],
].map(([period, market, label]) => Object.freeze({
  market,
  label,
  filters: Object.freeze([
    ['GIVING', '讓分隊'], ['RECEIVING', '受讓隊'], ['PICKEM', '平手盤'],
  ].map(([role, suffix]) => Object.freeze({
    id: `${period}_RUNLINE_STAT_${role}`, market, role, label: `${label}${suffix}`,
  }))),
})));

export function runlineStatRole(bet) {
  const market = String(bet?.market || '').trim();
  const period = market === '全場讓分' ? 'FULL' : market === '上半讓分' ? 'FIRST5' : null;
  if (!period) return null;
  if (isNativePerformanceBet(bet)) {
    return ['GIVING', 'RECEIVING', 'PICKEM'].includes(bet.statRunlineRole)
      && [`${period}_RUNLINE_HOME`, `${period}_RUNLINE_AWAY`].includes(bet.slotId) ? bet.statRunlineRole : null;
  }
  const parsed = parseTaiwanLine(bet?.pick);
  if (!parsed.valid || parsed.isTotal || (!parsed.isGiving && !parsed.isReceiving)) return null;
  // HOME/AWAY are team identities, not giving/receiving roles.
  if (bet?.slotId && ![`${period}_RUNLINE_HOME`, `${period}_RUNLINE_AWAY`].includes(bet.slotId)) return null;
  if (parsed.legs.every(line => line === 0)) return 'PICKEM';
  return parsed.isGiving ? 'GIVING' : 'RECEIVING';
}

export const BET_PERIODS = [
  { id: 'TODAY', label: '今日' },
  { id: 'YESTERDAY', label: '昨日' },
  { id: 'THIS_WEEK', label: '本週' },
  { id: 'LAST_WEEK', label: '上週' },
  { id: 'THIS_MONTH', label: '本月' },
  { id: 'LAST_MONTH', label: '上月' },
  { id: 'ALL', label: '全部' },
];

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const clean = value => String(value || '').trim();

export function hasUnverifiedFirst5Settlement(bet) {
  // NBA and soccer half-time evidence is checked by each native adapter,
  // never by the baseball five-inning score completeness contract.
  if (isNativePerformanceBet(bet)) return false;
  if (clean(bet?.status).toUpperCase() !== 'SETTLED'
    || !['上半讓分', '上半大小'].includes(clean(bet?.market))) return false;
  const snapshot = bet?.resultSnapshot;
  if (!snapshot || typeof snapshot !== 'object') return false;
  const explicitlyInvalidScore = key => {
    if (!Object.hasOwn(snapshot, key)) return false;
    const value = snapshot[key];
    if ((typeof value !== 'number' && typeof value !== 'string')
      || (typeof value === 'string' && value.trim() === '')) return true;
    return !Number.isSafeInteger(Number(value)) || Number(value) < 0;
  };
  return snapshot.first5Complete === false
    || (clean(snapshot.selectedPeriod).toUpperCase() === 'FIRST5'
      && ['awayFirst5', 'homeFirst5'].some(explicitlyInvalidScore));
}

function taipeiDateParts(value) {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const read = type => Number(parts.find(part => part.type === type)?.value);
  const year = read('year');
  const month = read('month');
  const day = read('day');
  return year && month && day ? { year, month, day } : null;
}

function taipeiDayNumber(value) {
  const parts = taipeiDateParts(value);
  return parts ? Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86400000) : null;
}

function taipeiMonthNumber(value) {
  const parts = taipeiDateParts(value);
  return parts ? parts.year * 12 + parts.month - 1 : null;
}

export function filterBetLedgerByPeriod(values = [], period = 'ALL', now = Date.now()) {
  const bets = Array.isArray(values) ? values : [];
  const selected = clean(period).toUpperCase() || 'ALL';
  if (selected === 'ALL') return bets;
  const today = taipeiDayNumber(now);
  const month = taipeiMonthNumber(now);
  if (today == null || month == null) return [];
  const weekday = new Date(today * 86400000).getUTCDay();
  const thisMonday = today - ((weekday + 6) % 7);
  return bets.filter(bet => {
    const placedDay = taipeiDayNumber(bet?.placedAt);
    const placedMonth = taipeiMonthNumber(bet?.placedAt);
    if (placedDay == null || placedMonth == null) return false;
    if (selected === 'TODAY') return placedDay === today;
    if (selected === 'YESTERDAY') return placedDay === today - 1;
    if (selected === 'THIS_WEEK') return placedDay >= thisMonday && placedDay < thisMonday + 7;
    if (selected === 'LAST_WEEK') return placedDay >= thisMonday - 7 && placedDay < thisMonday;
    if (selected === 'THIS_MONTH') return placedMonth === month;
    if (selected === 'LAST_MONTH') return placedMonth === month - 1;
    return true;
  });
}

function emptySummary(key = 'ALL') {
  return {
    key,
    bets: 0,
    open: 0,
    settled: 0,
    selfReportedSettlements: 0,
    unknownOutcomeSettlements: 0,
    unknownRebateSettlements: 0,
    wins: 0,
    losses: 0,
    pushes: 0,
    halfWins: 0,
    halfLosses: 0,
    voids: 0,
    cancelled: 0,
    manualReview: 0,
    unverifiedSettlements: 0,
    quarantined: 0,
    placedStake: 0,
    totalStake: 0,
    grossPnl: 0,
    rebate: 0,
    netPnl: 0,
    effectiveWinStake: 0,
    effectiveLossStake: 0,
    winRate: null,
    roi: null,
  };
}

function addBet(summary, bet) {
  if (clean(bet?.performanceEligibility).startsWith('EXCLUDED_')) {
    summary.quarantined += 1;
    return;
  }
  const status = clean(bet?.status).toUpperCase();
  if (status === 'CANCELLED') {
    summary.cancelled += 1;
    return;
  }
  summary.bets += 1;
  const stake = Math.max(0, finite(bet?.stake));
  summary.placedStake += stake;
  // Preserve the original ticket while excluding explicitly unsupported results.
  if (hasUnverifiedFirst5Settlement(bet)) {
    summary.unverifiedSettlements += 1;
    return;
  }
  if (status === 'SETTLED') summary.settled += 1;
  else if (status === 'VOID') summary.voids += 1;
  else if (status === 'MANUAL_REVIEW') summary.manualReview += 1;
  else summary.open += 1;

  // A retained result payload does not make an open or reviewed bet settled.
  if (status !== 'SETTLED') return;
  const settlement = bet?.settlement || {};
  // Account declarations contain an inclusive net amount, not a verified
  // payoff breakdown. Keep that amount in actual P&L/ROI without deriving a
  // result, partial fraction or rebate from the sign of the reported money.
  const selfReported = isSoccerPerformanceBet(bet)
    && settlement.source === 'SELF_REPORTED_USER_CONFIRMED';
  if (selfReported) {
    summary.selfReportedSettlements += 1;
    summary.unknownRebateSettlements += 1;
  }
  const outcome = selfReported ? '' : clean(settlement.outcome).toUpperCase();
  if (outcome === 'WIN') summary.wins += 1;
  else if (outcome === 'LOSS') summary.losses += 1;
  else if (outcome === 'PUSH') summary.pushes += 1;
  else if (outcome === 'HALF_WIN') summary.halfWins += 1;
  else if (outcome === 'HALF_LOSS') summary.halfLosses += 1;
  else if (outcome === 'VOID') summary.voids += 1;
  else summary.unknownOutcomeSettlements += 1;

  const winFraction = selfReported ? 0 : Math.max(0, finite(settlement.winFraction));
  const lossFraction = selfReported ? 0 : Math.max(0, finite(settlement.lossFraction));
  summary.totalStake += stake;
  summary.grossPnl += selfReported ? 0 : finite(settlement.grossWin) + finite(settlement.grossLoss);
  summary.rebate += selfReported ? 0 : finite(settlement.rebate);
  summary.netPnl += finite(settlement.netProfit);
  summary.effectiveWinStake += stake * winFraction;
  summary.effectiveLossStake += stake * lossFraction;
}

function finalize(summary) {
  const decided = summary.effectiveWinStake + summary.effectiveLossStake;
  summary.winRate = decided > 0 ? summary.effectiveWinStake / decided : null;
  summary.roi = summary.totalStake > 0 ? summary.netPnl / summary.totalStake : null;
  for (const key of ['placedStake', 'totalStake', 'grossPnl', 'rebate', 'netPnl', 'effectiveWinStake', 'effectiveLossStake']) {
    summary[key] = Math.round(summary[key] * 10000) / 10000;
  }
  return summary;
}

export function summarizeBetLedger(values = []) {
  const bets = Array.isArray(values) ? values : [];
  const overall = emptySummary('ALL');
  const groups = new Map();
  for (const bet of bets) {
    addBet(overall, bet);
    const league = clean(bet?.league).toUpperCase() || 'UNKNOWN';
    const market = clean(bet?.market) || '未分類';
    const key = `${league}|||${market}`;
    if (!groups.has(key)) groups.set(key, emptySummary(key));
    addBet(groups.get(key), bet);
  }
  return {
    version: BET_STATS_VERSION,
    overall: finalize(overall),
    groups: [...groups.values()].map(finalize).sort((left, right) => left.key.localeCompare(right.key, 'zh-Hant')),
  };
}

// The shortcut covers all markets of the selected league. Keep cancelled and
// quarantined rows in the detail list, but never count them as eligible bets.
export function summarizeBetPeriod(leagueHistory, period, now = Date.now()) {
  const rows = filterBetLedgerByPeriod(leagueHistory, period, now);
  const summary = summarizeBetLedger(rows).overall;
  const historyCount = period !== 'ALL' && summary.bets === 0
    ? summarizeBetLedger(leagueHistory).overall.bets : 0;
  return { rows, summary, historyCount };
}
