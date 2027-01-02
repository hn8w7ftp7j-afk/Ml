import { createHash } from 'node:crypto';
import { fetchLeagueTaipeiSlate, fetchLeagueFinalResult, validateLeagueFinalResult, withLeagueProviderTimeout } from '../league-provider.js';
import { taipeiBoardDate } from '../official-schedule-v1.js';
import { parseTaiwanContract, settleTaiwanContract, settlementProfit, TAIWAN_CREDIT_REBATE_RATE } from '../taiwan-settlement-v9.js';
import { cached, gradePairs } from './paired.js';

const leagues = ['MLB', 'NPB', 'CPBL', 'KBO'];
const positiveId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
const abnormal = game => /cancel|postpon|suspend|forfeit|called|shortened|abandon|延期|取消|停賽/i.test(
  `${game.statusEnglish || ''} ${game.status || ''}`);

function identity({ league, boardDate, gamePk, gameKey }) {
  return leagues.includes(league) && positiveId(gamePk) && String(Number(gamePk)) === gameKey
    && /^\d{4}-\d{2}-\d{2}$/.test(boardDate) && taipeiBoardDate(`${boardDate}T00:00:00+08:00`) === boardDate;
}

export async function resolve(row, ctx = {}) {
  const { league, boardDate, gameKey } = row;
  const gamePk = Number(row.gamePk);
  const base = { league, boardDate, gameKey, label: row.gameLabel, gameId: null, startTime: null };
  const unavailable = reason => ({ ...base, status: 'UNVERIFIED', reason });
  if (!identity(row)) return unavailable('GAME_IDENTITY_UNVERIFIED');
  const key = `review:${league}:${boardDate}`;
  const timeoutMs = 10000;
  try {
    const slate = await cached(ctx, key, () => withLeagueProviderTimeout(league,
      (ctx.fetchSlate || fetchLeagueTaipeiSlate)(league, boardDate, { timeoutMs }), timeoutMs));
    const games = slate.filter(g => Number(g.gamePk) === gamePk);
    const game = games[0];
    if (games.length !== 1 || game.league !== league || (game.leagueId && game.leagueId !== league)
      || game.taipeiDate !== boardDate || taipeiBoardDate(game.gameDate) !== boardDate
      || !game.officialDate || !positiveId(game.gameNumber) || !positiveId(game.awayTeamId) || !positiveId(game.homeTeamId)
      || Number(game.awayTeamId) === Number(game.homeTeamId) || !game.away || !game.home || game.away === game.home) {
      return unavailable('GAME_IDENTITY_UNVERIFIED');
    }
    Object.assign(base, { gameId: `${league}:${gamePk}:${game.gameNumber}`, gameNumber: game.gameNumber,
      officialDate: game.officialDate, away: game.away, home: game.home, awayId: game.awayTeamId, homeId: game.homeTeamId,
      label: `${game.away} @ ${game.home}`, startTime: new Date(game.gameDate).toISOString(),
      source: game.scheduleProvider || league });
    if (abnormal(game)) return unavailable('ABNORMAL_GAME_STATUS');
    const pending = { ...base, status: 'PENDING', reason: 'AWAITING_FINAL' };
    if (Date.parse(base.startTime) >= (ctx.now ?? Date.now()) || ['S', 'P', 'I'].includes(game.statusCode)) return pending;
    const options = { date: game.officialDate, game, timeoutMs, expectedAway: game.away, expectedHome: game.home,
      expectedGameNumber: game.gameNumber, expectedProviderGameId: game.providerGameId };
    const final = await cached(ctx, `${key}:${gamePk}`, () => withLeagueProviderTimeout(league,
      (ctx.fetchFinal || fetchLeagueFinalResult)(league, gamePk, options), timeoutMs));
    const proof = validateLeagueFinalResult(league, gamePk, final, options);
    if (abnormal(proof)) return unavailable('ABNORMAL_GAME_STATUS');
    if (!proof.final) return pending;
    if (proof.away !== (game.awayEnglish && league === 'MLB' ? game.awayEnglish : game.away)
      || proof.home !== (game.homeEnglish && league === 'MLB' ? game.homeEnglish : game.home)
      || (game.providerGameId && String(proof.providerGameId) !== String(game.providerGameId))) {
      return unavailable('OFFICIAL_IDENTITY_MISMATCH');
    }
    if (game.statusCode === 'F' && ((game.awayScore != null && Number(game.awayScore) !== proof.awayRuns)
      || (game.homeScore != null && Number(game.homeScore) !== proof.homeRuns))) return unavailable('OFFICIAL_SCORE_CONFLICT');
    const complete = proof.first5Complete && proof.awayFirst5 <= proof.awayRuns && proof.homeFirst5 <= proof.homeRuns;
    return { ...base, status: 'FINAL', source: proof.provider, innings: proof.innings,
      sourceRecordHash: createHash('sha256').update(proof.sourceRecord).digest('hex'),
      full: [proof.awayRuns, proof.homeRuns], half: complete ? [proof.awayFirst5, proof.homeFirst5] : null,
      ...(!complete ? { partial: true, reason: 'FIRST_FIVE_UNVERIFIED' } : {}) };
  } catch (error) {
    return unavailable(['OFFICIAL_IDENTITY_MISMATCH', 'OFFICIAL_FIRST5_RESULT_INVALID', 'OFFICIAL_FINAL_RESULT_INVALID',
      'OFFICIAL_GAME_NOT_FOUND'].includes(error?.code) ? error.code : 'BASEBALL_SOURCE_UNAVAILABLE');
  }
}

function matches(row, result) {
  return identity(row) && positiveId(result.gameNumber) && result.gameId === `${row.league}:${row.gamePk}:${result.gameNumber}`
    && taipeiBoardDate(result.startTime) === row.boardDate && positiveId(result.awayId) && positiveId(result.homeId)
    && Number(result.awayId) !== Number(result.homeId) && result.away && result.home && result.away !== result.home;
}

function parsePair(directions, total, row, result) {
  const contracts = directions.map(({ pick, water }) => {
    const parsed = parseTaiwanContract(pick);
    if (!parsed.valid || parsed.isTotal !== total) return null;
    const side = total ? parsed.direction : parsed.team === result?.away ? 'away' : parsed.team === result?.home ? 'home' : null;
    return { side, parsed, water, line: parsed.lineText + parsed.modifier };
  });
  if (!contracts.every(c => c?.side) || contracts[0].line !== contracts[1].line
    || contracts[0].side === contracts[1].side || contracts[0].parsed.direction === contracts[1].parsed.direction) return null;
  return contracts;
}

function price({ parsed, water }, [away, home], result) {
  const settlement = settleTaiwanContract(parsed, away, home, result.away, result.home);
  if (!settlement || settlement.coverage !== 1) return null;
  const { winFraction: win, lossFraction: loss } = settlement;
  const outcome = win === 1 ? 'WIN' : loss === 1 ? 'LOSS' : win && loss ? 'MIXED'
    : win ? 'PARTIAL_WIN' : loss ? 'PARTIAL_LOSS' : 'PUSH';
  const net = settlementProfit({ stake: 1, water, settlement, rebateRate: TAIWAN_CREDIT_REBATE_RATE }).profit;
  return { outcome, net };
}

export function grade(row, result) {
  return gradePairs(row, result, matches, parsePair, price);
}
