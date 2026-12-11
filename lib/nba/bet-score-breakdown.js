import { runlineStatRole, summarizeBetLedger } from '../bet-stats.js';
import { isNbaPerformanceBet } from '../performance-ledger-client.js';

// Use only the native server-verified evidence bound to this ticket.
// W and R are already net per 100. Neither the live board nor generic bet.score
// can supply a missing value, including on an old or restored ticket.
export function nbaRecordedAnalysis(bet) {
  const evidence = bet?.analysisEvidence;
  if (bet?.analysisLinkStatus !== 'VERIFIED' || evidence?.status !== 'VERIFIED') return null;
  return {
    score: Number.isFinite(evidence.S) ? evidence.S.toFixed(1) : null,
    weighted: Number.isFinite(evidence.W) ? `${evidence.W.toFixed(2)}%` : '—',
    robust: Number.isFinite(evidence.R) ? `${evidence.R.toFixed(2)}%` : '—',
    model: typeof evidence.modelVersion === 'string' ? evidence.modelVersion : null,
    engine: typeof evidence.engineVersion === 'string' ? evidence.engineVersion : null,
    capturedAt: evidence.capturedAt,
  };
}

function summary(bets) {
  const { overall } = summarizeBetLedger(bets);
  return {
    games: new Set(bets.map(bet => bet.gameId)).size,
    bets: overall.bets, settled: overall.settled, winRate: overall.winRate,
  };
}

// Start with the full filtered ledger, never just its visible page. One game
// can have multiple tickets, even in different S groups. Deduplicate games
// independently for each group and the total.
export function nbaGivingScoreReport(bets) {
  const eligible = bets.filter(bet => isNbaPerformanceBet(bet)
    && bet.marketKey === 'fullRunline' && bet.market === '全場讓分'
    && runlineStatRole(bet) === 'GIVING' && bet.side === bet.lineSide
    && /^nba:espn:game:[1-9]\d{0,14}$/.test(bet.gameId)
    && ['OPEN', 'SETTLED', 'MANUAL_REVIEW'].includes(bet.status)
    && !String(bet.performanceEligibility || '').trim().startsWith('EXCLUDED_'));
  return {
    ...groupScores(eligible, nbaRecordedAnalysis, '未核對'),
    legacyBets: eligible.filter(bet => !bet.analysisLinkStatus && !bet.analysisEvidence && !bet.analysisRevision),
  };
}

// Last same-price pre-registration analysis is historical context only. Never
// copy these values onto a ticket or into the saved-score report.
export function nbaGivingReferenceReport(legacyBets, references) {
  if (references?.size !== legacyBets.length) throw new Error('Incomplete reference count');
  return groupScores(legacyBets, bet => {
    const entry = references.get(bet.id);
    if (entry === null) return null;
    if (!entry || (entry.S !== null && !Number.isFinite(entry.S))) throw new Error('Incomplete reference');
    return { score: entry.S?.toFixed(1) ?? null };
  }, '無同盤');
}

function groupScores(eligible, analysisFor, missingLabel) {
  const groups = new Map(), unscored = [], unverified = [];
  for (const bet of eligible) {
    const saved = analysisFor(bet);
    if (!saved) unverified.push(bet);
    else if (saved.score == null) unscored.push(bet);
    else {
      if (!groups.has(saved.score)) groups.set(saved.score, []);
      groups.get(saved.score).push(bet);
    }
  }
  const rows = [...groups].sort(([a], [b]) => Number(b) - Number(a))
    .map(([label, group]) => ({ label, ...summary(group) }));
  if (unscored.length) rows.push({ label: '未評分', ...summary(unscored) });
  if (unverified.length) rows.push({ label: missingLabel, ...summary(unverified) });
  return {
    total: summary(eligible), rows,
    scoredBets: eligible.length - unscored.length - unverified.length,
    unscored: unscored.length, unmatched: unverified.length,
  };
}
