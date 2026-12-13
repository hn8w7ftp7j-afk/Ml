import assert from 'node:assert/strict';
import { GET } from '../app/api/nba/points-comparison/route.js';
import { createSessionToken } from '../lib/security.js';
process.env.APP_PASSWORD = 'points-comparison-test';
process.env.SESSION_SECRET = 'points-comparison-test-session-secret';
const cookie = 'mlb_session=' + await createSessionToken();
const query = (s, auth = true) => new Request('http://localhost/api/nba/points-comparison' + s, { headers: auth ? { cookie } : {} });
assert.equal((await GET(query('?date=2026-12-13', false))).status, 401);
for (const q of ['', '?date=2026-12-13&date=2026-12-14', '?date=2026-02-30', '?date=2026-12-12&scores=100']) {
  const res = await GET(query(q));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get('cache-control'), 'no-store');
}
console.log('NBA points comparison API PASS: authenticated read, date and payload rejection');
