import { loadNbaData } from '../nba/data.js';
import { validDate } from '../nba/identity.js';
import { loadOfficialNbaEvidence } from '../nba/official.js';
import { resolveNbaReaderTeam } from '../nba/reader-teams.js';
import { matchNbaReaderGame } from '../nba/reader-display.js';
import { checkedResultForStart } from '../nba/manual-bet-settlement-service.js';
import { verifyNbaFinal, priceNbaCreditContract } from '../nba/manual-bet-settlement.js';
import { parseCreditLine } from '../nba/analysis-core/credit-total.js';
import { cached, gradePairs } from './paired.js';

function identity(row) {
  if (row.league !== 'NBA' || !validDate(row.boardDate) || row.gamePk != null) return null;
  const parts = String(row.gameKey).split('|');
  const [boardTime, awayCode, homeCode] = parts;
  if (parts.length !== 3 || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(boardTime)) return null;
  const away = resolveNbaReaderTeam(awayCode), home = resolveNbaReaderTeam(homeCode);
  if (!away || !home || away.id === home.id) return null;
  const startTime = new Date(`${row.boardDate}T${boardTime}:00+08:00`).toISOString();
  return { boardDate: row.boardDate, boardTime, away, home, startTime };
}

export async function resolve(row, ctx = {}) {
  const { league, boardDate, gameKey } = row;
  const id = identity(row);
  const base = { league, boardDate, gameKey, label: row.gameLabel, gameId: null, startTime: null };
  const unavailable = reason => ({ ...base, status: 'UNVERIFIED', reason });
  if (!id) return unavailable('GAME_IDENTITY_UNVERIFIED');
  const load = ctx.loadNbaData || loadNbaData;
  const key = `review:NBA:${boardDate}`;
  const now = ctx.now ?? Date.now();
  try {
    const schedule = await cached(ctx, key, () => load({ view: 'schedule', date: boardDate }, { timeoutMs: 8000 }));
    const match = matchNbaReaderGame(id, schedule);
    if (match.status === 'unverified' || schedule.sources?.some(s => s.status === 'stale')) return unavailable('SCHEDULE_UNVERIFIED');
    // ESPN can replace the scheduled time with the actual tip. A unique final
    // candidate must still pass the original-time check against NBA evidence.
    const candidates = schedule.data?.games?.filter(g => g.league === league && g.taipeiDate === boardDate
      && g.away?.id === id.away.id && g.home?.id === id.home.id) || [];
    const game = match.game || (candidates.length === 1 && candidates[0].status === 'final' ? candidates[0] : null);
    if (!game?.timeConfirmed || !/^nba:espn:game:[1-9]\d{0,14}$/.test(game.id)
      || game.id !== `nba:espn:game:${game.sourceId}` || game.taipeiDate !== boardDate) return unavailable('GAME_IDENTITY_UNVERIFIED');
    // The normal Reader match binds a board label to the schedule. The
    // display time can trail the official scheduled start by a few minutes.
    const startTime = match.game ? game.startTime : id.startTime;
    Object.assign(base, { gameId: game.id, startTime, boardTime: id.boardTime, awayId: id.away.id, homeId: id.home.id,
      label: `${id.away.name} @ ${id.home.name}`, source: 'ESPN' });
    if (game.status === 'postponed') return unavailable('GAME_POSTPONED');
    if (Date.parse(base.startTime) >= now || game.status !== 'final') return { ...base, status: 'PENDING', reason: 'AWAITING_FINAL' };
    const result = await cached(ctx, `${key}:${game.id}`, () =>
      load({ view: 'game', id: game.id }, { timeoutMs: 8000, includeSettlementPlayScore: true }));
    const summary = result?.data?.game;
    if (summary?.id !== game.id || summary.league !== league || summary.away?.id !== base.awayId
      || summary.home?.id !== base.homeId || summary.status !== 'final') return unavailable('FINAL_RESULT_UNVERIFIED');
    const checked = await cached(ctx, `${key}:${game.id}:${base.startTime}`, () =>
      checkedResultForStart(result, base.startTime, ctx.officialNba || loadOfficialNbaEvidence));
    const proof = verifyNbaFinal({ gameId: game.id, date: boardDate, startTime: base.startTime,
      away: id.away.name, home: id.home.name }, checked.result, checked.evidence, ctx.clock?.() ?? Date.now());
    if (proof.status !== 'VERIFIED') return unavailable(proof.reason);
    if (!match.game && checked.evidence.startTimeVerification?.status !== 'verified') return unavailable('GAME_IDENTITY_UNVERIFIED');
    const teams = [proof.game.away, proof.game.home];
    return { ...base, status: 'FINAL', source: 'NBA + ESPN', officialGameId: checked.evidence.officialGameId,
      evidence: [...checked.result.sources, ...proof.officialSources].map(({ provider, fetchedAt, hash }) => ({ provider, fetchedAt, hash })),
      scoreBasis: proof.settlementScoreEvidence?.basis || 'ESPN_HEADER_NBA_CROSSCHECK',
      full: teams.map(team => team.score), half: teams.map(team => team.periodScores[0].score + team.periodScores[1].score) };
  } catch { return unavailable('NBA_SOURCE_UNAVAILABLE'); }
}

function matches(row, result) {
  const id = identity(row);
  return id && id.boardTime === result.boardTime && Date.parse(row.observedAt) < Date.parse(id.startTime)
    && id.away.id === result.awayId && id.home.id === result.homeId
    && /^nba:espn:game:[1-9]\d{0,14}$/.test(result.gameId);
}

function parsePair(directions, total, row) {
  const line = directions[0].line;
  const parsed = parseCreditLine(line, total ? 'total' : 'spread');
  if (!parsed || parsed.base > (total ? 400 : 100) || directions[1].line !== line) return null;
  const [, away, home] = String(row.gameKey).split('|');
  const sides = total ? ['over', 'under'] : ['away', 'home'];
  if (!sides.every(side => directions.some(d => d.side === side))) return null;
  const codes = { away, home };
  const lineSide = total ? null : directions.find(d => d.pick === `${codes[d.side]}讓${line}`)?.side;
  if (!total && !lineSide) return null;
  return directions.every(({ side, pick }) => {
    const prefix = total ? (side === 'over' ? '大' : '小') : codes[side] + (side === lineSide ? '讓' : '受讓');
    return pick === prefix + line;
  }) ? directions.map(d => ({ ...d, lineSide })) : null;
}

function price(contract, [away, home], result, total, half) {
  const marketKey = (half ? 'firstHalf' : 'full') + (total ? 'Total' : 'Runline');
  const value = priceNbaCreditContract({ ...contract, marketKey, stake: 1 }, away, home);
  return value && { outcome: value.result, net: value.profit };
}

export function grade(row, result) {
  return gradePairs(row, result, matches, parsePair, price);
}
