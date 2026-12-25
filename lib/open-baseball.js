import { sameAnalysisGame } from './analysis-game-identity-v1.js';
import { gameIsPrestartNow } from './client-analysis-state.js';
import { validateCompletedGamesWithReader } from './completed-game-reader-validation.js';
import { LEAGUE_IDS } from './leagues.js';
import { MARKET_INTEGRITY_VERSION, normalizeSignedReaderProvenance } from './market-integrity-v1.js';
import { MARKET_ORDER, validateMarketPair } from './markets.js';
import { isHistoricalIdentityConflict } from './official-board-identity-v1195.js';
import { openBoardScopes, openMapLimit, slateDay } from './open-board-plan.js';

const PROVIDER = 'TAI888_READER_AUTO';
const READER_FRESH_MS = 180_000; // Same lifetime as readerWaitingDisplay.

export async function loadOpenBaseballDays({ league, dates, load, previous, now, active = () => true }) {
  if (!LEAGUE_IDS.includes(league)) return [];
  const scopes = openBoardScopes({ dates: { [league]: dates } }, [league], now);
  return openMapLimit(scopes, 3, async ({ date }) => {
    if (!active()) return null;
    try {
      const { games, credit } = await load(league, date);
      if (!active()) return null;
      return { league, date, games, credit, board: games.length ? previous(league, date) : [] };
    } catch (cause) {
      const error = cause?.stage === 'reader_preflight' ? cause.message : '賽程或盤口讀取失敗，將自動重試。';
      return { league, date, error };
    }
  });
}

function sameFixture(game, other, league) {
  return sameAnalysisGame(game, other)
    && (other.leagueId || other.league) === league && (!other.league || other.league === league)
    && Date.parse(game.gameDate) === Date.parse(other.gameDate);
}

// The API signs the complete game, including evidence for blocked markets.
// Keep that full evidence for revalidation. Only real directions go on an
// unscored card. A signature's cryptographic check remains server-side.
function openDirections(row, credit) {
  const proof = normalizeSignedReaderProvenance(row?.readerProvenance);
  if (!proof || proof.marketStatus !== 'OPEN' || proof.boardDate !== credit.boardDate
    || proof.payloadHash !== credit.payloadHash || proof.rawBoardHash !== credit.rawBoardHash
    || proof.lineAsOf !== credit.pageActivityAt || row.source?.provider !== PROVIDER
    || !Array.isArray(row.markets)) return [];
  const prices = row.markets.filter(m => !m?.integrityError);
  const markets = new Set(prices.map(m => m?.market));
  for (const market of markets) {
    if (!MARKET_ORDER.includes(market) || validateMarketPair(market, prices.filter(m => m.market === market)).length)
      return [];
  }
  return prices.every(m => m?.executable === true && m.provider === PROVIDER && m.sourceType === 'ACTUAL_TW_CREDIT'
    && !m.waterEstimated && m.marketSignature
    && m.marketSignatureVersion === MARKET_INTEGRITY_VERSION && m.readerBoardDate === proof.boardDate
    && m.readerGameMarketHash === proof.readerGameMarketHash && m.readerPayloadHash === proof.payloadHash)
    ? prices : [];
}

function dayItems({ league, date, games, credit, board }, now, warnings) {
  if (!games.length) return [];
  if (credit?.readerFresh !== true || credit.blocked || credit.provider !== PROVIDER
    || credit.league !== league || credit.boardDate !== date || !credit.payloadHash || !Array.isArray(credit.games))
    throw Error('Reader 盤口與賽程未通過核對。');
  const age = now - Date.parse(credit.pageActivityAt);
  if (!(age >= 0 && age <= READER_FRESH_MS)) throw Error('Reader 盤口已失效，等待重新同步。');
  const authority = { league, boardDate: date, expectedBoardDate: date, fresh: true, payloadHash: credit.payloadHash,
    pageActivityAt: credit.pageActivityAt, observedAt: credit.observedAt,
    gameAvailability: credit.games.map(({ game, marketCoverage }) => ({ game, marketCoverage })) };
  const official = new Map(games.map(game => [Number(game.gamePk), game]));
  const ids = new Set();
  for (const row of credit.games) {
    const pk = Number(row.gamePk);
    if (!Number.isSafeInteger(pk) || pk <= 0 || ids.has(pk) || official.size !== games.length)
      throw Error('Reader 場次識別無效或重複。');
    ids.add(pk);
  }
  // A failed validation returns the input unchanged. Revoke any saved
  // authorization first so even a matching old payload cannot pass on its own.
  const candidates = (board || []).filter(item => !isHistoricalIdentityConflict(item) &&
    ids.has(Number(item?.game?.gamePk))).map(item => ({ ...item, readerPayloadHash: null }));
  const verified = validateCompletedGamesWithReader(candidates, credit, { league, date }, now);
  return credit.games.flatMap(row => {
    const game = official.get(Number(row.gamePk));
    if (!game || row.league !== league || (game.leagueId || game.league) !== league
      || (game.league && game.league !== league) || !sameFixture(game, row.game, league)
      || slateDay(game.gameDate) !== date) {
      warnings.add(date + ' 有場次與官方賽程不符，已排除。');
      return [];
    }
    if (!gameIsPrestartNow(game, now) || !gameIsPrestartNow(row.game, now)) return [];
    const prices = openDirections(row, credit);
    if (!prices.length) {
      warnings.add(date + ' 有盤口未通過來源核對，已排除。');
      return [];
    }
    const matches = verified.filter(item => item.readerPayloadHash === credit.payloadHash &&
      sameFixture(game, item.game, league) && sameFixture(game, item.customData?.game, league));
    const item = matches.length === 1 ? matches[0] : {
      mode: 'actual', status: 'waiting', statusLabel: '已讀取盤口，等待分析', error: '',
      customMarkets: prices, actualSource: row.source, marketCoverage: row.marketCoverage,
      readerProvenance: row.readerProvenance, readerPayloadHash: null,
    };
    return [{ ...item, game, scopeDate: date, scopeAuthority: authority }];
  });
}

export function openBaseballBoard(league, days, now = Date.now()) {
  const warnings = new Set();
  const items = days.flatMap(day => {
    if (!day || day.league !== league || day.date < slateDay(now)) return [];
    if (day.error) { warnings.add(day.date + ' ' + day.error); return []; }
    try { return dayItems(day, now, warnings); }
    catch (cause) { warnings.add(day.date + ' ' + cause.message); return []; }
  });
  items.sort((a, b) => Date.parse(a.game.gameDate) - Date.parse(b.game.gameDate));
  return { items, error: [...warnings].join('｜') };
}
