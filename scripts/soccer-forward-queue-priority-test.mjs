import assert from 'node:assert/strict';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { soccerDate } from '../lib/soccer/contracts.js';
import { SOCCER_FORWARD_POLICY, soccerForwardHash } from '../lib/soccer/forward-validation.js';

// Exercise the production selection SQL against isolated PostgreSQL. These are
// queue fixtures only, never analysis evidence. Stop before loading an original,
// contacting any provider or appending an evaluation.
const fixture = await soccerSqlFixture(), { db } = fixture;
const saved = [process.env.DATABASE_URL, process.env.DATABASE_V2_URL, globalThis.fetch];
process.env.DATABASE_URL = 'postgres://fixture.invalid/forward-priority';
delete process.env.DATABASE_V2_URL;
globalThis.fetch = async () => assert.fail('queue fixture must stay offline');
try {
  const { ensureSoccerForwardProtocol } = await import('../lib/soccer/forward-validation-service.js');
  const { collectSoccerForwardResults } = await import('../lib/soccer/forward-result-collector.js');
  const protocol = await ensureSoccerForwardProtocol();
  const day = 86400000, iso = ms => new Date(ms).toISOString();
  const now = Date.parse(soccerDate(protocol.activatedAt) + 'T12:00:00+08:00') + 40 * day;
  const today = soccerDate(now), past = soccerDate(now - 30 * day);
  const pending = SOCCER_FORWARD_POLICY.resultCheckDedupWindowMs;
  const evaluated = SOCCER_FORWARD_POLICY.settledResultRecheckIntervalMs;
  const byId = new Map();
  async function seed(name, league, kickoff, history = [], date = today) {
    const id = soccerForwardHash(name), revision = soccerForwardHash(['original', name]);
    const gameId = 'soccer:' + league + ':' + (100 + byId.size);
    const payload = { evidence: { game: { startTime: kickoff } }, label: '測試' + name };
    const original = await db.query(`INSERT INTO sports_soccer_analysis_v1
      (league,game_id,analysis_hash,observed_at,payload) VALUES ($1,$2,$3,$4,$5::jsonb)
      RETURNING octet_length(payload::text) AS bytes`, [league, gameId, revision, iso(now - 35 * day), JSON.stringify(payload)]);
    await db.query(`INSERT INTO sports_soccer_forward_captures_v1
      (capture_id,protocol_version,league,game_id,board_date,period,variant,model_hash,analysis_revision)
      VALUES ($1,$2,$3,$4,$5,'REGULATION_FT','BASELINE',$6,$7)`,
    [id, protocol.version, league, gameId, date, soccerForwardHash('model'), revision]);
    for (const [age, status, suffix] of history) {
      await db.query(`INSERT INTO sports_soccer_forward_result_checks_v1
        (check_id,capture_id,checked_at,payload) VALUES ($1,$2,$3,$4::jsonb)`,
      [id + suffix, id, iso(now - age), JSON.stringify({ status })]);
    }
    byId.set(id, { name, league, gameId, revision, date, bytes: original.rows[0].bytes });
  }
  const old = iso(now - 30 * day), started = iso(now - 1), upcoming = iso(now + 1);
  // A long prefix of future receipts must not hide due work behind LIMIT.
  for (let n = 0; n < 28; n++) await seed('future' + n, 'epl', upcoming);
  await seed('exact-kickoff', 'ucl', iso(now));
  await seed('future-retry', 'ucl', upcoming, [[2 * day, 'PENDING', 'a']]);
  await seed('older-retry', 'epl', old, [[day, 'EVALUATED', 'a']], past);
  await seed('just-started', 'ucl', started);
  await seed('pending-ready', 'epl', old, [[pending, 'PENDING', 'a']], past);
  await seed('pending-early', 'epl', old, [[pending - 1, 'PENDING', 'a']], past);
  await seed('unseen-old', 'epl', old, [], past);
  await seed('evaluated-ready', 'ucl', old, [[evaluated, 'EVALUATED', 'a']], past);
  await seed('evaluated-early', 'ucl', old, [[evaluated - 1, 'EVALUATED', 'a']], past);
  // Noncanonical timestamps reach the collector for explicit diagnostics,
  // never a SQL cast or a source request based on the malformed value.
  await seed('offset', 'epl', upcoming.replace('Z', '+00:00'));
  await seed('bad-date', 'ucl', 'bad-time');
  await seed('missing-time', 'epl', null);
  await seed('today-unchecked', 'epl', started);
  await seed('recent-supersedes', 'epl', old, [[1, 'PENDING', 'a'], [day, 'EVALUATED', 'b']], past);
  await seed('tie-ready', 'ucl', started, [[pending, 'PENDING', 'z'], [pending, 'EVALUATED', 'a']]);
  await seed('tie-wait', 'ucl', started, [[pending, 'EVALUATED', 'z'], [pending, 'PENDING', 'a']]);
  await seed('pre-protocol', 'epl', iso(now - 41 * day), [], soccerDate(now - 41 * day));
  await seed('tomorrow', 'ucl', iso(now + day), [], soccerDate(now + day));

  async function verify(scope, limit, expected) {
    const stop = new Error('queue inspected');
    let selected;
    const query = async (sql, params) => {
      const { rows } = await db.query(sql, params);
      if (!/FROM\s+sports_soccer_forward_captures_v1\b/i.test(sql)) return rows;
      selected = rows.map(row => {
        const original = byId.get(row.capture_id);
        assert.ok(original);
        assert.deepEqual([row.league, row.game_id, row.board_date, row.analysis_revision, Number(row.payload_bytes)],
          [original.league, original.gameId, original.date, original.revision, original.bytes]);
        return original.name;
      });
      throw stop;
    };
    await assert.rejects(collectSoccerForwardResults(scope, { query, now: () => now, receiptLimit: limit }),
      error => error === stop);
    assert.deepEqual(selected, expected, 'first unprocessed receipts, then oldest due checks, including one lookahead');
  }
  const unseen = ['just-started', 'unseen-old', 'offset', 'bad-date', 'missing-time', 'today-unchecked'];
  const retry = ['older-retry', 'evaluated-ready', 'pending-ready', 'tie-ready'];
  for (const n of [1, 5, 6, 8, 12, 25]) await verify(null, n, [...unseen, ...retry].slice(0, n + 1));
  await verify({ league: 'epl', from: past, through: today }, 12,
    ['unseen-old', 'offset', 'missing-time', 'today-unchecked', 'older-retry', 'pending-ready']);
  await verify({ league: 'ucl', date: today }, 12, ['just-started', 'bad-date', 'tie-ready']);
  await verify({ date: past }, 12, ['unseen-old', 'older-retry', 'evaluated-ready', 'pending-ready']);
  await verify({ date: soccerDate(now + day) }, 12, []);
  console.log('PASS PostgreSQL forward queue: activation range, exact order and limits, both leagues, same-time checks, retry windows, kickoff and malformed dates');
} finally {
  if (saved[0] === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved[0];
  if (saved[1] === undefined) delete process.env.DATABASE_V2_URL; else process.env.DATABASE_V2_URL = saved[1];
  globalThis.fetch = saved[2];
  await fixture.close();
}
