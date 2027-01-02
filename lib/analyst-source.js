import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from './database-url.js';
import { first5TotalStatDirection, fullTotalStatDirection, hasUnverifiedFirst5Settlement, runlineStatRole } from './bet-stats.js';
import { parseTaiwanContract } from './taiwan-settlement-v9.js';
import { NBA_PERFORMANCE_MARKETS, nbaManualPerformanceBet } from './nba/performance-ledger.js';
import { NBA_FORWARD_VERSION } from './nba/forward-validation.js';
import { NBA_TEAM_LABELS } from './nba/labels.js';
import { parseCreditLine } from './nba/analysis-core/credit-total.js';
import { soccerManualPerformanceBet } from './soccer/performance-ledger.js';
import { SOCCER_FORWARD_VERSION } from './soccer/forward-validation.js';
import { soccerTeamLabel } from './soccer/team-labels.js';

// Read through the same native settlement validators as the performance page.
// Do not reconstruct bets from changing prices, selections or later analyses.
// NBA stores percent points. Baseball W/R are returns per unit stake.
const day = 86400000;
const pct = n => Number.isFinite(n) ? n / 100 : null;
const iso = value => value != null && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;
const direction = b => runlineStatRole(b) || fullTotalStatDirection(b) || first5TotalStatDirection(b);
const baseballId = (league, game, number) => `${league}:${game}:${number || 1}`;
const team = t => NBA_TEAM_LABELS[t?.abbreviation] || t?.name;
const validScore = v => Number.isSafeInteger(v) && v >= 0;
const probability = v => Number.isFinite(v) && v >= 0 && v <= 1;
const baseballLeague = league => ['MLB','KBO','NPB','CPBL'].includes(league);
const check = condition => { if (!condition) throw new Error('INVALID_ANALYST_EVIDENCE'); };
const blanks = {
  line:null, direction:null, water:null, stake:null, netProfit:null, outcome:null,
  awayScore:null, homeScore:null, score:null, weightedEV:null, robustEV:null, qa:null,
  modelVersion:null, settledAt:null, pitEvidenceVerified:false, selected:null,
  brier:null, winProbability:null, winFraction:null, lossFraction:null, selfReported:false,
};

function manual(row) {
  const { payload:p, amendment:a, league } = row;
  check(p?.id === row.id && p.date === row.board_date);
  if (p.status === 'CANCELLED') return [];
  let s = row.settlement;
  if (league !== 'NBA') {
    check(p.league === league && ['epl','ucl'].includes(league));
    // Apply the latest append-only self-report amendment, never a correction
    // to an official settlement. A declared net amount has no inferred score.
    if (s?.source === 'SELF_REPORTED_USER_CONFIRMED' && a) {
      check(['CORRECT','REVOKE'].includes(a.action));
      s = a.action === 'REVOKE' ? null : { ...s, profit:a.profit, settledAt:a.recordedAt };
    }
  } else check(p.league == null || p.league === 'NBA');
  const adapter = league === 'NBA' ? nbaManualPerformanceBet : soccerManualPerformanceBet;
  const b = adapter({ ...p, settlement:s || null, settlementStatus:s ? 'SETTLED' : 'UNVERIFIED' });
  check(b && b.league === league.toUpperCase());
  const saved = b.settlement;
  const ev = league === 'NBA' ? b.analysisEvidence : null;
  return [{
    ...blanks, id:b.id, gameId:b.gameId, league:b.league, source:'BET',
    away:b.away, home:b.home, market:b.market, direction:direction(b), pick:b.pick, line:b.line,
    water:b.water, stake:b.stake, recordedAt:iso(b.placedAt), startTime:iso(b.gameDate),
    status:b.status, settledAt:iso(saved?.settledAt), netProfit:saved?.netProfit ?? null,
    selfReported:saved?.source === 'SELF_REPORTED_USER_CONFIRMED', outcome:saved?.outcome ?? null,
    winFraction:saved?.winFraction ?? null, lossFraction:saved?.lossFraction ?? null,
    awayScore:saved?.scores?.away ?? null, homeScore:saved?.scores?.home ?? null,
    score:ev?.S ?? null, weightedEV:pct(ev?.W), robustEV:pct(ev?.R), modelVersion:ev?.modelVersion ?? null,
    qa:ev ? 'VERIFIED' : b.analysisLinkStatus === 'UNVERIFIED' ? 'UNVERIFIED' : null,
  }];
}

function baseballBet({ payload:b, id, league, game_pk, status }) {
  check(baseballLeague(league) && b?.id === id && b.league === league && b.status === status && String(b.gamePk) === String(game_pk));
  if (['CANCELLED','VOID'].includes(status)) return [];
  const trusted = ['SERVER_VERIFIED_CURRENT_READER','SERVER_VERIFIED_CAPTURED_READER'].includes(b.readerEvidenceStatus)
    && b.pitEvidenceVerified === true && b.pitPredictionStatus === 'IMMUTABLE_PIT_VERIFIED'
    && !b.performanceEligibility?.startsWith('EXCLUDED_');
  const snapshot = b.resultSnapshot;
  const period = b.market?.startsWith('上半') ? 'FIRST5' : 'FULL_GAME';
  const review = !trusted || hasUnverifiedFirst5Settlement(b) || (status === 'SETTLED'
    && (snapshot?.final !== true || snapshot.selectedPeriod !== period || (period === 'FIRST5' && snapshot.first5Complete !== true)));
  const s = !review && status === 'SETTLED' ? b.settlement : null;
  return [{
    ...blanks, id:'baseball:' + id, gameId:baseballId(league,game_pk,b.gameNumber), league, source:'BET',
    away:b.away, home:b.home, market:b.market, direction:direction(b), pick:b.pick,
    line:parseTaiwanContract(b.pick)?.lineText ?? null, water:b.water, stake:b.stake,
    recordedAt:iso(b.placedAt), startTime:iso(b.gameDate), status:review ? 'MANUAL_REVIEW' : status,
    settledAt:iso(s?.settledAt), netProfit:s?.netProfit ?? null, outcome:s?.outcome ?? null,
    winFraction:s?.winFraction ?? null, lossFraction:s?.lossFraction ?? null,
    awayScore:s ? snapshot.selectedAwayRuns : null, homeScore:s ? snapshot.selectedHomeRuns : null,
    score:trusted && b.scoreStatus === 'FORMAL_VALIDATED' ? b.score : null,
    weightedEV:trusted ? b.weightedEV ?? null : null, robustEV:trusted ? b.robustEV ?? null : null,
    qa:trusted ? b.qaStatus ?? null : 'UNVERIFIED', pitEvidenceVerified:trusted,
    modelVersion:trusted ? b.modelVersion ?? null : null,
  }];
}

function baseballAnalysis(r) {
  check(baseballLeague(r.league_id) && r.period === (r.market.startsWith('上半') ? 'FIRST5' : 'FULL_GAME'));
  check(!r.status || r.period === r.selected_period);
  const done = r.status === 'SETTLED';
  return [{
    ...blanks, id:'direction:' + r.direction_result_id, gameId:baseballId(r.league_id,r.external_game_id,r.game_number),
    league:r.league_id, source:'ANALYSIS', away:r.away_team, home:r.home_team,
    market:r.market, pick:r.pick, line:r.line_text, direction:direction({ market:r.market,pick:r.pick,slotId:r.slot_id }),
    water:r.water, stake:r.stake_basis, recordedAt:iso(r.analysis_as_of), startTime:iso(r.game_start),
    status:r.status || 'OPEN', settledAt:done ? iso(r.settled_at) : null, netProfit:done ? r.net_profit : null,
    outcome:done ? r.outcome : null, awayScore:done ? r.away_score : null, homeScore:done ? r.home_score : null,
    score:r.score, weightedEV:r.model_ev, robustEV:r.robust_ev, modelVersion:r.model_version,
    pitEvidenceVerified:true, qa:r.qa_status, selected:r.bet_eligible,
  }];
}

// Only an existing native evaluation may supply a result. Neither a forecast
// nor a later score lookup against an approximate team name can substitute.
const safeReason = value => /^[A-Z0-9_]{1,90}$/.test(value || '') ? value : null;
function nbaAnalysis(r) {
  const e = r.evaluation, g = r.game, key = r.market_key;
  check(g?.league === 'NBA' && r.game_id === g.id && /^nba:espn:game:[1-9]\d*$/.test(g.id));
  const base = { ...blanks, gameId:g.id, league:'NBA', source:'ANALYSIS', away:team(g.away), home:team(g.home),
    startTime:iso(g.startTime), recordedAt:iso(r.captured_at) };
  if (!e) return [{ ...base, id:'pending:' + g.id, market:'賽果核對', pick:'尚無核對結果', status:'OPEN',
    reason:safeReason(Object.keys(r.reasons || {})[0]) || (r.attempted_at ? 'RESULT_PENDING' : 'NO_CHECK'),checkedAt:iso(r.attempted_at) }];
  check(e.status === 'EVALUATED' && e.version === NBA_FORWARD_VERSION && e.gameId === g.id && e.marketKey === key
    && e.observationKey === NBA_FORWARD_VERSION + '|' + g.id + '|' + key && e.observationKey === r.observation_key
    && e.revision === r.revision && e.contractHash === r.contract_hash && iso(e.startTime) === base.startTime
    && iso(e.capturedAt) === base.recordedAt && e.captureBeforeTipoff === true && e.isActualBet === false
    && e.unitStake === 1 && NBA_PERFORMANCE_MARKETS[key] && e.outcomes?.length === 2);
  const q = e.originalQuote, total = key.endsWith('Total'), sides = total ? ['over','under'] : ['away','home'];
  const line = parseCreditLine(q.line,total ? 'total' : 'spread');
  check(line && (total || ['home','away'].includes(q.lineSide)));
  return sides.map(side => {
    const o = e.outcomes.find(v => v.side === side);
    check(o && q[side+'Water'] === o.water && probability(o.predictedWinProbability)
      && o.binaryWinOutcome === Number(o.fraction > 0) && Number.isFinite(o.brier)
      && Math.abs(o.brier - (o.predictedWinProbability - o.binaryWinOutcome) ** 2) < 1e-10);
    const f = o.selection?.frozen === true ? o.selection : null;
    const role = total ? side.toUpperCase() : line.base === 0 ? 'PICKEM' : side === q.lineSide ? 'GIVING' : 'RECEIVING';
    const label = total ? side === 'over' ? '大' : '小' : base[side] + (side === q.lineSide ? '讓' : '受讓');
    return {
      ...base, id:e.observationKey + '|' + side, market:NBA_PERFORMANCE_MARKETS[key], direction:role,
      pick:label + q.line, line:q.line, water:o.water, stake:1, netProfit:o.unitProfit, status:'SETTLED',
      outcome:({ PARTIAL_WIN:'HALF_WIN', PARTIAL_LOSS:'HALF_LOSS' })[o.result] || o.result,
      awayScore:e.scores.away, homeScore:e.scores.home, modelVersion:e.modelVersion, settledAt:iso(e.evaluatedAt),
      score:f?.S ?? null, weightedEV:pct(f?.W), robustEV:pct(f?.R), selected:f?.selected ?? null,
      winProbability:o.predictedWinProbability, brier:o.brier,
    };
  });
}

function soccerAnalysis(r) {
  const e = r.evaluation, g = r.game;
  check(['epl','ucl'].includes(r.league) && g?.league === r.league && r.game_id === g.id && new RegExp('^soccer:' + r.league + ':\\d+$').test(g.id));
  const base = { ...blanks, id:'soccer-forward:' + r.capture_id, gameId:g.id, league:r.league.toUpperCase(),
    source:'ANALYSIS', away:soccerTeamLabel(g.away), home:soccerTeamLabel(g.home),
    startTime:iso(g.startTime), recordedAt:iso(r.captured_at), market:r.period === 'REGULATION_HT' ? '上半勝和負' : '全場勝和負' };
  if (!e || r.conflict) return [{ ...base, status:r.conflict ? 'MANUAL_REVIEW' : 'OPEN',
    pick:r.conflict ? '賽果矛盾' : '尚無核對結果', checkedAt:iso(r.checked_at),
    reason:r.conflict ? 'CONFLICT' : safeReason(r.reason) || (r.checked_at ? 'RESULT_PENDING' : 'NO_CHECK') }];
  check(e.status === 'EVALUATED' && e.version === SOCCER_FORWARD_VERSION && e.league === r.league
    && e.gameId === g.id && e.period === r.period && e.captureId === r.capture_id && e.revision === r.analysis_revision
    && String(e.captureSequence) === String(r.capture_sequence) && e.variant === 'BASELINE' && e.modelHash === r.model_hash && iso(e.startTime) === base.startTime
    && iso(e.capturedAt) === base.recordedAt);
  const { home, away } = e.actualScore, actual = home === away ? 'draw' : home > away ? 'home' : 'away';
  const p = e.probabilities, keys = ['away','draw','home'];
  check(keys.every(k => probability(p?.[k])) && Math.abs(p.away + p.draw + p.home - 1) <= 1e-8
    && e.actualOutcome === actual && Number.isFinite(e.brier)
    && Math.abs(e.brier - keys.reduce((n,k) => n + (p[k] - Number(k === actual)) ** 2, 0)) <= 1e-8);
  return [{ ...base, status:'SETTLED', awayScore:away, homeScore:home, modelVersion:e.modelVersion,
    settledAt:iso(e.evaluatedAt), brier:e.brier, predictedAway:p.away, predictedDraw:p.draw, predictedHome:p.home,
    pick:'客勝／和／主勝 ' + keys.map(k => (p[k] * 100).toFixed(1) + '%').join('／') }];
}

// Keep each domain independently recoverable. Select narrow immutable receipt
// columns, never the full saved distributions or source documents. No DDL,
// public SQL input or writes. LIMIT always includes a lookahead record.
const readers = [
  ['NBA 帳本', manual, 2000, `
    SELECT r.id, r.board_date, 'NBA' AS league, r.payload - 'note' AS payload, s.payload - 'sources' AS settlement
    FROM nba_manual_bet_records_v1 r LEFT JOIN nba_manual_bet_settlements_v1 s ON s.record_id=r.id
    WHERE (r.recorded_at >= $1::timestamptz OR s.settled_at >= $1::timestamptz)
    ORDER BY r.recorded_at DESC, r.id LIMIT $2`],
  ['足球帳本', manual, 1000, `
    SELECT r.id,r.league,r.board_date::text,
      CASE WHEN s.payload IS NULL OR s.payload->>'source'='SELF_REPORTED_USER_CONFIRMED'
        THEN r.payload - 'sourceQuote' ELSE r.payload END AS payload,s.payload AS settlement,a.payload AS amendment
    FROM sports_soccer_manual_records_v1 r
    LEFT JOIN sports_soccer_settlement_events_v1 s ON s.record_id=r.id AND s.event_type='SETTLEMENT'
    LEFT JOIN LATERAL (SELECT payload FROM sports_soccer_account_settlement_amendments_v1
      WHERE record_id=r.id ORDER BY revision DESC LIMIT 1) a ON true
    WHERE r.recorded_at >= $1::timestamptz OR s.created_at >= $1::timestamptz OR a.payload IS NOT NULL
    ORDER BY r.recorded_at DESC,r.id LIMIT $2`],
  ['棒球帳本', baseballBet, 2500, `
    SELECT id, league, game_pk, status, payload - ARRAY['pitPrediction','settlementCorrections',
      'featureObservedAts','closingContractSnapshot','dataQualityReceipt'] AS payload
    FROM baseball_private_bets_v2 WHERE placed_at >= $1::timestamptz OR updated_at >= $1::timestamptz
    ORDER BY placed_at DESC,id LIMIT $2`],
  ['棒球方向', baseballAnalysis, 10000, `
    WITH latest AS (
      SELECT DISTINCT ON (league_id,external_game_id,game_number,slot_id)
        direction_result_id,league_id,external_game_id,game_number,away_team,home_team,game_start,analysis_as_of,
        market,slot_id,period,pick,line_text,water::float8,stake_basis::float8,score::float8,qa_status,
        model_ev::float8,robust_ev::float8,model_version,bet_eligible
      FROM baseball_analysis_direction_results
      WHERE game_start >= $1::timestamptz AND status='CALCULATED' AND analysis_as_of < game_start
      ORDER BY league_id,external_game_id,game_number,slot_id,analysis_as_of DESC,created_at DESC,direction_result_id DESC
    )
    SELECT d.*, s.status,s.settled_at,s.outcome,s.selected_period,s.net_profit::float8,
        s.selected_home_runs::float8 AS home_score,s.selected_away_runs::float8 AS away_score
    FROM latest d LEFT JOIN LATERAL (
      SELECT * FROM baseball_analysis_direction_settlements s WHERE s.direction_result_id=d.direction_result_id
      ORDER BY s.settled_at DESC,s.created_at DESC,s.settlement_id DESC LIMIT 1
    ) s ON true ORDER BY d.game_start DESC,d.direction_result_id LIMIT $2`],
  ['NBA 前瞻', nbaAnalysis, 2000, `
    WITH receipts AS (
      SELECT DISTINCT ON (game_id) game_id,revision FROM nba_analysis_forward_v1
      WHERE board_date >= ($1::timestamptz AT TIME ZONE 'Asia/Taipei')::date::text
      ORDER BY game_id,captured_at DESC,revision DESC
    )
    SELECT c.game_id,c.revision,c.captured_at,c.payload->'game' AS game,
      b.attempted_at,b.reasons,e.market_key,e.observation_key,e.contract_hash,e.payload - 'sources' AS evaluation
    FROM receipts r LEFT JOIN nba_forward_evaluations_v1 e ON e.game_id=r.game_id
    JOIN nba_analysis_forward_v1 c ON c.revision=COALESCE(e.revision,r.revision) AND c.game_id=r.game_id
    LEFT JOIN LATERAL (SELECT attempted_at, payload->'reasons' AS reasons FROM nba_forward_attempts_v1
      WHERE game_id=c.game_id ORDER BY attempted_at DESC LIMIT 1) b ON e.game_id IS NULL
    ORDER BY c.captured_at DESC,c.revision,e.market_key LIMIT $2`],
  ['足球前瞻', soccerAnalysis, 1000, `
    WITH chosen AS (
      SELECT DISTINCT ON (league,game_id,period,model_hash)
        capture_id,capture_sequence,league,game_id,period,model_hash,analysis_revision,captured_at
      FROM sports_soccer_forward_captures_v1
      WHERE board_date >= ($1::timestamptz AT TIME ZONE 'Asia/Taipei')::date
        AND variant='BASELINE' AND protocol_version=$3
      ORDER BY league,game_id,period,model_hash,capture_sequence,analysis_revision
    )
    SELECT c.*,a.payload#>'{evidence,game}' AS game,
      h.evaluation, h.conflict, k.checked_at,k.reason FROM chosen c
    JOIN sports_soccer_analysis_v1 a ON a.league=c.league AND a.game_id=c.game_id AND a.analysis_hash=c.analysis_revision
    LEFT JOIN LATERAL (
      -- A source content hash can change on ESPN even if the score is
      -- unchanged. Match the native forward report's conflict definition.
      WITH history AS MATERIALIZED (
        SELECT checked_at, check_id, (payload->'evaluation') - ARRAY['marketReturnValidation','modelDescriptor'] AS e
        FROM sports_soccer_forward_result_checks_v1
        WHERE capture_id=c.capture_id AND payload->>'status'='EVALUATED'
      )
      SELECT (array_agg(e ORDER BY checked_at,check_id))[1] AS evaluation,
        count(DISTINCT (e->'actualScore',e->'actualOutcome',e->'revision',e->'modelHash')) > 1 AS conflict
      FROM history
    ) h ON true
    LEFT JOIN LATERAL (SELECT checked_at,payload->>'reason' AS reason FROM sports_soccer_forward_result_checks_v1
      WHERE capture_id=c.capture_id ORDER BY checked_at DESC,check_id DESC LIMIT 1) k ON h.evaluation IS NULL
    ORDER BY c.captured_at DESC,c.capture_id LIMIT $2`, SOCCER_FORWARD_VERSION],
];

export async function loadAnalystSource({ now = Date.now(), days = 30, db = null } = {}) {
  check(Number.isFinite(now) && Number.isInteger(days) && days > 0 && days <= 90);
  if (!db) {
    const url = durableDatabaseUrl();
    if (!url) return { rows:[], issues:['尚未設定永久資料庫'] };
    const client = neon(url);
    const signal = AbortSignal.timeout(15000);
    db = { query:async (text,args) => {
      const [,records] = await client.transaction([
        client.query("SELECT set_config('statement_timeout','12000',true)"),
        client.query(text,args),
      ], { readOnly:true, fetchOptions:{ signal,cache:'no-store' } });
      return records;
    } };
  }
  const since = now - days * day;
  const streams = await Promise.all(readers.map(async ([name, convert, limit, sql, version]) => {
    const rows = [], issues = [];
    let records;
    try {
      records = await db.query(sql, [new Date(since).toISOString(), limit + 1, ...(version ? [version] : [])]);
      check(Array.isArray(records));
    } catch {
      return { rows, issues:[name + '讀取失敗'] };
    }
    if (records.length > limit) issues.push(name + '超出讀取上限，僅顯示最近 ' + limit + ' 筆');
    let invalid = 0;
    for (const raw of records.slice(0,limit)) {
      try {
        const items = convert(raw);
        for (const r of items) {
          check(r.id && r.gameId && r.away && r.home && r.away !== r.home && r.recordedAt &&
            ['OPEN','SETTLED','MANUAL_REVIEW'].includes(r.status));
          if (r.source === 'ANALYSIS') check(Date.parse(r.recordedAt) < Date.parse(r.startTime));
          if (r.source === 'BET') check(r.stake > 0 && Number.isFinite(r.stake) && Number.isFinite(r.water));
          if (r.status === 'SETTLED') {
            check(r.settledAt && (!r.startTime || Date.parse(r.settledAt) >= Date.parse(r.startTime)));
            if (r.source === 'BET' || r.stake != null) check(Number.isFinite(r.netProfit));
            if (!r.selfReported) check(validScore(r.awayScore) && validScore(r.homeScore));
          }
        }
        rows.push(...items.filter(r => Date.parse(r.settledAt || r.startTime || r.recordedAt) >= since));
      } catch { invalid++; }
    }
    if (invalid) issues.push(name + '有 ' + invalid + ' 筆識別、時間或結果證據待核對，已排除');
    return { rows, issues };
  }));
  return { rows:streams.flatMap(s => s.rows), issues:streams.flatMap(s => s.issues) };
}
