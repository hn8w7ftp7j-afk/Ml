// Reader POSTs already persist immutable NHL boards (including the unparsed
// columns) in sports_nhl_snapshots_v1. Do not depend on ANALYSIS or bet rows.
import { validateNhlCapture } from '../nhl/reader.js';
import { nhlContentHash } from '../nhl/context.js';
import { fetchNhlGame, fetchNhlSchedule, NHL_SOURCES } from '../nhl/data.js';
import { validateNhlIdentity, validNhlDate } from '../nhl/identity.js';
import { validateNhlLinkedPath } from '../nhl/settlement.js';
import { settleTaiwanContract } from '../taiwan-settlement-v9.js';
import { cached } from './paired.js';

const teams = ['away', 'home'];
const observations = new WeakMap();
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const evidenceDigest = ({ evidenceHash, ...evidence }) => nhlContentHash(ordered(evidence));
const validHash = value => /^[a-f0-9]{64}$/.test(value || '');
const epoch = value => value instanceof Date ? value.getTime() : Date.parse(value);
const iso = value => Number.isFinite(epoch(value)) ? new Date(epoch(value)).toISOString() : null;
const boardStart = row => Date.parse(`${row.boardDate}T${row.boardTime}:00+08:00`);
const gameKey = game => [game.boardTime, game.awayAbbrev, game.homeAbbrev].join('|');
const gap = (market, reason, status = 'NOT_CAPTURED') => ({ market, status, reason, directions: [] });

function marketsFor(game) {
  const { fullRunline: spread, fullTotal: total } = game.parsedMarkets;
  const raw = game.rawMarketEvidence;
  const parity = label => /^[單单][雙双]$/.test(label);
  const rows = [];
  const capture = (market, evidence, read) => {
    if (!evidence?.rawRows.some(Boolean)) return rows.push(gap(market, 'NHL_QUOTE_NOT_CAPTURED'));
    const directions = read(evidence);
    if (!directions || directions.length !== 2 || directions.some(d => !Number.isFinite(d.water) || d.water < 0.01 || d.water > 3))
      return rows.push(gap(market, 'NHL_QUOTE_UNPARSED', 'INVALID'));
    const locked = game.marketStatus === 'locked';
    rows.push({ market, status: locked ? 'LOCKED' : 'AVAILABLE', directions, ...(locked ? { reason: 'NHL_LOCKED' } : {}) });
  };
  capture('全場讓分', raw.find(v => v.key === 'runline'), evidence =>
    /^(?:全[場场])?[讓让][球分]$/.test(evidence.label) && spread && !evidence.rawRows.some(v => /[大小單单雙双]/.test(v))
      ? teams.map(side => ({ side, pick: game[side + 'Abbrev'] + (spread.lineSide === side ? '讓' : '受讓') + spread.line,
        line: spread.line, water: spread[side + 'Water'] })) : null);
  capture('全場大小', raw.find(v => v.key === 'total'), evidence =>
    /^(?:全[場场])?大小[盤盘分]?$/.test(evidence.label) && total
      ? ['over', 'under'].map(side => ({ side, pick: (side === 'over' ? '大' : '小') + total.line,
        line: total.line, water: total[side + 'Water'] })) : null);
  // The normalizer orders moneyline by away/home. Parity, like totals, must
  // instead use explicit labels; a pair of prices does not prove direction.
  capture('全場獨贏', raw.find(v => v.key === 'moneyline'), evidence =>
    /^[獨独][贏赢]$/.test(evidence.label) && evidence.rawRows.every(v => /^[0-3]\.\d{2,3}$/.test(v))
      ? teams.map((side, i) => ({ side, pick: game[side + 'Abbrev'] + '獨贏', line: null, water: Number(evidence.rawRows[i]) })) : null);
  const parityColumns = raw.filter(v => parity(v.label));
  if (parityColumns.length > 1) rows.push(gap('全場單雙', 'NHL_PARITY_AMBIGUOUS', 'INVALID'));
  else capture('全場單雙', parityColumns[0], evidence => {
    const pair = evidence.rawRows.map(v => v.match(/^([單单雙双])\s*([0-3]\.\d{2,3})$/));
    if (pair.some(v => !v)) return null;
    const sides = pair.map(match => /[單单]/.test(match[1]) ? 'odd' : 'even');
    return sides[0] === sides[1] ? null : sides.map((side, i) => ({ side, pick: side === 'odd' ? '單' : '雙',
      line: null, water: Number(pair[i][2]) }));
  });
  raw.forEach((column, index) => {
    if (column.rawRows.some(Boolean) && !['runline', 'total', 'moneyline'].includes(column.key) && !parity(column.label))
      rows.push(gap(`未辨識盤口 ${index + 1}`, 'NHL_UNKNOWN_MARKET', 'INVALID'));
  });
  return rows;
}

export function expandNhl({ payload, revision, record_key, observed_at, created_at }) {
  const observedAt = iso(observed_at);
  const persistedAt = iso(created_at);
  const base = { league: 'NHL', boardDate: record_key, observedAt, persistedAt, recordId: revision,
    recordKind: 'READER_OBSERVATION', sourceTable: 'sports_nhl_snapshots_v1', sourceStream: 'READER',
    sourceHash: validHash(payload?.sourceHash) ? payload.sourceHash : null };
  const unavailable = issues => [{ ...base, gameKey: 'UNASSIGNED', gameLabel: 'NHL 原盤無法配對',
    integrity: { ok: false, issues }, markets: [gap('未辨識盤口', issues[0], 'INVALID')] }];
  // Replay validation at the saved observation time. Current age is not a
  // rejection criterion for history. Both times are checked before grading.
  const checked = validateNhlCapture(payload, { now: epoch(observed_at) });
  if (!checked.ok) return unavailable(checked.errors);
  const capture = checked.payload;
  // Reconstruct the original insertion order, since JSONB reorders keys.
  if (revision !== nhlContentHash({ ...capture, deviceId: payload.deviceId })
    || capture.sourceHash !== base.sourceHash || capture.boardDate !== record_key
    || capture.observedAt !== observedAt || !persistedAt || epoch(observedAt) > epoch(persistedAt) + 5000)
    return unavailable(['NHL_SNAPSHOT_INTEGRITY_FAILED']);
  if (!capture.games?.length) return unavailable([capture.rawRows.length ? 'NHL_NO_GAME_IDENTITY' : 'NHL_EMPTY_BOARD']);
  const rows = capture.games.map(game => ({
    ...base, readerVersion: capture.readerVersion, boardTime: game.boardTime, gameKey: gameKey(game),
    gameLabel: `${game.awayAbbrev} @ ${game.homeAbbrev} ${game.boardTime}`,
    awayAbbrev: game.awayAbbrev, homeAbbrev: game.homeAbbrev, awayTeamId: game.awayTeamId, homeTeamId: game.homeTeamId,
    markets: marketsFor(game), integrity: { ok: true, issues: [] },
  }));
  for (const row of rows) observations.set(row, nhlContentHash(row));
  return rows;
}

const validRow = row => row.league === 'NHL' && row.integrity?.ok === true && validNhlDate(row.boardDate)
  && row.gameKey === gameKey(row) && Number.isFinite(boardStart(row))
  && observations.get(row) === nhlContentHash(row);
const matches = (game, row) => game?.league === 'NHL'
  && teams.every(side => game[side + 'TeamId'] === row[side + 'TeamId'] && game[side + 'Abbrev'] === row[side + 'Abbrev']);
const isFinal = game => ['OFF', 'FINAL'].includes(game.gameState);
const goals = score => ({ away: score.awayGoals, home: score.homeGoals });

export async function resolve(row, ctx = {}) {
  const { now = Date.now(), fetchImpl, timeoutMs = 3500 } = ctx;
  const base = { league: 'NHL', boardDate: row.boardDate, gameKey: row.gameKey, label: row.gameLabel,
    gameId: null, startTime: null, source: 'NHL', status: 'UNVERIFIED' };
  if (!validRow(row) || !Number.isFinite(now)) return { ...base, reason: row.integrity?.issues?.[0] || 'NHL_READER_IDENTITY_INVALID' };
  const options = { retry: false, timeoutMs, fetchImpl, now: ctx.clock ?? Date.now };
  const schedule = await cached(ctx, 'NHL:schedule:' + row.boardDate, () => fetchNhlSchedule(row.boardDate, options));
  base.scheduleSource = schedule.source || null;
  if (!schedule.ok) return { ...base, reason: schedule.code || schedule.issues?.[0] || 'NHL_SCHEDULE_UNAVAILABLE' };
  const candidates = schedule.games.filter(game => matches(game, row));
  if (candidates.length !== 1) return { ...base, reason: candidates.length ? 'NHL_AMBIGUOUS_SCHEDULE' : 'NHL_NO_SCHEDULE_MATCH' };
  const expected = candidates[0];
  if (epoch(expected.startTimeUTC) !== boardStart(row)) return { ...base, reason: 'NHL_START_CONFLICT' };
  base.gameId = expected.gameId;
  base.startTime = expected.startTimeUTC;
  if (expected.gameScheduleState !== 'OK') return { ...base, reason: 'NHL_SCHEDULE_STATE_UNCONFIRMED' };
  if (now <= boardStart(row) || !isFinal(expected)) return { ...base, status: 'PENDING', reason: 'NHL_NOT_FINAL' };
  const official = await cached(ctx, 'NHL:landing:' + expected.gameId, () => fetchNhlGame(expected.gameId, { ...options, expected }))
    .catch(() => ({ ok: false, code: 'NHL_SOURCE_FORMAT_CHANGED' }));
  const game = official.game;
  if (!official.ok || !game?.qa?.canUseHistoricalPeriods)
    return { ...base, reason: official.code || official.issues?.[0] || 'NHL_PERIODS_UNVERIFIED' };
  if (!matches(game, row) || !validateNhlIdentity(game, expected).ok || game.gameScheduleState !== 'OK'
    || !isFinal(game) || (expected.outcomeType && game.outcomeType !== expected.outcomeType)
    || teams.some(side => game.final[side + 'Goals'] !== expected.final[side + 'Goals']))
    return { ...base, reason: 'NHL_RESULT_CONFLICT' };
  const final = goals(game.final);
  const path = { final, regulation: goals(game.regulation),
    periodScores: game.periods.map((score, i) => ({ ...goals(score), period: i + 1 })),
    outcome: { winner: final.away > final.home ? 'away' : 'home', overtime: ['OT', 'SO'].includes(game.outcomeType),
      shootout: game.outcomeType === 'SO' } };
  const check = validateNhlLinkedPath(path, { gameType: game.gameType });
  if (!check.ok) return { ...base, reason: check.errors[0] };
  const evidence = { ...base, status: 'FINAL', gameType: game.gameType, season: game.season, ...path,
    awayTeamId: game.awayTeamId, homeTeamId: game.homeTeamId, awayAbbrev: game.awayAbbrev, homeAbbrev: game.homeAbbrev,
    full: [final.away, final.home], resultSource: game.source };
  return { ...evidence, evidenceHash: evidenceDigest(evidence) };
}

// No verified NHL OT/SO/void contract exists. Compare the same quote against
// two factual score scopes without assigning an executable outcome or P&L.
const display = score => `${score.away}：${score.home}`;
function compare(market, direction, score, row) {
  if (market === '全場獨贏') return score.away === score.home ? '平手' :
    direction.side === (score.away > score.home ? 'away' : 'home') ? '該隊領先' : '該隊落後';
  if (market === '全場單雙') return direction.side === ((score.away + score.home) % 2 ? 'odd' : 'even') ? '符合' : '不符';
  const fraction = settleTaiwanContract(direction.pick, score.away, score.home, row.awayAbbrev, row.homeAbbrev)?.netFraction;
  if (!Number.isFinite(fraction)) return '盤型待核對';
  return fraction === 0 ? '平盤' : `${fraction > 0 ? '+' : ''}${Number((fraction * 100).toFixed(4))}%`;
}

export function grade(row, result) {
  const checkedRow = validRow(row);
  const valid = checkedRow && result?.status === 'FINAL' && matches(result, row) && row.gameKey === result.gameKey
    && result.evidenceHash === evidenceDigest(result)
    && row.boardDate === result.boardDate && epoch(result.startTime) === boardStart(row)
    && result.resultSource?.url === NHL_SOURCES.gamecenter.url + result.gameId + '/landing'
    && [result.resultSource, result.scheduleSource].every(source =>
      source?.provider === 'NHL' && validHash(source.contentHash) && epoch(source.fetchedAt) > boardStart(row))
    && validateNhlIdentity({ ...result, startTimeUTC: result.startTime }).ok
    && validateNhlLinkedPath(result, { gameType: result.gameType }).ok;
  const pregame = epoch(row.observedAt) < boardStart(row) && epoch(row.persistedAt) < boardStart(row);
  return row.markets.flatMap(({ market, status, directions, reason }) => (directions.length ? directions : [null]).map(direction => {
    const item = { market, pick: null, line: null, side: null, water: null, ...direction, status: 'UNVERIFIED' };
    if (status !== 'AVAILABLE' || !direction) return { ...item, reason: reason || 'NHL_QUOTE_NOT_CAPTURED' };
    if (!checkedRow) return { ...item, reason: 'NHL_READER_IDENTITY_INVALID' };
    if (!pregame) return { ...item, reason: 'NHL_NOT_PREGAME' };
    if (!valid) return { ...item, status: result?.status === 'PENDING' || !result ? 'PENDING' : 'UNVERIFIED',
      reason: result?.reason || (result ? 'NHL_RESULT_UNVERIFIED' : 'NHL_AWAITING_RESULT') };
    const detail = score => display(score) + ' ' + compare(market, direction, score, row);
    const scope = result.outcome.shootout ? '點球後' : result.outcome.overtime ? '延長後' : '完賽';
    return { ...item, reason: 'NHL_CONTRACT_RULES_UNVERIFIED', score: display(result.final),
      note: `比分對照，非損益。正規 ${detail(result.regulation)}${result.outcome.overtime ? '，' + scope + ' ' + detail(result.final) : ''}。加時、點球及作廢規則待核對。` };
  }));
}
