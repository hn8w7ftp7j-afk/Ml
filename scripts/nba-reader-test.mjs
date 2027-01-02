// Synthetic Reader observations exercise intake boundaries without contacting
// Tai888, ESPN, a production database or a production cache.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { register } from 'node:module';
import { canonicalReaderPayload } from '../reader/parser.js';
import { resolveNbaReaderTeam } from '../lib/nba/reader-teams.js';
import { normalizeNbaReaderPayload, nbaReaderPublicView, assertNbaReaderMonotonic } from '../lib/nba/reader.js';
import { loadNbaReaderSnapshot, storeNbaReaderSnapshot } from '../lib/nba/reader-store.js';
import { fractionFor, parseCreditLine } from '../lib/nba/analysis-core/credit-total.js';
import { LEAGUE_IDS } from '../lib/leagues.js';
import { createReaderToken } from '../lib/reader-auth-v2.js';
import { createSessionToken } from '../lib/security.js';

register('./next-route-test-loader.mjs', import.meta.url);
// Only this route fixture replaces the history/diagnostic transports. Keep the
// real intake, authorization, board store and public-view code; never weaken
// the Production helper for an in-memory test. History failure/ordering uses
// the actual helper in market-line-history-ingest-test.mjs.
const historyFixtureModule = 'data:text/javascript,' + encodeURIComponent(`
  import { buildMarketLineHistoryRows } from ${JSON.stringify(new URL('../lib/market-line-history-v1.js', import.meta.url).href)};
  const saved = new Map();
  export async function requireReaderHistorySaved(snapshot) {
    const rows = buildMarketLineHistoryRows(snapshot);
    let inserted = 0;
    for (const row of rows) {
      const key = [row.league, row.board_date, row.game_key, row.observed_at].join('|');
      if (!saved.has(key)) { saved.set(key, row.state_hash); inserted++; }
      else if (saved.get(key) !== row.state_hash) throw Error('synthetic history observation conflict');
    }
    return { configured: true, checked: rows.length, inserted, unchanged: rows.length - inserted, failed: 0 };
  }
`);
register('data:text/javascript,' + encodeURIComponent(`
  export async function resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/app/api/nba/reader/route.js')
      && specifier.endsWith('/lib/reader-history-receipt.js')) {
      return { url: ${JSON.stringify(historyFixtureModule)}, shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/app/api/nba/reader/route.js')
      && specifier.endsWith('/lib/reader-diagnostic-store.js')) {
      return { url: 'data:text/javascript,' + encodeURIComponent('export async function latestNbaQuoteSourceDiagnostic() { return []; }'),
        shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
`), import.meta.url);
const { GET, POST, OPTIONS } = await import('../app/api/nba/reader/route.js');
const now = Date.now(); const deviceId = 'nba-reader-fixture-device';
const previousEnv = Object.fromEntries(['READER_PAIR_SECRET', 'READER_STORE_MEMORY_ONLY', 'APP_PASSWORD', 'SESSION_SECRET', 'VERCEL', 'DATABASE_V2_URL', 'DATABASE_URL'].map(key => [key, process.env[key]]));
delete process.env.VERCEL;
process.env.READER_PAIR_SECRET = 'nba-reader-synthetic-pair-secret';
process.env.READER_STORE_MEMORY_ONLY = 'true';
process.env.APP_PASSWORD = 'nba-reader-synthetic-site-password';
process.env.SESSION_SECRET = 'nba-reader-synthetic-session-secret';
const readerToken = await createReaderToken({ deviceId }); const cookie = `mlb_session=${await createSessionToken()}`;
const boardDate = new Date(now + 86_400_000).toISOString().slice(0, 10);
const laterBoardDate = new Date(now + 172_800_000).toISOString().slice(0, 10);
let checks = 0;
const test = async (name, action) => { await action(); checks++; console.log(`PASS ${name}`); };
function game(overrides = {}) {
  return { awayCode: 'GSW', homeCode: 'LAL', boardDate, boardTime: '07:00', marketStatus: 'open',
    fullRunline: { lineSide: 'away', line: '7+90', awayWater: 0.95, homeWater: 0.96, privateRows: ['must-not-leak-raw'] },
    fullTotal: { line: '220+50', overWater: 0.93, underWater: 0.94 },
    firstHalfRunline: { lineSide: 'home', line: '3-20', awayWater: 0.92, homeWater: 0.91 },
    firstHalfTotal: { line: '110-20', overWater: 0.9, underWater: 0.9 },
    marketStates: { fullRunline: 'AVAILABLE', fullTotal: 'AVAILABLE', firstHalfRunline: 'AVAILABLE', firstHalfTotal: 'AVAILABLE' },
    accountData: 'must-not-leak-account', ...overrides };
}
const statusCounts = value => Object.fromEntries(['openGameCount', 'lockedGameCount', 'unconfirmedGameCount'].map(key => [key, value[key]]));
function mixedAvailabilityGames() {
  const keys = Object.keys(game().marketStates);
  const zero = (boardTime, availabilityEvidence) => game({ boardTime, marketStatus: 'locked',
    ...Object.fromEntries(keys.map(key => [key, null])),
    marketStates: Object.fromEntries(keys.map(key => [key, availabilityEvidence === 'NO_PARSED_MARKETS' ? 'BLOCKED' : 'UNAVAILABLE'])),
    ...(availabilityEvidence === undefined ? {} : { availabilityEvidence }) });
  return [game(), zero('07:05', 'EXPLICIT_SOURCE_LOCK'), zero('07:10', 'NO_PARSED_MARKETS'), zero('07:15')];
}
function payload(overrides = {}) {
  const value = { version: 'TAI888-READER-DOM-v2.2.0', readerVersion: '2.1.28', league: 'NBA', deviceId,
    sourceHost: 'www1.tai888.in', pageUrl: 'https://www1.tai888.in/newapp/#/BB', boardDate,
    observedAt: new Date(now - 1000).toISOString(), pageActivityAt: new Date(now - 1500).toISOString(),
    expectedGameCount: 1, detectedGameCount: 1, games: [game()], parseIssues: [],
    accountToken: 'must-not-leak-top-level', ...overrides };
  value.payloadHash = createHash('sha256').update(canonicalReaderPayload(value)).digest('hex');
  return value;
}
const normalize = body => normalizeNbaReaderPayload(body, { now, deviceId, headerVersion: body.readerVersion });
function rejects(body, code) { assert.throws(() => normalize(body), error => error.code === code, code); }
let requestCount = 0;
function request(body, headers = {}, query = '') {
  const defaults = body ? { Authorization: `Bearer ${readerToken}`, 'Content-Type': 'application/json', 'X-Device-Id': deviceId, 'X-Reader-Version': '2.1.28' } : { cookie };
  return new Request(`https://mlb-positive-ev.vercel.app/api/nba/reader${query ? `?${query}` : ''}`, {
    method: body ? 'POST' : 'GET', headers: { ...defaults, 'X-Forwarded-For': `192.0.2.${++requestCount}`, ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}) });
}

try {
  await test('NBA aliases map provider IDs and remain isolated from baseball', () => {
    for (const [alias, canonical] of [['GSW', 'GS'], ['NYK', 'NY'], ['NOP', 'NO'], ['SAS', 'SA'], ['UTA', 'UTAH'], ['WAS', 'WSH'], ['PHO', 'PHX'], ['BRK', 'BKN']]) assert.equal(resolveNbaReaderTeam(alias).id, resolveNbaReaderTeam(canonical).id);
    assert.equal(resolveNbaReaderTeam('BOS').id, 'nba:espn:team:2');
    assert.equal(resolveNbaReaderTeam('NYY'), null); assert.equal(LEAGUE_IDS.includes('NBA'), false);
    const snapshot = normalize(payload());
    assert.equal(snapshot.games[0].away.abbreviation, 'GS'); assert.equal(snapshot.games[0].awayCode, 'GSW');
    assert.equal(snapshot.games[0].away.id, 'nba:espn:team:9'); assert.equal(snapshot.games[0].home.id, 'nba:espn:team:13');
    rejects(payload({ league: 'MLB' }), 'NBA_READER_LEAGUE_INVALID');
    rejects(payload({ games: [game({ awayCode: 'NYY' })] }), 'NBA_READER_TEAM_INVALID');
    rejects(payload({ games: [game({ awayCode: 'GSW', homeCode: 'GS' })] }), 'NBA_READER_TEAM_INVALID');
  });
  await test('NBA full game and first half preserve ownership without baseball limits', () => {
    const snapshot = normalize(payload()); const row = snapshot.games[0];
    assert.equal(row.fullRunline.line, '7+90'); assert.equal(row.fullRunline.lineSide, 'away');
    assert.equal(row.fullTotal.line, '220+50'); assert.equal(row.firstHalfRunline.lineSide, 'home');
    assert.equal(row.firstHalfTotal.line, '110-20'); assert.equal(snapshot.marketCount, 4);
    assert.equal(Object.hasOwn(row, 'first5Runline'), false); assert.equal(Object.hasOwn(row, 'first5Total'), false);
    rejects(payload({ games: [game({ first5Runline: null })] }), 'NBA_READER_PERIOD_INVALID');
  });
  await test('Spurs giving nine preserves distinct 9-25 and 9.5 contracts for Memphis', () => {
    const fullRunline = { lineSide: 'away', awayWater: 0.95, homeWater: 0.95 };
    function spreadPayload(rawLine, submittedLine) {
      return payload({ games: [game({ awayCode: 'SAS', homeCode: 'MEM', boardTime: '10:30',
        fullRunline: { ...fullRunline, line: submittedLine, rawRows: [`${rawLine} 0.950`, '0.950'] } })] });
    }
    for (const [line, otherLine, homeFraction] of [['9-25', '9.5', 0.25], ['9.5', '9-25', 1]]) {
      const spread = normalize(spreadPayload(line, line)).games[0].fullRunline;
      assert.deepEqual(spread, { ...fullRunline, line });
      const contract = parseCreditLine(spread.line, 'spread');
      assert.equal(fractionFor(9, contract, false), homeFraction, 'Memphis receives the spread and loses by nine');
      assert.equal(fractionFor(9, contract, true), -homeFraction, 'San Antonio gives the spread and wins by nine');
      rejects(spreadPayload(line, otherLine), 'NBA_READER_MARKET_EVIDENCE_MISMATCH');
    }
  });
  await test('older Reader uploads cannot bind another market’s source rows to an NBA spread', async () => {
    for (const key of ['fullRunline', 'firstHalfRunline']) {
      for (const [first, second] of [['大', '小'], ['單', '雙']]) {
        const mixed = game({ [key]: { line: '114平', lineSide: 'away', awayWater: 0.92, homeWater: 0.96,
          rawRows: [`${first}114平 0.920`, `${second} 0.960`] } });
        const body = payload({ games: [mixed] });
        const posted = await POST(request(body));
        assert.equal(posted.status, 409);
        assert.equal((await posted.json()).code, 'NBA_READER_MARKET_EVIDENCE_MISMATCH');
        assert.equal(await loadNbaReaderSnapshot(boardDate), null);
      }
    }
  });
  await test('missing half markets remain partial; unreadable and locked states fail closed', () => {
    const partial = game({ firstHalfRunline: null, firstHalfTotal: null,
      marketStates: { fullRunline: 'AVAILABLE', fullTotal: 'AVAILABLE', firstHalfRunline: 'UNAVAILABLE', firstHalfTotal: 'UNAVAILABLE' } });
    const snapshot = normalize(payload({ games: [partial] })); assert.equal(snapshot.marketCount, 2);
    assert.equal(snapshot.games[0].firstHalfTotal, null); assert.equal(snapshot.executable, false);
    rejects(payload({ games: [game({ firstHalfRunline: null, marketStates: { ...game().marketStates, firstHalfRunline: 'BLOCKED' } })] }), 'NBA_READER_MARKET_BLOCKED');
    rejects(payload({ games: [game({ marketStatus: 'locked' })] }), 'NBA_READER_MARKET_INVALID');
    const locked = game({ marketStatus: 'locked', fullRunline: null, fullTotal: null, firstHalfRunline: null, firstHalfTotal: null,
      marketStates: Object.fromEntries(Object.keys(game().marketStates).map(key => [key, 'UNAVAILABLE'])) });
    assert.equal(normalize(payload({ games: [locked] })).marketCount, 0);
  });
  await test('canonical digest covers NBA half markets and detects tampering', () => {
    const tampered = payload(); tampered.games[0].firstHalfTotal.line = '111-20';
    rejects(tampered, 'NBA_READER_HASH_INVALID');
    const missingHash = payload(); delete missingHash.payloadHash; rejects(missingHash, 'NBA_READER_HASH_INVALID');
    const unknownState = payload({ games: [game({ marketStates: { ...game().marketStates, first5Total: 'AVAILABLE' } })] });
    rejects(unknownState, 'NBA_READER_MARKET_INVALID');
  });
  await test('NBA zero-price availability evidence is bounded, hashed and isolated from priced siblings', () => {
    const keys = Object.keys(game().marketStates);
    const zero = game({ marketStatus: 'locked', ...Object.fromEntries(keys.map(key => [key, null])),
      marketStates: Object.fromEntries(keys.map(key => [key, 'UNAVAILABLE'])) });
    const legacy = normalize(payload({ games: [zero] })).games[0];
    assert.equal(legacy.unavailableReason, 'reader-lock-unverified');
    assert.equal(Object.hasOwn(legacy, 'availabilityEvidence'), false, 'legacy captures keep their original evidence shape');
    const explicit = { ...zero, availabilityEvidence: 'EXPLICIT_SOURCE_LOCK' };
    const confirmed = normalize(payload({ games: [explicit] })).games[0];
    assert.equal(confirmed.availabilityEvidence, 'EXPLICIT_SOURCE_LOCK');
    assert.equal(Object.hasOwn(confirmed, 'unavailableReason'), false);
    const unparsed = { ...zero, availabilityEvidence: 'NO_PARSED_MARKETS',
      marketStates: Object.fromEntries(keys.map(key => [key, 'BLOCKED'])) };
    const snapshot = normalize(payload({ games: [unparsed, game({ boardTime: '07:05' })], expectedGameCount: 2, detectedGameCount: 2 }));
    assert.equal(snapshot.games[0].unavailableReason, 'reader-markets-unparsed');
    assert.deepEqual(snapshot.games[0].marketStates, unparsed.marketStates);
    assert.equal(snapshot.games[0].marketCount, 0);
    assert.equal(snapshot.games[1].marketCount, 4);
    assert.equal(snapshot.games[1].fullTotal.line, '220+50');
    assert.equal(snapshot.marketCount, 4); assert.equal(snapshot.executable, false);
    for (const availabilityEvidence of [null, '', 'LOCKED', 'explicit_source_lock']) {
      rejects(payload({ games: [{ ...zero, availabilityEvidence }] }), 'NBA_READER_MARKET_INVALID');
    }
    for (const availabilityEvidence of ['EXPLICIT_SOURCE_LOCK', 'NO_PARSED_MARKETS']) {
      rejects(payload({ games: [game({ availabilityEvidence })] }), 'NBA_READER_MARKET_INVALID');
      rejects(payload({ games: [{ ...zero, availabilityEvidence, marketStatus: 'open' }] }), 'NBA_READER_MARKET_INVALID');
      rejects(payload({ games: [game({ availabilityEvidence, marketStatus: 'locked' })] }), 'NBA_READER_MARKET_INVALID');
    }
    rejects(payload({ games: [{ ...unparsed, availabilityEvidence: 'EXPLICIT_SOURCE_LOCK' }] }), 'NBA_READER_MARKET_BLOCKED');
    rejects(payload({ games: [{ ...zero, marketStates: unparsed.marketStates }] }), 'NBA_READER_MARKET_BLOCKED');
    const tampered = payload({ games: [explicit] });
    tampered.games[0].availabilityEvidence = 'NO_PARSED_MARKETS';
    rejects(tampered, 'NBA_READER_HASH_INVALID');
    const removed = payload({ games: [explicit] }); delete removed.games[0].availabilityEvidence;
    rejects(removed, 'NBA_READER_HASH_INVALID');
  });
  await test('NBA availability counts distinguish open, confirmed source lock and unconfirmed zero rows', () => {
    const snapshot = normalize(payload({ games: mixedAvailabilityGames(), expectedGameCount: 4, detectedGameCount: 4 }));
    const expected = { openGameCount: 1, lockedGameCount: 1, unconfirmedGameCount: 2 };
    assert.deepEqual(statusCounts(snapshot), expected);
    assert.deepEqual(statusCounts(nbaReaderPublicView(snapshot, { now })), expected);
    assert.equal(snapshot.gameCount, 4); assert.equal(snapshot.marketCount, 4); assert.equal(snapshot.executable, false);
    const old = structuredClone(snapshot);
    for (const key of Object.keys(expected)) delete old[key];
    const before = structuredClone(old);
    assert.deepEqual(statusCounts(nbaReaderPublicView(old, { now })), expected, 'old snapshots gain derived counts without a migration');
    assert.deepEqual(old, before, 'read-time counts do not rewrite old snapshots or checksums');
    Object.assign(old, { openGameCount: 99, lockedGameCount: 99, unconfirmedGameCount: 99 });
    assert.deepEqual(statusCounts(nbaReaderPublicView(old, { now })), expected, 'stored count metadata cannot override retained quote evidence');
    assert.deepEqual(statusCounts(nbaReaderPublicView(null)), { openGameCount: 0, lockedGameCount: 0, unconfirmedGameCount: 0 });
    const malformed = { ...snapshot, games: [game({ fullRunline: null, fullTotal: {}, firstHalfRunline: null, firstHalfTotal: null })] };
    assert.equal(nbaReaderPublicView(malformed, { now }).openGameCount, 0, 'an invalid object is not an available market');
  });
  await test('source, version, device, counts, identity duplicates and time are validated', () => {
    rejects(payload({ sourceHost: 'tai888.in.evil.test', pageUrl: 'https://tai888.in.evil.test/' }), 'NBA_READER_SOURCE_INVALID');
    rejects(payload({ pageUrl: 'http://www1.tai888.in/' }), 'NBA_READER_SOURCE_INVALID');
    rejects(payload({ readerVersion: '2.1.26' }), 'NBA_READER_VERSION_UNSUPPORTED');
    rejects(payload({ version: 'TAI888-READER-DOM-v2.1.0' }), 'NBA_READER_VERSION_UNSUPPORTED');
    rejects(payload({ deviceId: 'another-device' }), 'NBA_READER_DEVICE_INVALID');
    rejects(payload({ detectedGameCount: 2 }), 'NBA_READER_COUNT_INVALID');
    rejects(payload({ boardDate: '2026-02-30' }), 'NBA_READER_DATE_INVALID');
    rejects(payload({ observedAt: '2026-02-30T00:00:00Z' }), 'NBA_READER_TIME_INVALID');
    rejects(payload({ observedAt: `${boardDate}T24:00:00Z` }), 'NBA_READER_TIME_INVALID');
    rejects(payload({ observedAt: new Date(now + 120000).toISOString() }), 'NBA_READER_OBSERVATION_EXPIRED');
    rejects(payload({ pageActivityAt: new Date(now + 6000).toISOString() }), 'NBA_READER_ACTIVITY_EXPIRED');
    rejects(payload({ observedAt: new Date(now - 601000).toISOString() }), 'NBA_READER_OBSERVATION_EXPIRED');
    rejects(payload({ pageActivityAt: new Date(now - 181000).toISOString() }), 'NBA_READER_ACTIVITY_EXPIRED');
    rejects(payload({ games: [game(), game({ awayCode: 'GS' })], detectedGameCount: 2, expectedGameCount: 2 }), 'NBA_READER_DUPLICATE_GAME');
    rejects(payload({ parseIssues: ['conflicting-game'] }), 'NBA_READER_PARSE_CONFLICT');
  });
  await test('snapshots are allowlisted; future board dates retain current source observation', () => {
    const snapshot = normalize(payload()); const text = JSON.stringify(snapshot);
    for (const secret of ['must-not-leak-raw', 'must-not-leak-account', 'must-not-leak-top-level']) assert.equal(text.includes(secret), false);
    assert.equal(snapshot.boardDate, boardDate); assert.equal(nbaReaderPublicView(snapshot, { now }).status, 'fresh');
    assert.equal(nbaReaderPublicView(snapshot, { now: now + 181000 }).status, 'stale');
    assert.equal(nbaReaderPublicView(null, { boardDate }).status, 'waiting');
    const publicView = nbaReaderPublicView(snapshot, { now });
    for (const key of ['deviceId', 'pageUrl', 'clientPayloadHash']) assert.equal(Object.hasOwn(publicView, key), false);
  });
  await test('replay rejection permits a later identical observation and preserves old snapshot', async () => {
    const snapshot = normalize(payload()); const storage = await storeNbaReaderSnapshot(snapshot, { runtimeCache: null });
    assert.deepEqual(storage, { runtimeCache: false, storage: 'process_memory', durable: false });
    assert.equal((await loadNbaReaderSnapshot(boardDate, { runtimeCache: null })).league, 'NBA');
    await assert.rejects(storeNbaReaderSnapshot(snapshot, { runtimeCache: null }), error => error.code === 'NBA_READER_REPLAY');
    assert.equal((await loadNbaReaderSnapshot(boardDate, { runtimeCache: null })).observedAt, snapshot.observedAt);
    const fresh = { ...snapshot, observedAt: new Date(now - 500).toISOString(), pageActivityAt: new Date(now - 750).toISOString() };
    assert.doesNotThrow(() => assertNbaReaderMonotonic(snapshot, fresh));
    await storeNbaReaderSnapshot(fresh, { runtimeCache: null });
  });
  await test('Production never falls back to memory or Runtime Cache when database is missing', async () => {
    process.env.VERCEL = '1'; delete process.env.DATABASE_V2_URL; delete process.env.DATABASE_URL;
    try {
      const snapshot = normalize(payload({ boardDate: laterBoardDate, games: [game({ boardDate: laterBoardDate })] }));
      await assert.rejects(loadNbaReaderSnapshot(boardDate), error => error.code === 'NBA_READER_DATABASE_UNAVAILABLE');
      await assert.rejects(storeNbaReaderSnapshot(snapshot), error => error.code === 'NBA_READER_DATABASE_UNAVAILABLE');
      const result = await GET(request(null, {}, `date=${boardDate}`)); assert.equal(result.status, 503);
      assert.equal((await result.json()).ok, false);
    } finally {
      delete process.env.VERCEL;
      for (const key of ['DATABASE_V2_URL', 'DATABASE_URL']) { if (previousEnv[key] === undefined) delete process.env[key]; else process.env[key] = previousEnv[key]; }
    }
  });
  await test('route requires Reader token/device/CORS POST and site authentication GET', async () => {
    assert.equal((await POST(request(payload(), { Authorization: '' }))).status, 401);
    assert.equal((await POST(request(payload(), { 'X-Device-Id': 'wrong-device' }))).status, 401);
    assert.equal((await POST(request(payload(), { 'X-Reader-Version': '' }))).status, 426);
    assert.equal((await POST(request(payload(), { Origin: 'https://evil.test' }))).status, 403);
    assert.equal((await GET(request(null, { cookie: '' }))).status, 401);
    assert.equal((await GET(request(null, { cookie: '', Authorization: `Bearer ${readerToken}` }))).status, 401);
    assert.equal((await GET(request(null, {}, 'date=2026-02-30'))).status, 400);
    assert.equal((await GET(request(null, {}, 'league=MLB'))).status, 400);
    assert.equal((await OPTIONS(new Request('https://mlb-positive-ev.vercel.app/api/nba/reader', { method: 'OPTIONS', headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } }))).status, 204);
  });
  await test('route POST/GET exposes stored markets with synthetic history receipt; exact duplicate is idempotent', async () => {
    const body = payload({ observedAt: new Date(now).toISOString(), pageActivityAt: new Date(now - 100).toISOString() });
    const posted = await POST(request(body)); const receipt = await posted.json();
    assert.equal(posted.status, 200, receipt.error); assert.equal(receipt.gameCount, 1); assert.equal(receipt.marketCount, 4);
    assert.equal(receipt.executable, false); assert.equal(receipt.durable, false); assert.equal(receipt.matchedGameCount, 0);
    assert.equal(receipt.allRequiredWritesSucceeded, true); assert.equal(receipt.historyTracking.configured, true);
    assert.equal(receipt.historyTracking.failed, 0);
    const duplicate = await POST(request(body)); const duplicateReceipt = await duplicate.json();
    assert.equal(duplicate.status, 200, duplicateReceipt.error); assert.equal(duplicateReceipt.duplicateCapture, true);
    assert.equal(duplicateReceipt.allRequiredWritesSucceeded, true); assert.equal(duplicateReceipt.historyTracking.failed, 0);
    assert.equal(duplicateReceipt.historyTracking.inserted, 0); assert.equal(duplicateReceipt.historyTracking.unchanged, 1);
    assert.equal((await loadNbaReaderSnapshot(boardDate)).observedAt, body.observedAt, 'duplicate must not advance or rewrite stored capture time');
    const response = await GET(request(null, {}, `date=${boardDate}`)); const view = await response.json();
    assert.equal(response.status, 200, view.error); assert.equal(view.league, 'NBA'); assert.equal(view.status, 'fresh');
    assert.equal(view.games[0].firstHalfTotal.line, '110-20'); assert.equal(view.games[0].identityStatus, 'team_mapped_game_unverified');
    assert.equal(Object.hasOwn(view, 'deviceId'), false); assert.equal(response.headers.get('Cache-Control'), 'no-store');
  });
  await test('mixed availability POST, duplicate of old snapshot and GET report the same honest counts', async () => {
    const body = payload({ games: mixedAvailabilityGames(), expectedGameCount: 4, detectedGameCount: 4,
      observedAt: new Date(now + 1000).toISOString(), pageActivityAt: new Date(now + 500).toISOString() });
    const posted = await POST(request(body)), receipt = await posted.json();
    const expected = { openGameCount: 1, lockedGameCount: 1, unconfirmedGameCount: 2 };
    assert.equal(posted.status, 200, receipt.error); assert.deepEqual(statusCounts(receipt), expected);
    assert.equal(receipt.rawGameCount, 4); assert.equal(receipt.matchedGameCount, 0); assert.equal(receipt.executable, false);
    const legacyBody = payload({ ...body, observedAt: new Date(now + 2000).toISOString(), pageActivityAt: new Date(now + 1500).toISOString() });
    const oldSnapshot = normalize(legacyBody);
    for (const key of Object.keys(expected)) delete oldSnapshot[key];
    await storeNbaReaderSnapshot(oldSnapshot);
    const stored = await loadNbaReaderSnapshot(boardDate);
    assert.deepEqual(stored, { ...oldSnapshot, pageActivityAt: body.pageActivityAt, reportedPageActivityAt: legacyBody.pageActivityAt });
    const duplicate = await POST(request(legacyBody)), duplicateReceipt = await duplicate.json();
    assert.equal(duplicate.status, 200, duplicateReceipt.error); assert.equal(duplicateReceipt.duplicateCapture, true);
    assert.deepEqual(statusCounts(duplicateReceipt), expected);
    assert.equal(duplicateReceipt.rawGameCount, 4); assert.equal(duplicateReceipt.matchedGameCount, 0); assert.equal(duplicateReceipt.executable, false);
    const response = await GET(request(null, {}, `date=${boardDate}`)), view = await response.json();
    assert.equal(response.status, 200, view.error); assert.deepEqual(statusCounts(view), expected);
    assert.deepEqual(await loadNbaReaderSnapshot(boardDate), stored, 'duplicate and public enrichment leave the old stored snapshot intact');
  });
  await test('2.1.79+ requires an exact, recent NBA source update and an allowed kind', () => {
    const pageActivityAt = new Date(now - 3000).toISOString();
    for (const readerVersion of ['2.1.79', '2.1.80', '2.1.81', '2.1.82', '2.1.83', '2.1.84', '2.1.85', '2.1.86', '2.1.87', '2.1.88', '2.1.89', '2.1.90', '2.1.91', '2.1.92', '2.1.93', '2.1.94', '2.1.95', '2.1.96', '2.1.97', '2.1.98', '2.2.0', '3.0.0']) {
      const live = { readerVersion, pageActivityAt, nbaSourceUpdatedAt: pageActivityAt };
      for (const nbaSourceUpdateKind of ['DOCUMENT_LOAD', 'NBA_MARKET_CHANGE', 'NBA_QUOTE_RENDER']) {
        const normalized = normalize(payload({ ...live, nbaSourceUpdateKind }));
        assert.equal(normalized.nbaSourceUpdatedAt, pageActivityAt);
        assert.equal(nbaReaderPublicView(normalized, { now }).nbaSourceUpdateKind, nbaSourceUpdateKind);
        assert.equal(nbaReaderPublicView(normalized, { now: now + 178000 }).status, 'stale');
      }
      rejects(payload({ ...live }), 'NBA_READER_SOURCE_UPDATE_INVALID');
      rejects(payload({ ...live, nbaSourceUpdateKind: 'SCAN' }), 'NBA_READER_SOURCE_UPDATE_INVALID');
      rejects(payload({ ...live, nbaSourceUpdateKind: 'DOCUMENT_LOAD', nbaSourceUpdatedAt: new Date(now).toISOString() }),
        'NBA_READER_SOURCE_UPDATE_INVALID');
    }
    const old = normalize(payload({ readerVersion: '2.1.78', pageActivityAt, nbaSourceUpdatedAt: pageActivityAt, nbaSourceUpdateKind: 'DOCUMENT_LOAD' }));
    assert.equal(old.nbaSourceUpdatedAt, undefined, 'legacy metadata cannot opt into verified status');
  });
  await test('legacy rescan preserves source anchor through history, POST, duplicate, GET and an upgrade', async () => {
    const originalAt = new Date(now - 190000).toISOString(), currentAt = new Date(now - 500).toISOString();
    const original = payload({ boardDate: laterBoardDate, games: [game({ boardDate: laterBoardDate })], observedAt: originalAt, pageActivityAt: originalAt });
    await storeNbaReaderSnapshot(normalizeNbaReaderPayload(original, { now: Date.parse(originalAt), deviceId }));
    const scan = payload({ ...original, observedAt: currentAt, pageActivityAt: currentAt });
    for (const duplicate of [false, true]) {
      const response = await POST(request(scan)), receipt = await response.json();
      assert.equal(response.status, 200, receipt.error);
      assert.equal(Boolean(receipt.duplicateCapture), duplicate);
      assert.equal(receipt.status, 'stale'); assert.equal(receipt.readerUpdateRequired, true);
      assert.equal(receipt.observedAt, currentAt); assert.equal(receipt.pageActivityAt, originalAt);
      assert.equal(receipt.historyTracking.inserted, 0, 'scan did not invent a new market update in history');
    }
    const read = async () => (await GET(request(null, {}, `date=${laterBoardDate}`))).json();
    const stale = await read();
    assert.equal(stale.status, 'stale'); assert.equal(stale.pageActivityAt, originalAt);
    assert.equal(stale.readerUpdateRequired, true);
    const legacyDiagnostic = await (await GET(request(null, {}, `date=${laterBoardDate}&diagnostic=1`))).json();
    assert.equal(legacyDiagnostic.observedAt, currentAt);
    assert.equal(legacyDiagnostic.nbaSourceUpdatedAt, null, 'legacy activity cannot become a verified source time');
    const pageActivityAt = new Date(now - 30000).toISOString();
    const live = payload({ ...scan, readerVersion: '2.1.79', observedAt: new Date(now).toISOString(),
      pageActivityAt, nbaSourceUpdatedAt: pageActivityAt, nbaSourceUpdateKind: 'NBA_MARKET_CHANGE' });
    const upgrade = await POST(request(live, { 'X-Reader-Version': live.readerVersion }));
    assert.equal(upgrade.status, 200); assert.equal((await upgrade.json()).status, 'fresh');
    const newer = await read();
    assert.equal(newer.readerUpdateRequired, false); assert.equal(newer.nbaSourceUpdatedAt, pageActivityAt);
    const later = new Date(now + 1000).toISOString();
    const downgrade = await POST(request(payload({ ...scan, observedAt: later, pageActivityAt: later })));
    assert.equal(downgrade.status, 426);
    assert.equal((await downgrade.json()).code, 'NBA_READER_UPDATE_REQUIRED');
    assert.deepEqual(await read(), newer);
  });
  await test('NBA diagnostic separates a recent scan from a three-minute-old source', async () => {
    const date = new Date(now + 3 * 86_400_000).toISOString().slice(0, 10);
    const observedAt = new Date(now - 35_000).toISOString(), source = new Date(now - 181_000).toISOString();
    const current = payload({ readerVersion: '2.1.81', boardDate: date, games: [game({ boardDate: date })],
      observedAt, pageActivityAt: source, nbaSourceUpdatedAt: source, nbaSourceUpdateKind: 'NBA_QUOTE_RENDER' });
    const snapshot = normalizeNbaReaderPayload(current, { deviceId, now: Date.parse(observedAt) });
    await storeNbaReaderSnapshot(snapshot);
    assert.equal(nbaReaderPublicView(snapshot, { now: now - 1000 }).status, 'fresh');
    assert.equal(nbaReaderPublicView(snapshot, { now }).status, 'stale');
    const query = `date=${date}&diagnostic=1`;
    assert.equal((await GET(request(null, { cookie: '' }, query))).status, 401);
    const response = await GET(request(null, {}, query));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, league: 'NBA', boardDate: date, observedAt,
      nbaSourceUpdatedAt: source, failure: null, executable: false });
  });
  console.log(`NBA Reader intake/store/API: ${checks} checks passed (synthetic history transport, not live DB/Production).`);
} finally {
  for (const [key, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
}
