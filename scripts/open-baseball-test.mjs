import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { useOpenBaseball } from '../app/use-open-baseball.js';
import { materializeAllLeagueResult } from '../lib/all-league-result-board.js';
import { capturedReaderContractReady } from '../lib/bet-action-state-v118.js';
import { signReaderProvenance, signMarketGames } from '../lib/market-integrity-v1.js';
import { loadOpenBaseballDays, openBaseballBoard } from '../lib/open-baseball.js';
import { readerGameMarketContentHash, readerGameEvidenceRows } from '../lib/reader-market-revision-v110.js';
import { readerWaitingDisplay } from '../lib/reader-waiting-display.js';
import { normalizeTai888ReaderPayload } from '../lib/tai888-reader-parser-v2.js';
import { canonicalReaderPayload } from '../reader/parser.js';

const env = { MARKET_INTEGRITY_SECRET: 'local-open-baseball-fixture' };
const observedAt = '2026-12-24T22:39:30Z';
const now = Date.parse(observedAt);
const league = 'MLB';
const first = '2026-12-25', second = '2026-12-26';
const teams = {
  MLB: ['PIT', 'MIA', 134, 146, '匹茲堡海盜', '邁阿密馬林魚'],
  NPB: ['G', 'T', 501, 502, '讀賣巨人', '阪神虎'],
  KBO: ['LG', 'KT', 603, 605, 'LG雙子', 'KT巫師'],
  CPBL: ['ACN011', 'ADD011', 701, 702, '中信兄弟', '統一7-ELEVEn獅'],
};
async function fixture(boardDate, gamePk, line = '8+50', league = 'MLB') {
  const [awayCode, homeCode, awayTeamId, homeTeamId, away, home] = teams[league];
  const game = { league, leagueId: league, gamePk, awayTeamId, homeTeamId, gameNumber: 1,
    away, home, gameDate: new Date(boardDate + 'T06:40:00+08:00').toISOString() };
  const payload = { league, version: 'TAI888-READER-DOM-v2.1.0', readerVersion: '2.1.0 FOUR LEAGUE TABS',
    sourceHost: 'www1.tai888.in', pageUrl: 'https://www1.tai888.in/newapp/#/BS', boardDate,
    observedAt, pageActivityAt: observedAt, expectedGameCount: 1, detectedGameCount: 1,
    games: [{ awayCode, homeCode, boardDate, boardTime: '06:40', marketStatus: 'open',
      fullTotal: { line, overWater: 0.94, underWater: 0.94 }, marketStates: { FIRST_HALF_TOTAL: 'BLOCKED' } }] };
  payload.payloadHash = createHash('sha256').update(canonicalReaderPayload(payload)).digest('hex');
  const snapshot = normalizeTai888ReaderPayload(payload, [game], { league, deviceId: 'test-device', receivedAt: observedAt });
  const { readerVersion, payloadHash, rawBoardHash, pageActivityAt } = snapshot;
  const [row] = snapshot.games;
  const evidence = readerGameEvidenceRows(row, pageActivityAt);
  const readerGameMarketHash = readerGameMarketContentHash(evidence);
  const readerProvenance = await signReaderProvenance(league, game, { readerVersion, payloadHash, rawBoardHash,
    boardDate, lineAsOf: pageActivityAt, marketStatus: 'OPEN', readerGameMarketHash }, env);
  const markets = evidence.map(m => ({ ...m, readerGameMarketHash, readerVersion, readerPayloadHash: payloadHash,
    readerRawBoardHash: rawBoardHash, readerBoardDate: boardDate }));
  const games = await signMarketGames(league, [{ ...row, game, readerProvenance, markets }], env);
  const credit = { ...snapshot, games, provider: 'TAI888_READER_AUTO', readerFresh: true, blocked: false };
  const task = { game, actualMarkets: games[0].markets, actualSource: row.source, readerProvenance };
  const result = { game, pitPersistence: { confirmed: true }, context: { game, fetchedAt: observedAt },
    analysis: { readerGameMarketHash, results: [{ ...markets[0], modelEV: 0.01, evCalibration: { actualReaderEligible: true } }] } };
  const board = materializeAllLeagueResult({ total: 1, results: [{ ok: true, task, payload: result }] }, []);
  return { league, date: boardDate, games: [game], credit, board };
}
const one = await fixture(first, 1), two = await fixture(second, 2);
for (const id of ['NPB', 'KBO', 'CPBL']) {
  const day = await fixture(first, 1, '8平', id);
  const result = openBaseballBoard(id, [one, day], now);
  assert.deepEqual(result.items.map(item => [item.game.league, item.status]), [[id, 'done']]);
  assert.equal(openBaseballBoard(id, [{ ...day, board: one.board }], now).items[0].status, 'waiting');
}
const calls = [];
const params = {
  league, dates: [second, first, second, '2026-12-24', '2027-02-01'], now,
  load: async (id, date) => {
    assert.equal(id, league);
    calls.push(date);
    if (date === '2027-02-01') throw Error('private database error');
    return date === first ? one : two;
  },
  previous: (id, date) => date === first ? one.board : [],
};
const days = await loadOpenBaseballDays(params);
assert.deepEqual(calls, [first, second, '2027-02-01']);
const { items, error } = openBaseballBoard(league, days, now);
assert.match(error, /2027-02-01/);
assert.doesNotMatch(error, /private/);
assert.deepEqual(items.map(item => [item.scopeDate, item.status]), [[first, 'done'], [second, 'waiting']]);
const [verified, waiting] = items;
const scored = verified.customData.analysis.results[0];
assert.equal(capturedReaderContractReady(verified, scored, now, verified.scopeAuthority), true);
assert.equal(capturedReaderContractReady(verified, scored, now, waiting.scopeAuthority), false);
assert.equal(readerWaitingDisplay(waiting, waiting.scopeAuthority, now).open, true);
assert.deepEqual(waiting.customMarkets.map(m => m.pick).sort(), ['大8+50', '小8+50'].sort());
assert.deepEqual(openBaseballBoard(league, days, now + 30_000).items.map(item => item.scopeDate), [second]);
assert.equal(openBaseballBoard(league, days, now + 180_001).items.length, 0);
assert.equal(openBaseballBoard('NPB', days, now).items.length, 0);
assert.deepEqual(await loadOpenBaseballDays({ ...params, league: 'NBA' }), []);
assert.deepEqual(await loadOpenBaseballDays({ ...params, active: () => false }), [null, null, null]);
assert.equal(calls.length, 3);
const moved = await fixture(first, 1, '9-20');
const afterMove = openBaseballBoard(league, [{ ...moved, board: [verified] }], now).items[0];
assert.equal(afterMove.status, 'waiting');
assert(!afterMove.customData && !afterMove.readerPayloadHash);
assert(afterMove.customMarkets.every(row => row.pick.includes('9-20')));
const cached = { ...verified, restoredFromCache: true };
assert.equal(openBaseballBoard(league, [{ ...one, board: [cached] }], now).items[0].status, 'waiting');
for (const change of [
  { boardDate: second }, { league: 'NPB' }, { blocked: true }, { readerFresh: false }, { games: [] },
  { games: [...one.credit.games, ...one.credit.games] },
  { games: [{ ...one.credit.games[0], game: { ...one.games[0], homeTeamId: 999 } }] },
  { games: [{ ...one.credit.games[0], markets: one.credit.games[0].markets.slice(0, 1) }] },
]) assert.equal(openBaseballBoard(league, [{ ...one, credit: { ...one.credit, ...change } }], now).items.length, 0);
console.log('Open baseball boards passed: signed credit, multi-day visibility, isolated failures, expiry, PIT and moved prices.');

// Mount the actual hook. No UI nodes are rendered, only visibility events.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { HTMLIFrameElement: class {} };
globalThis.document = Object.assign(new EventTarget(), { nodeType: 9, hidden: false, defaultView: window });
const root = createRoot({ nodeType: 1, tagName: 'DIV', ownerDocument: document, addEventListener() {} });
let snapshot, release;
const events = [];
function Probe({ date, revision, clock, slow, enabled }) {
  snapshot = useOpenBaseball({ enabled, league, scope: { dates: [date], revision }, now: clock,
    load: async (id, day) => {
      events.push([id, day, revision]);
      if (slow) await new Promise(resolve => { release = resolve; });
      return day === first ? one : two;
    }, previous: () => [] });
  return null;
}
function render(date, revision, options = {}) {
  return act(async () => root.render(createElement(Probe, { date, revision, clock: now, enabled: true, ...options })));
}
try {
  await render(first, 0, { slow: true });
  await render(second, 0);
  await act(async () => release());
  assert.equal(snapshot.items[0].scopeDate, second, 'a late first-day result must be discarded');
  await render(second, 0, { clock: now + 181_000 });
  assert.equal(snapshot.items.length, 0);
  assert.equal(events.length, 2, 'clock renders cannot cause requests');
  await render(second, 1, { slow: true });
  await render(second, 2);
  await render(second, 3);
  assert.equal(events.length, 3);
  await act(async () => release());
  assert.deepEqual(events[3], [league, second, 3], 'coalesce overlapping polls and use latest callbacks');
  document.hidden = true;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(events.length, 4);
  document.hidden = false;
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  assert.equal(events.length, 5);
  await render(second, 3, { enabled: false });
  assert.equal(snapshot.items.length, 0);
  assert.equal(snapshot.loading, false);
} finally {
  await act(async () => root.unmount());
}
console.log('Open baseball hook passed: stale responses, callback updates, refresh coalescing, visibility and active scope.');
