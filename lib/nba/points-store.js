import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from '../database-url.js';
import { ESPN_NBA_TEAMS, taipeiDate, validDate } from './identity.js';
import { NBA_READER_FRESH_MS } from './reader.js';
import { validateNbaLiveHistoryRow } from './live-history.js';
import { NBA_FORWARD_MARKETS, canonicalNbaForwardCaptures, nbaTimestampMicros } from './forward-validation.js';
import { validOpeningResult } from './analysis-job-display.js';

const VERSION = 'nba-points-v1', FIRST_DAY = '2026-12-14', PAGE = 24;
const byClient = new WeakMap();
let client, clientUrl;
function sql() {
  const url = durableDatabaseUrl();
  if (!url) return null;
  if (!client || url !== clientUrl) { client = neon(url); clientUrl = url; }
  return client;
}
function check(condition) {
  if (!condition) throw Error('NBA_POINTS_HISTORY_INVALID');
}
const observed = p => p.source?.quoteObservedAt ?? p.observedAt;
const validTeam = team => team?.league === 'NBA' && team.id === 'nba:espn:team:' + team.sourceId
  && Object.hasOwn(ESPN_NBA_TEAMS, team.sourceId) && ESPN_NBA_TEAMS[team.sourceId] === team.abbreviation;
const eligible = game => game?.league === 'NBA' && game.neutralSite === false && game.competitionType !== 'NBA_CUP_CHAMPIONSHIP'
  && game.season?.year === 2027 && game.season.type === 'regular' && game.seasonType === 'regular'
  && game.id === 'nba:espn:game:' + game.sourceId && /^[1-9]\d{0,14}$/.test(game.sourceId)
  && game.status === 'scheduled' && !game.completed && game.timeConfirmed === true
  && validTeam(game.home) && validTeam(game.away) && game.home.id !== game.away.id
  && validDate(game.taipeiDate) && game.taipeiDate === taipeiDate(game.startTime);

// Use the canonical quote/side and SHA-256 checks on a SINGLE selected revision.
// The forward evaluation's last-before-tipoff policy is not the learning policy.
function verified(row, game, before) {
  const { payload: p } = row;
  check(p?.forwardCaptureHashVersion === 'canonical-json-sha256-v1' && eligible(p.game)
    && p.gameId === game.id && p.date === game.taipeiDate
    && p.game.home.id === game.home.id && p.game.away.id === game.away.id
    && nbaTimestampMicros(p.game.startTime) === nbaTimestampMicros(game.startTime)
    && nbaTimestampMicros(observed(p)) != null && nbaTimestampMicros(observed(p)) <= nbaTimestampMicros(row.captured_at_exact)
    && nbaTimestampMicros(row.captured_at_exact) < nbaTimestampMicros(before));
  const complete = canonicalNbaForwardCaptures([row], { now: Date.parse(before) });
  check(row.markets.length && row.markets.every(k => complete.some(c => c.marketKey === k)));
  check(validOpeningResult(p, p.date) && (!p.pointsVersion || p.pointsVersion === VERSION
    && nbaTimestampMicros(p.pointsCalibration.observedAt) === nbaTimestampMicros(observed(p))));
  return p;
}

// Page games, not markets. Each market takes its first stored ready projection,
// independent of direction, score or eventual outcome. Revisions shared by
// multiple markets are fetched once. Both result acquisition AND insertion
// must precede Taipei midnight, even for a retrospective replay.
async function readHistory(db, day, cutoff) {
  const rows = [], seen = new Set();
  let cursor = '';
  while (true) {
    const page = await db`WITH completed AS (
        SELECT game_id, game_date, revision, outcome_hash, captured_at, created_at, payload
        FROM sports_nba_live_history_v1
        WHERE game_id > ${cursor} AND season_year=2027 AND season_type='regular'
          AND game_date >= ${FIRST_DAY}::date AND game_date < ${day}::date
          AND captured_at < ${cutoff}::timestamptz AND created_at < ${cutoff}::timestamptz
          AND payload->'neutralSite'='false'::jsonb
        ORDER BY game_id LIMIT ${PAGE}
      )
      SELECT h.game_id, h.game_date::text AS board_date, h.revision AS result_revision,
        h.outcome_hash, h.payload AS result,
        to_char(h.captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS result_at,
        to_char(greatest(h.created_at,h.captured_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS available_at,
        selected.markets, a.revision, a.payload,
        to_char(a.captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at_exact
      FROM completed h LEFT JOIN LATERAL (
        SELECT f.revision, array_agg(m.k ORDER BY m.k) AS markets
        FROM unnest(${NBA_FORWARD_MARKETS}::text[]) m(k) CROSS JOIN LATERAL (
          SELECT c.revision FROM nba_analysis_forward_v1 c
          WHERE c.game_id=h.game_id AND c.board_date=h.game_date::text
            AND c.captured_at < ${cutoff}::timestamptz
            AND c.payload->'marketAnalyses'->m.k->>'status'='ready'
            AND c.payload->'marketAnalyses'->m.k->'pointsAdjustment'->>'version'=${VERSION}
          ORDER BY c.captured_at, c.revision LIMIT 1
        ) f GROUP BY f.revision
      ) selected ON true LEFT JOIN nba_analysis_forward_v1 a ON a.revision=selected.revision
      ORDER BY h.game_id, a.captured_at, a.revision`;
    const games = new Set();
    for (const record of page) {
      games.add(record.game_id);
      if (!record.revision) continue; // A final without a pregame projection.
      const r = validateNbaLiveHistoryRow({ ...record.result, revision: record.result_revision }, Date.parse(cutoff)-1);
      check(r.year === 2027 && r.seasonType === 'regular' && r.neutralSite === false
        && r.gameId === record.game_id && r.date === record.board_date && r.date >= FIRST_DAY && r.date < day
        && r.recordHash === record.result_revision && r.outcomeHash === record.outcome_hash
        && nbaTimestampMicros(r.capturedAt) === nbaTimestampMicros(record.result_at)
        && nbaTimestampMicros(record.available_at) >= nbaTimestampMicros(record.result_at)
        && nbaTimestampMicros(record.available_at) < nbaTimestampMicros(cutoff));
      const p = verified(record, r.game, cutoff);
      for (const marketKey of record.markets) {
        const market = p.marketAnalyses[marketKey], id = r.gameId + '/' + marketKey;
        check(!seen.has(id) && market.pointsAdjustment?.version === VERSION && Number.isFinite(market.pointsAdjustment.base));
        seen.add(id);
        const half = marketKey.startsWith('firstHalf');
        const home = half ? r.homeHalf : r.homeScore, away = half ? r.awayHalf : r.awayScore;
        const actual = marketKey.endsWith('Total') ? home + away : home - away;
        rows.push({ marketKey, gameId: r.gameId, date: r.date, market, actual,
          observedAt: observed(p), availableAt: record.available_at });
      }
    }
    if (games.size < PAGE) break;
    check(page.at(-1).game_id !== cursor);
    cursor = page.at(-1).game_id;
  }
  return rows.sort((a,b) => a.date.localeCompare(b.date) || a.gameId.localeCompare(b.gameId)
    || a.marketKey.localeCompare(b.marketKey));
}

function daily(db, day, cutoff) {
  const cached = byClient.get(db);
  if (cached?.day === day) return cached.promise;
  const promise = readHistory(db, day, cutoff).catch(error => {
    if (byClient.get(db)?.promise === promise) byClient.delete(db);
    throw error;
  });
  byClient.set(db, { day, promise });
  return promise;
}

const waters = (k,q) => k.endsWith('Total') ? [q?.overWater,q?.underWater] : [q?.homeWater,q?.awayWater];
async function readAnchors(db, game, day, cutoff, observedAt, keys) {
  // Order by Reader time, with exact database time as a deterministic tie-break.
  const records = await db`SELECT a.revision, a.game_id, a.board_date, a.payload, selected.markets,
      to_char(a.captured_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS captured_at_exact
    FROM (
      SELECT f.revision, array_agg(m.k ORDER BY m.k) AS markets
      FROM unnest(${keys}::text[]) m(k) CROSS JOIN LATERAL (
        SELECT c.revision FROM nba_analysis_forward_v1 c
        CROSS JOIN LATERAL (SELECT COALESCE(c.payload#>>'{source,quoteObservedAt}',c.payload->>'observedAt')::timestamptz AS at) reader
        WHERE c.game_id=${game.id} AND c.board_date=${game.taipeiDate}
          AND c.captured_at >= ${cutoff}::timestamptz AND c.captured_at < ${observedAt}::timestamptz
          AND reader.at >= ${cutoff}::timestamptz AND reader.at < ${observedAt}::timestamptz
          AND c.payload->'marketAnalyses'->m.k->>'status'='ready'
          AND c.payload->'quotes'->m.k->(CASE WHEN m.k LIKE '%Total' THEN 'overWater' ELSE 'homeWater' END)
            = c.payload->'quotes'->m.k->(CASE WHEN m.k LIKE '%Total' THEN 'underWater' ELSE 'awayWater' END)
        ORDER BY reader.at DESC, c.captured_at DESC, c.revision DESC LIMIT 1
      ) f GROUP BY f.revision
    ) selected JOIN nba_analysis_forward_v1 a ON a.revision=selected.revision`;
  const anchors = {};
  for (const record of records) {
    const p = verified(record, game, observedAt);
    check(taipeiDate(observed(p)) === day && nbaTimestampMicros(observed(p)) < nbaTimestampMicros(observedAt));
    for (const k of record.markets) {
      const market = p.marketAnalyses[k], quote = market.quote, [a,b] = waters(k, quote);
      check(keys.includes(k) && a === b && !anchors[k]);
      const base = market.pointsAdjustment?.base ?? market.distributionCenter ?? market.quantity;
      check(Number.isFinite(base));
      anchors[k] = { quote, observedAt: observed(p), base };
    }
  }
  return anchors;
}

export async function loadPointsHistory({ game, observedAt, now = Date.now(), day, db, quotes } = {}) {
  const unavailable = reason => ({ status: 'unavailable', rows: [], anchors: {}, reason });
  try {
    if (!eligible(game) || !validDate(day) || !Number.isSafeInteger(now) || !Number.isFinite(Date.parse(observedAt))
      || taipeiDate(observedAt) !== day || now - Date.parse(observedAt) > NBA_READER_FRESH_MS
      || nbaTimestampMicros(observedAt) > BigInt(now)*1000n || now >= Date.parse(game.startTime))
      return unavailable('NBA_POINTS_CONTEXT_INVALID');
    const keys = NBA_FORWARD_MARKETS.filter(k => {
      const [a,b] = waters(k, quotes?.[k]);
      return Number.isFinite(a) && Number.isFinite(b) && a !== b;
    });
    const cutoff = day + 'T00:00:00+08:00';
    if (day > FIRST_DAY || keys.length) {
      db ||= sql();
      if (!db) return unavailable('NBA_POINTS_STORAGE_UNAVAILABLE');
    }
    const [rows, anchors] = await Promise.all([
      day > FIRST_DAY ? daily(db, day, cutoff) : [],
      keys.length ? readAnchors(db, game, day, cutoff, observedAt, keys) : {},
    ]);
    check(!rows.some(r => r.gameId === game.id));
    return { status: 'ready', rows, anchors };
  } catch (error) {
    return unavailable(error?.message === 'NBA_POINTS_HISTORY_INVALID' || error?.code === 'NBA_LIVE_HISTORY_INVALID'
      ? 'NBA_POINTS_HISTORY_INVALID' : 'NBA_POINTS_STORAGE_UNAVAILABLE');
  }
}
