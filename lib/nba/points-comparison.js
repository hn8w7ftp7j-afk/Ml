import Decimal from 'decimal.js';
import { validDate } from './identity.js';
import { parseCreditLine, fractionFor } from './analysis-core/credit-total.js';
import { NBA_FORWARD_VERSION, NBA_FORWARD_RULE, canonicalNbaForwardCaptures, frozenNbaForwardSide,
  nbaForwardContractHash, nbaTimestampMicros, validNbaForwardCapture } from './forward-validation.js';

export const NBA_POINTS_COMPARISON_VERSION = 'nba-points-v1';
const stake = 10000;
const sides = key => key.endsWith('Total') ? ['over', 'under'] : ['home', 'away'];
const scorePair = scores => ['home', 'away'].every(k => Number.isSafeInteger(scores?.[k]) && scores[k] >= 0);
const onTime = (s, now) => {
  const us = nbaTimestampMicros(s);
  return us !== null && us <= BigInt(now) * 1000n;
};

export function pointsWeek(date) {
  if (!validDate(date)) throw new Error('Invalid NBA comparison date');
  const day = new Date(date + 'T00:00:00Z');
  const monday = +day - ((day.getUTCDay() + 6) % 7) * 86400000;
  const dates = Array.from({ length: 7 }, (_, d) => new Date(monday + d * 86400000).toISOString().slice(0, 10));
  return { date, from: dates[0], through: dates[6], dates };
}

// Only reuse the scores of the official cross-check. Its last quote, picks
// and returns belong to the original forward report, never to this replay.
export function verifiedNbaPointsScores(capture, row, now = Date.now()) {
  if (!row || !Number.isSafeInteger(now) || !validNbaForwardCapture(capture)) return null;
  const { payload: p, revision, marketKey: key } = capture, e = row.payload;
  const start = Date.parse(p.game.startTime);
  const half = key?.startsWith('firstHalf');
  if (p.forwardCaptureHashVersion !== 'canonical-json-sha256-v1' || p.game.seasonType !== 'regular'
    || p.marketAnalyses?.[key]?.status !== 'ready' || e?.status !== 'EVALUATED' || e.version !== NBA_FORWARD_VERSION
    || row.game_id !== p.gameId || e.gameId !== p.gameId || row.board_date !== p.date || e.date !== p.date
    || row.market_key !== key || e.marketKey !== key || row.revision !== revision || e.revision !== revision
    || e.observationKey !== NBA_FORWARD_VERSION + '|' + p.gameId + '|' + key || row.observation_key !== e.observationKey
    || e.contractHash !== row.contract_hash || e.contractHash !== nbaForwardContractHash(capture)
    || e.startTime !== p.game.startTime || e.captureBeforeTipoff !== true || e.isActualBet !== false || e.executable !== false
    || e.evidenceStatus !== 'PREGAME_SERVER_CAPTURE_OFFICIAL_POSTGAME_CROSSCHECK'
    || !/^00[1245]\d{7}$/.test(e.officialGameId || '') || !(Date.parse(e.evaluatedAt) > start)
    || !onTime(e.evaluatedAt, now) || !onTime(row.evaluated_at_exact || row.evaluated_at, now)
    || !(Date.parse(row.evaluated_at_exact || row.evaluated_at) > start)
    || e.period !== (half ? 'FIRST_TWO_PERIODS_EXCLUDING_OVERTIME' : 'FULL_GAME_INCLUDING_OVERTIME')
    || !scorePair(e.scores) || !scorePair(e.fullScores) || e.fullScores.home === e.fullScores.away
    || !['home', 'away'].every(s => half ? e.scores[s] <= e.fullScores[s] : e.scores[s] === e.fullScores[s])) return null;
  const quote = p.quotes?.[key];
  if (!quote || !Object.entries(quote).every(([k, v]) => e.originalQuote?.[k] === v)) return null;
  return { home: e.scores.home, away: e.scores.away };
}

function settle(key, side, quote, scores) {
  const total = key.endsWith('Total');
  const line = parseCreditLine(quote.line, total ? 'total' : 'spread');
  const actual = total ? scores.home + scores.away : quote.lineSide === 'home' ? scores.home - scores.away : scores.away - scores.home;
  const f = fractionFor(actual, line, total ? side === 'over' : side === quote.lineSide);
  const net = new Decimal(Math.max(0, f)).times(quote[side + 'Water']).minus(Math.max(0, -f))
    .plus(new Decimal(Math.abs(f)).times(NBA_FORWARD_RULE.rebateRate)).times(stake);
  return { f, net };
}

function pairedSelections(p, key) {
  const a = p.marketAnalyses[key].pointsAdjustment;
  if (a?.version !== NBA_POINTS_COMPARISON_VERSION) return null;
  // Read the prior model's frozen decision with the same guards. Never
  // recompute an old S score with a more recent version of the score formula.
  const old = { ...p, marketAnalyses: { [key]: { sides: a.baselineSides } },
    forwardSelection: { ...p.forwardSelection, markets: { [key]: a.baselineSelection } } };
  const picks = [];
  for (const side of sides(key)) {
    const baseline = a.baselineSides?.[side];
    const probabilities = [baseline?.winProbability, baseline?.lossProbability, baseline?.pushProbability];
    if (!Number.isFinite(baseline?.expectedNet) || !Number.isFinite(baseline.robustExpectedNet)
      || !probabilities.every(v => Number.isFinite(v) && v >= 0 && v <= 1)
      || Math.abs(probabilities.reduce((a, b) => a + b) - 1) >= 1e-8) return null;
    for (const [version, payload] of [['previous', old], ['current', p]]) {
      const gate = frozenNbaForwardSide(payload, key, side);
      if (!gate.frozen || !Number.isFinite(gate.S)) return null;
      if (gate.selected) picks.push({ version, side });
    }
  }
  return picks;
}

const empty = () => ({ bets: 0, settled: 0, pending: 0, wins: 0, pushes: 0, rate: null, net: null });
const period = date => ({ date, previous: empty(), current: empty(), observePrevious: empty(), observeCurrent: empty() });
function count(stats, ticket) {
  stats.bets++;
  if (!ticket) { stats.pending++; return; }
  stats.settled++;
  stats.wins += Number(ticket.f > 0);
  stats.pushes += Number(ticket.f === 0);
  stats.net = ticket.net.plus(stats.net || 0).toNumber();
  stats.rate = stats.wins / stats.settled;
}

export function createNbaPointsComparison(date, now = Date.now()) {
  const range = pointsWeek(date);
  const markets = new Map(), identities = new Map(), invalid = new Set();
  function add(row) {
    const p = row.payload;
    if (!range.dates.includes(row.board_date) || p?.game?.seasonType !== 'regular') return;
    const captures = canonicalNbaForwardCaptures([row], { now });
    if (!captures.length || p.forwardCaptureHashVersion !== 'canonical-json-sha256-v1') {
      invalid.add(row.game_id);
      return;
    }
    const identity = [p.date, p.game.startTime, p.game.away.id, p.game.home.id].join('|');
    if (identities.has(p.gameId) && identities.get(p.gameId) !== identity) invalid.add(p.gameId);
    identities.set(p.gameId, identity);
    for (const capture of captures) {
      const key = capture.marketKey;
      const id = p.gameId + '|' + key;
      const at = nbaTimestampMicros(capture.capturedAtExact);
      const entry = markets.get(id) || { picks: new Map(), paired: false };
      if (!entry.last || at > entry.at || at === entry.at && row.revision > entry.last.revision) {
        entry.last = capture;
        entry.at = at;
      }
      markets.set(id, entry);
      const selected = pairedSelections(p, key);
      if (!selected) continue;
      entry.paired = true;
      for (const { version, side } of selected) {
        const slot = version + '|' + side, prior = entry.picks.get(slot);
        if (!prior || prior.at > at || prior.at === at && prior.revision > row.revision) {
          entry.picks.set(slot, { quote: p.quotes[key], side, version, at, revision: row.revision });
        }
      }
    }
  }
  function finish(evaluations) {
    const official = new Map(evaluations.map(e => [e.game_id + '|' + e.market_key, e]));
    const days = range.dates.map(period), week = period(null);
    let pairedMarkets = 0, verifiedMarkets = 0;
    for (const [id, entry] of markets) {
      const { last: c } = entry;
      if (!entry.paired || invalid.has(c.payload.gameId)) continue;
      pairedMarkets++;
      const scores = verifiedNbaPointsScores(c, official.get(id), now);
      if (scores) verifiedMarkets++;
      const day = days[range.dates.indexOf(c.payload.date)];
      for (const { quote, side, version } of entry.picks.values()) {
        const watch = c.marketKey === 'firstHalfTotal' && side === 'over';
        const bucket = watch ? version === 'current' ? 'observeCurrent' : 'observePrevious' : version;
        const ticket = scores ? settle(c.marketKey, side, quote, scores) : null;
        count(week[bucket], ticket);
        count(day[bucket], ticket);
      }
    }
    return { version: NBA_POINTS_COMPARISON_VERSION, range, days, week, pairedMarkets, verifiedMarkets,
      invalidGames: invalid.size, stake, isActualBet: false, executable: false };
  }
  return { range, add, finish };
}
