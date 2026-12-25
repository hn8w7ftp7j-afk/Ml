import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { GET } from '../app/api/reader/open-dates/route.js';
import { listNbaReaderDates } from '../lib/nba/reader-store.js';
import { loadReaderOpenDates } from '../lib/reader-open-dates.js';
import { listBaseballReaderDates, storeReaderSnapshot } from '../lib/reader-store-v2.js';
import { createSessionToken } from '../lib/security.js';
import { loadSoccerReaderBoardDates } from '../lib/soccer/reader-store.js';

// UTC is still December 24. Every sport's Reader keys use December 25 in Taipei.
const now = Date.parse('2026-12-24T16:00:00Z');
const from = '2026-12-25';
const db = new PGlite();
const statements = [];
const query = async (statement, values) => {
  statements.push(statement);
  return (await db.query(statement, values)).rows;
};
const sql = (parts, ...values) => query(parts.reduce((s, part, i) => s + '$' + i + part), values);
const sources = {
  now,
  baseball: (ids, start) => listBaseballReaderDates(ids, start, { sql }),
  nba: start => listNbaReaderDates(start, { sql }),
  soccer: (id, start) => loadSoccerReaderBoardDates(id, start, { query, ensure: async () => {} }),
};
try {
  await sources.baseball(['MLB'], from);
  await sources.nba(from);
  await db.exec(`
    INSERT INTO sports_baseball_reader_boards_v1
      (league, board_date, observed_at, page_activity_at, checksum, payload, expires_at)
    SELECT id, d, NOW(), NOW(), 'fixture', jsonb_build_object('league', id, 'boardDate', d),
      NOW() + ttl * INTERVAL '1 hour'
    FROM (VALUES ('MLB','2026-12-24',1),('MLB','2026-12-25',1),('MLB','2026-12-26',-1),
      ('MLB','2027-02-01',1),('NPB','2026-12-26',1),('CPBL','2026-12-26',1)) AS fixture(id,d,ttl);
    INSERT INTO sports_nba_reader_boards_v1
      (board_date, observed_at, page_activity_at, source_hash, checksum, payload)
    SELECT d, NOW(), NOW(), 'fixture', 'fixture', jsonb_build_object('league','NBA','boardDate',d,'executable',false)
    FROM (SELECT ('2026-12-24'::date + i)::text AS d FROM generate_series(0,45) i) AS fixture;
    CREATE TABLE sports_soccer_reader_observations_v2 (league TEXT, board_date DATE);
    CREATE TABLE sports_soccer_reader_snapshots_v1 (league TEXT, board_date DATE);
    INSERT INTO sports_soccer_reader_observations_v2 VALUES
      ('EPL','2026-12-24'),('EPL','2026-12-25'),('EPL','2026-12-26'),('EPL','2026-12-27'),
      ('EPL','2027-03-01'),('UCL','2027-02-01');
    INSERT INTO sports_soccer_reader_snapshots_v1 VALUES ('EPL','2026-12-25'),('UCL','2026-12-30');
  `);
  statements.length = 0;
  const nba = Array.from({ length: 45 }, (_, i) =>
    new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10));
  const dates = { MLB: [from, '2027-02-01'], NPB: ['2026-12-26'], CPBL: ['2026-12-26'], KBO: [],
    NBA: nba, EPL: [from, '2026-12-26', '2026-12-27', '2027-03-01'], UCL: ['2026-12-30', '2027-02-01'] };
  assert.deepEqual(await loadReaderOpenDates(null, sources), { ok: true, from, dates, errors: {} });
  assert.equal(statements.filter(s => s.includes('baseball')).length, 1);
  assert(statements.every(s => !/payload|SELECT\s+\*|LIMIT/i.test(s)));
  statements.length = 0;
  assert.deepEqual((await loadReaderOpenDates('MLB', { ...sources, now: now - 1 })).dates,
    { MLB: ['2026-12-24', ...dates.MLB] });
  assert.equal(statements.length, 1);
  const partial = await loadReaderOpenDates(null, { ...sources, nba: () => { throw Error('private details'); } });
  assert.equal(partial.ok, true);
  assert.deepEqual(partial.dates, { ...dates, NBA: [] });
  assert.deepEqual(Object.keys(partial.errors), ['NBA']);
  assert(!JSON.stringify(partial).includes('private details'));
  assert.equal((await loadReaderOpenDates('NBA', { ...sources, nba: () => ['2026-02-31'] })).ok, false);
} finally {
  await db.close();
}

delete process.env.VERCEL;
delete process.env.DATABASE_URL;
delete process.env.DATABASE_V2_URL;
process.env.READER_STORE_MEMORY_ONLY = 'true';
process.env.APP_PASSWORD = 'local-fixture';
process.env.SESSION_SECRET = 'local-fixture-reader-open-dates';
const cookie = 'mlb_session=' + await createSessionToken();
const get = (search, headers = { cookie }) => GET(new Request('http://localhost/api/reader/open-dates' + search, { headers }));
assert.equal((await get('', {})).status, 401);
for (const search of ['?league=', '?league=NHL', '?league=NBA&league=MLB', '?date=2026-12-25'])
  assert.equal((await get(search)).status, 400);
for (const boardDate of ['2099-02-02', '2099-01-01'])
  await storeReaderSnapshot({ league: 'MLB', boardDate, games: [] });
const result = await get('?league=mlb');
assert.equal(result.status, 200);
assert.match(result.headers.get('cache-control'), /no-store/);
assert.deepEqual((await result.json()).dates, { MLB: ['2099-01-01', '2099-02-02'] });
process.env.VERCEL = '1';
assert.equal((await get('?league=MLB')).status, 503, 'no memory fallback on database outage');
console.log('Reader date discovery passed: seven leagues, Taipei rollover, expiry, uncapped dates, isolation, auth and outages.');
