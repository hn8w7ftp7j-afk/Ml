import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { canonicalReaderPayload } from '../reader/parser.js';
import { createReaderToken } from '../lib/reader-auth-v2.js';
import { createSessionToken } from '../lib/security.js';

// Runs only against an explicitly supplied local Production build configured
// with the same test secrets and READER_STORE_MEMORY_ONLY=true. Synthetic
// prices must never be sent to the user's Production database.
const origin = process.env.NBA_READER_TEST_ORIGIN;
assert.match(origin || '', /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/);
assert.equal(process.env.READER_STORE_MEMORY_ONLY, 'true');
assert.ok(process.env.SESSION_SECRET && process.env.READER_PAIR_SECRET);
const version = JSON.parse(readFileSync(new URL('../reader/manifest.json', import.meta.url), 'utf8')).version;
const date = '2026-10-05';
const deviceId = 'nba-local-http-test';
const token = await createReaderToken({ deviceId });
const cookie = `mlb_session=${await createSessionToken()}`;
const request = (path, options = {}) => fetch(`${origin}${path}`, { ...options, signal: AbortSignal.timeout(20_000) });
const post = body => request('/api/nba/reader', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'X-Device-Id': deviceId,
    'X-Reader-Version': version, Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, body: JSON.stringify(body),
});
const now = Date.now();
function payload(overrides = {}) {
  const result = { league: 'NBA', version: 'TAI888-READER-DOM-v2.2.0', readerVersion: version, deviceId,
    sourceHost: 'www.tai888.in', pageUrl: 'https://www.tai888.in/newapp/', boardDate: date,
    observedAt: new Date(now).toISOString(), pageActivityAt: new Date(now).toISOString(),
    nbaSourceUpdatedAt: new Date(now).toISOString(), nbaSourceUpdateKind: 'NBA_MARKET_CHANGE',
    expectedGameCount: 1, detectedGameCount: 1, parseIssues: [], games: [{
      awayCode: 'BOS', homeCode: 'CLE', boardDate: date, boardTime: '07:00', marketStatus: 'open',
      fullRunline: { lineSide: 'home', line: '6+50', awayWater: .95, homeWater: .94 },
      fullTotal: { line: '220+50', overWater: .96, underWater: .93 },
      firstHalfRunline: { lineSide: 'home', line: '3平', awayWater: .92, homeWater: .97 },
      firstHalfTotal: { line: '110-20', overWater: .91, underWater: .98 },
    }], ...overrides };
  result.payloadHash = createHash('sha256').update(canonicalReaderPayload(result)).digest('hex');
  return result;
}
assert.equal((await request(`/api/nba/reader?date=${date}`)).status, 401, 'private GET must remain authenticated');
assert.equal((await request('/api/nba/reader', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401, 'unpaired POST must fail');
const body = payload();
const earlier = new Date(now - 5000).toISOString();
assert.equal((await post(payload({ nbaSourceUpdateKind: undefined }))).status, 409, 'source proof is required');
assert.equal((await post(payload({ nbaSourceUpdatedAt: earlier }))).status, 409, 'source timestamp must match the activity');
const onlyFull = payload({ observedAt: earlier, pageActivityAt: earlier,
  nbaSourceUpdatedAt: earlier, nbaSourceUpdateKind: 'DOCUMENT_LOAD',
  games: [{ ...body.games[0], firstHalfRunline: null, firstHalfTotal: null }] });
const partial = await post(onlyFull);
assert.equal(partial.status, 200, await partial.text());
const before = await (await request(`/api/nba/reader?date=${date}`, { headers: { Cookie: cookie } })).json();
assert.equal(before.marketCount, 2);
assert.deepEqual(before.coverage.missingMarkets[0].markets, ['firstHalfRunline', 'firstHalfTotal']);
let response = await post(body); let result = await response.json();
assert.equal(response.status, 200, JSON.stringify(result));
assert.equal(result.gameCount, 1); assert.equal(result.marketCount, 4); assert.equal(result.durable, false);
assert.equal(result.storage, 'process_memory');
response = await request(`/api/nba/reader?date=${date}`, { headers: { Cookie: cookie } }); result = await response.json();
assert.equal(response.status, 200, JSON.stringify(result));
assert.equal(result.league, 'NBA'); assert.equal(result.games[0].fullTotal.line, '220+50');
assert.equal(result.games[0].firstHalfTotal.line, '110-20');
assert.equal(Object.hasOwn(result.games[0], 'first5Total'), false);
assert.equal(result.status, 'fresh');
assert.equal(result.nbaSourceUpdatedAt, body.pageActivityAt);
assert.equal(result.nbaSourceUpdateKind, body.nbaSourceUpdateKind);
assert.equal(result.readerUpdateRequired, false);
assert.equal(result.coverage.missingMarketCount, 0);
const repeat = await post(body);
assert.equal(repeat.status, 200, 'an identical capture acknowledges the previous receipt');
const duplicate = await repeat.json();
assert.equal(duplicate.duplicateCapture, true);
assert.equal(duplicate.observedAt, body.observedAt);
assert.equal((await post(onlyFull)).status, 409, 'older partial data must not overwrite a new full snapshot');
assert.equal((await post(payload({ league: 'MLB' }))).status, 400, 'NBA endpoint must reject baseball');
response = await request(`/api/nba/reader?date=${date}`, { headers: { Cookie: cookie } }); result = await response.json();
assert.equal(result.games[0].firstHalfTotal.line, '110-20');
console.log('NBA Reader local HTTP Production-build flow: middleware, token auth, CORS POST, private GET, prices, first half, replay and isolation PASS (synthetic local data only)');
