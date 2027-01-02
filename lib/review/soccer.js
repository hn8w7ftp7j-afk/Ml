// Retrospective, unit-stake review only. No analysis, record or bet is required.
// The journal's original markets are authoritative. Display-only retrospective
// period interpretations must never be used to calculate a return.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { cached } from './paired.js';
import { soccerMarket } from '../../reader/soccer-parser.js';
import { sanitizeTai888PageUrl } from '../../reader/parser.js';
import { compactSoccerMarketHistoryRow } from '../soccer/market-history-row.js';
import { soccerJournalHash } from '../soccer/journal.js';
import { fetchSoccerSchedule } from '../soccer/data.js';
import { matchSoccerReaderGames, soccerReaderScheduleCandidates } from '../soccer/reader.js';
import { createVerifiedSoccerScheduleIdentityEvidence } from '../soccer/reader-identity-proof.js';
import { loadSoccerReaderPeriodDeviceAuthorizations } from '../soccer/reader-period-device-registry.js';
import { buildSoccerMarketDirections } from '../soccer/market-directions.js';
import { fetchSoccerSettlementResult } from '../soccer/settlement-result.js';
import { soccerVerifiedSettlementContract } from '../soccer/settlement-contract.js';
import { settleSoccerManualRecord } from '../soccer/manual-settlement.js';

const receipts = new WeakMap();
const sides = { HANDICAP: ['away', 'home'], TOTAL: ['over', 'under'], MONEYLINE: ['away', 'draw', 'home'] };
const parser = { HANDICAP: 'runline', TOTAL: 'total', MONEYLINE: 'moneyline' };
const marketName = (period, kind) => (period === 'FT' ? '全場' : period === 'HT' ? '上半' : '原始時段未確認')
  + ({ HANDICAP: '讓分', TOTAL: '大小', MONEYLINE: '勝平負' }[kind] || '未辨識盤口');
const unverified = reason => ({ status: 'UNVERIFIED', reason });
const stamp = value => Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const digest = row => soccerJournalHash([row.league, row.boardDate, row.gameKey, row.observationId,
  row.observedAt, row.receivedAt, row.persistedAt, row.rawGame]);

export function soccerReviewRow(db) {
  const row = compactSoccerMarketHistoryRow(db);
  const p = db.payload, game = row.rawGame;
  const issue = row.integrity.issues.find(value => value !== 'PERIOD_UNKNOWN' && !/^MARKET_\d+_INVALID$/.test(value));
  const originals = Array.isArray(p?.games) ? p.games.filter(g => g?.boardDate === row.boardDate
    && [g.boardTime, g.awayKey || g.awayCode, g.homeKey || g.homeCode].join('|') === row.gameKey) : [];
  const page = sanitizeTai888PageUrl(p?.pageUrl);
  if (issue || !['EPL', 'UCL'].includes(row.league) || p?.provider !== 'TAI888_READER' || p.executable !== false
    || !page || page !== p.pageUrl || new URL(page).hostname !== p.sourceHost || new URL(page).port || p.parseIssues?.length
    || originals.length !== 1 || !isDeepStrictEqual(originals[0], game)
    || game.markets.some(m => !m || m.serverObservation || m.periodResolution)) {
    row.integrity = { ok: false, issues: [issue || 'SOCCER_ORIGINAL_OBSERVATION_INVALID'] };
    return row;
  }
  // Never attach account, URL, device, or binding data to a serializable view.
  receipts.set(row, { digest: digest(row), league: row.league, games: [game],
    observationId: row.observationId, revision: row.observationId, observedAt: stamp(row.observedAt),
    firstFetchedAt: stamp(db.content_first_fetched_at ?? row.receivedAt),
    receivedAt: stamp(row.receivedAt), persistedAt: stamp(row.persistedAt),
    sourceHost: p.sourceHost, pageUrl: p.pageUrl,
    deviceHash: typeof p.deviceId === 'string' && p.deviceId ? createHash('sha256').update(p.deviceId).digest('hex') : null });
  return row;
}

export async function prepareSoccerRows(rows, { now = Date.now(), query } = {}) {
  await Promise.all(['epl', 'ucl'].map(async league => {
    const captures = rows.map(row => receipts.get(row)).filter(c => c?.league === league.toUpperCase()
      && c.deviceHash && c.games[0].markets.some(m => m.period === 'UNKNOWN'));
    if (!captures.length) return;
    const { authorizations } = await loadSoccerReaderPeriodDeviceAuthorizations(league, captures.map(c => c.deviceHash), { now, query });
    for (const c of captures) c.periodBindingAuthorization = authorizations.find(a => a.deviceHash === c.deviceHash
      && a.sourceHost === c.sourceHost && a.league === league && [c.observedAt, c.receivedAt, c.persistedAt]
        .every(t => Date.parse(t) >= Date.parse(a.registeredAt)));
  }));
  return rows;
}

export async function resolve(row, { now = Date.now(), cache = new Map(), fetchImpl, timeoutMs = 5000 } = {}) {
  const c = receipts.get(row);
  const base = { league: row.league, boardDate: row.boardDate, gameKey: row.gameKey,
    gameId: null, startTime: null, label: row.gameLabel, source: 'ESPN' };
  if (!c || c.digest !== digest(row)) return { ...base, ...unverified(!c && row.integrity?.issues[0] || 'SOCCER_RECEIPT_INVALID') };
  const league = row.league.toLowerCase(), date = row.boardDate;
  const options = { now: () => now, fetchImpl, timeoutMs, windowDays: 1 };
  const board = await cached({ cache }, `soccer:schedule:${league}:${date}`, () => fetchSoccerSchedule(league, date, options));
  if (!board.ok) return { ...base, ...unverified(board.code || 'SOCCER_SCHEDULE_UNAVAILABLE') };
  const [matched] = matchSoccerReaderGames(c, board.games, now);
  const game = board.games.find(g => g.id === matched.officialGameId);
  if (!game || !soccerReaderScheduleCandidates(board, game)) return { ...base,
    ...unverified(game ? 'SOCCER_SCHEDULE_SCOPE_UNVERIFIED' : `SOCCER_GAME_${matched.matchStatus}`) };
  const identity = { league, date, gameId: game.id, startTime: game.startTime,
    teamIds: { home: game.home.id, away: game.away.id } };
  const meta = { ...base, gameId: game.id, startTime: game.startTime, teamIds: identity.teamIds };
  if (game.status !== 'final') return { ...meta, status: ['live', 'scheduled'].includes(game.status) ? 'PENDING' : 'UNVERIFIED',
    reason: `SOCCER_${game.status.toUpperCase()}` };
  const result = await cached({ cache }, `review:${game.id}:${date}:${game.startTime}`, () => fetchSoccerSettlementResult(identity, options));
  if (!result.ok) return { ...meta, ...unverified(result.reason) };
  const proof = createVerifiedSoccerScheduleIdentityEvidence(board, game, game.source, now,
    { summarySource: result.sources[0], matchedGames: [matched] });
  if (!proof) return { ...meta, ...unverified('SOCCER_GAME_IDENTITY_UNVERIFIED') };
  const halfConflict = game.halfTime && result.halfTime
    && ['home', 'away'].some(side => game.halfTime[side] !== result.halfTime[side]);
  const evidence = { ...meta, status: 'FINAL', source: 'ESPN summary + scoreboard',
    teamNames: { home: game.home.name, away: game.away.name }, identityHash: proof.contentHash,
    scheduleHash: board.source.contentHash, result, halfConflict: Boolean(halfConflict),
    full: [result.fullTime.away, result.fullTime.home],
    half: result.halfTime && !halfConflict ? [result.halfTime.away, result.halfTime.home] : null };
  return { ...evidence, evidenceHash: soccerJournalHash(evidence) };
}

function matchEvidence(row, c, review) {
  if (!c || c.digest !== digest(row)) return { error: !c && row.integrity?.issues[0] || 'SOCCER_RECEIPT_INVALID' };
  const kickoff = Date.parse(`${row.boardDate}T${row.rawGame.boardTime}:00+08:00`);
  const [observed, first, received, persisted] = [c.observedAt, c.firstFetchedAt, c.receivedAt, c.persistedAt].map(Date.parse);
  if (![observed, first, received, persisted, kickoff].every(Number.isFinite) || first > received
    || received > persisted || observed > persisted) return { error: 'SOCCER_RECEIPT_TIME_UNVERIFIED' };
  if (persisted >= kickoff) return { error: 'SOCCER_NOT_PREGAME' };
  if (!review || review.status !== 'FINAL') return {};
  const { gameId, gameKey, boardDate: date, startTime, result, teamNames, teamIds } = review;
  const league = row.league.toLowerCase();
  const now = Date.parse(result?.observedAt);
  if (gameKey !== row.gameKey || review.league !== row.league || date !== row.boardDate
    || Date.parse(startTime) !== kickoff || !(now > kickoff) || result?.gameId !== gameId
    || result.league !== league || result.date !== date || result.startTime !== startTime
    || result.ok !== true || result.verified !== true || result.status !== 'NORMAL_FINAL_CROSSCHECKED'
    || !['home', 'away'].every(side => teamNames?.[side] && teamIds?.[side] && result.teamIds?.[side] === teamIds[side]))
    return { error: 'SOCCER_RESULT_IDENTITY_MISMATCH' };
  const { evidenceHash, ...evidence } = review;
  if (soccerJournalHash(evidence) !== evidenceHash) return { error: 'SOCCER_RESULT_HASH_MISMATCH' };
  const game = { league, date, id: gameId, startTime, status: 'final', home: { name: teamNames.home }, away: { name: teamNames.away } };
  const [matched] = matchSoccerReaderGames(c, [game], now);
  if (matched.matchStatus !== 'MATCHED') return { error: 'SOCCER_RESULT_IDENTITY_MISMATCH' };
  const quotes = buildSoccerMarketDirections({ matchedGames: [matched], reader: c, game, now }).flatMap(d => d.quotes);
  return { matched, quotes, now };
}

function gradeSide(m, side, review, verified) {
  const { result, gameId, boardDate: date, teamIds, startTime } = review;
  const league = result.league;
  const { period, kind, line } = m;
  const scores = period === 'HT' ? result.halfTime : result.fullTime;
  if (period === 'HT' && review.halfConflict) return unverified('SOCCER_HALF_TIME_CONFLICT');
  if (scores?.period !== `REGULATION_${period}` || !['home', 'away'].every(key => Number.isSafeInteger(scores[key]) && scores[key] >= 0))
    return unverified(period === 'HT' && result.halfTimeMissingReason || 'SOCCER_PERIOD_SCORE_UNVERIFIED');
  const score = `${scores.away}：${scores.home}`;
  if (kind === 'MONEYLINE') {
    const winner = scores.home === scores.away ? 'draw' : scores.home > scores.away ? 'home' : 'away';
    // No verified 1X2 account payout contract. A result is observable, ROI is not.
    return { status: 'REVIEWED', score, outcome: winner === side ? 'WIN' : 'LOSS', reason: 'SOCCER_1X2_PAYOUT_UNVERIFIED' };
  }
  const quote = verified.quotes.find(q => q.period === period && q.kind === kind && q.side === side && q.line === line
    && q.lineSide === (m.lineSide ?? null) && q.water === m[side + 'Water'] && isDeepStrictEqual(q.rawRows, m.rawRows));
  if (!quote) return unverified('SOCCER_QUOTE_UNVERIFIED');
  const record = { league, date, gameId, startTime, teamIds, status: 'OPEN', stake: 1, kind, period, line, side,
    lineSide: quote.lineSide, water: quote.water, quoteKey: quote.key, sourceQuote: quote };
  const check = settleSoccerManualRecord(record, result, soccerVerifiedSettlementContract(record), verified.now);
  if (check.status !== 'SETTLED' || !Number.isFinite(check.profit)) return { ...unverified(check.reason || 'SOCCER_PAYOFF_UNVERIFIED'), score };
  return { status: 'REVIEWED', outcome: check.outcome, net: check.profit, score };
}

export function grade(row, review) {
  const verified = matchEvidence(row, receipts.get(row), review);
  const raw = row.rawGame, markets = verified.matched?.markets ?? (Array.isArray(raw?.markets) ? raw.markets : []);
  const output = [];
  for (const m of markets) {
    const { kind, period, line = null } = m || {};
    const market = marketName(period, kind);
    const parsed = soccerMarket(parser[kind], m?.rawRows);
    const proof = m?.periodEvidence;
    const evidence = globalThis.Tai888LeagueRegistry.soccerPeriodEvidence({ sectionTitle: proof?.sectionTitle,
      headers: proof?.tableHeaders, marketHeader: proof?.marketHeader, truncated: proof?.truncated });
    let issue = verified.error;
    if (!parsed || Object.keys(parsed).some(key => !isDeepStrictEqual(parsed[key], m[key]))) issue ||= 'SOCCER_QUOTE_INVALID';
    if (raw.marketStatus === 'locked' || raw.periodStates?.[period] === 'locked') issue ||= 'SOCCER_MARKET_LOCKED';
    if (!['FT', 'HT'].includes(period) || (!m?.periodResolution && (evidence.status !== 'EXPLICIT' || period !== evidence.period)))
      issue ||= 'SOCCER_PERIOD_UNVERIFIED';
    for (const side of (Object.hasOwn(sides, kind) ? sides[kind] : [null])) {
      const water = m?.[side + 'Water'];
      const pick = kind === 'TOTAL' ? `${side === 'over' ? '大' : '小'}${line ?? ''}` : side === 'draw' ? '和局'
        : side ? (side === 'home' ? '主隊' : '客隊') + (kind === 'MONEYLINE' ? '勝' : (side === m.lineSide ? '讓' : '受讓') + (line ?? '')) : null;
      const status = issue ? unverified(issue) : review?.status === 'FINAL' ? gradeSide(m, side, review, verified)
        : { status: review?.status === 'UNVERIFIED' ? 'UNVERIFIED' : 'PENDING', reason: review?.reason || 'SOCCER_RESULT_PENDING' };
      output.push({ market, pick, line, water: Number.isFinite(water) && water > 0 ? water : null, side, ...status });
    }
  }
  for (const period of ['FT', 'HT']) for (const kind of ['HANDICAP', 'TOTAL', 'MONEYLINE']) {
    if (period === 'HT' && kind === 'MONEYLINE' || markets.some(m => m?.kind === kind && m.period === period)) continue;
    const locked = raw?.periodStates?.[period] === 'locked' || raw?.marketStatus === 'locked';
    output.push({ market: marketName(period, kind), pick: null, side: null, line: null, water: null,
      ...unverified(verified.error || (locked ? 'SOCCER_MARKET_LOCKED' : 'SOCCER_MARKET_NOT_CAPTURED')) });
  }
  return output;
}
