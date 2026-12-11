import assert from 'node:assert/strict';
import { register } from 'node:module';
import { PGlite } from '@electric-sql/pglite';
import { nbaBetAnalysisFixture } from './fixtures/nba-bet-analysis-evidence.mjs';
import { nbaCaptureRevision } from '../lib/nba/forward-validation.js';
import { createSessionToken } from '../lib/security.js';

// The route's only SQL transport is replaced by an isolated PostgreSQL database.
const db = new PGlite();
const sql = [];
globalThis.__nbaReferenceSql = async (strings, ...params) => {
  const statement = strings.reduce((s, part, i) => s + (i ? '$' + i : '') + part, '');
  sql.push(statement);
  return (await db.query(statement, params)).rows;
};
const adapter = 'data:text/javascript,' + encodeURIComponent('export const neon = () => globalThis.__nbaReferenceSql');
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s,c,next) {
  if (s === '@neondatabase/serverless' && c.parentURL?.endsWith('/lib/nba/bet-reference-store.js'))
    return { url: ${JSON.stringify(adapter)}, shortCircuit: true };
  return next(s,c);
}`), import.meta.url);
const api = await import('../app/api/nba/bet-references/route.js');
assert.deepEqual(Object.keys(api).filter(key => /^[A-Z]+$/.test(key)), ['GET']);
Object.assign(process.env, { APP_PASSWORD: 'fixture', SESSION_SECRET: 'reference-fixture', DATABASE_V2_URL: 'postgres://isolated.invalid/reference' });
const cookie = 'mlb_session=' + await createSessionToken();
const { record: original, capture } = nbaBetAnalysisFixture();
const { analysisRevision, ...record } = original;
const id = record.id;
const missing = '00000000-1111-4111-8111-111111111111';
const request = (q = 'ids=' + id, auth = true) => api.GET(new Request('https://fixture.invalid/api/nba/bet-references?' + q,
  { headers: auth ? { cookie } : {} }));
const lookup = async (ids = [id]) => {
  const response = await request('ids=' + ids.join(','));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const data = await response.json();
  assert.deepEqual(Object.keys(data), ['ok','references']);
  assert.equal(data.ok, true);
  assert.deepEqual(data.references.map(r => r.id), ids);
  return data.references.map(r => r.reference);
};
const putRecord = (patch = {}, recordedAt = record.recordedAt, boardDate = record.date) => db.query(
  'INSERT INTO nba_manual_bet_records_v1 VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO UPDATE SET payload=$3, recorded_at=$4,board_date=$2',
  [id, boardDate, { ...record, ...patch }, recordedAt]);
const putCapture = (at = capture.captured_at_exact, payload = capture.payload, revision = nbaCaptureRevision(payload), gameId = capture.game_id, date = record.date) =>
  db.query('INSERT INTO nba_analysis_forward_v1 VALUES ($1,$2,$3,$4,$5)', [revision,gameId,date,at,payload]);
const alternative = key => ({ ...capture.payload, engineVersion: key });
try {
  assert.equal((await request(undefined, false)).status, 401);
  for (const q of ['', 'ids=bad', 'ids='+id+'&league=MLB', 'ids='+id+'&ids='+id, 'ids='+id+','+id,
    'ids=' + Array.from({ length: 17 }, (_, n) => id.slice(0,-2) + String(n).padStart(2, '0')).join(',')]) {
    assert.equal((await request(q)).status, 400);
  }
  assert.equal(sql.length, 0);
  assert.equal((await request()).status, 503);
  await db.exec(`
    CREATE TABLE nba_manual_bet_records_v1(id text PRIMARY KEY, board_date text, payload jsonb, recorded_at timestamptz);
    CREATE TABLE nba_analysis_forward_v1(revision text PRIMARY KEY, game_id text, board_date text, captured_at timestamptz, payload jsonb);
    CREATE INDEX ON nba_analysis_forward_v1(game_id, captured_at);
  `);
  await putRecord();
  assert.deepEqual(await lookup(), [null]);
  await putCapture();
  const expected = { status:'HISTORICAL_REFERENCE', S:8, W:4.57, R:2.5, modelVersion:capture.payload.modelVersion,
    engineVersion:capture.payload.engineVersion, revision:analysisRevision, capturedAt:capture.captured_at_exact };
  assert.deepEqual(await lookup([missing, id]), [null, expected]);
  for (const patch of [
    { status:'CANCELLED' }, { id:missing }, { source:'UNKNOWN' }, { line:'0+25' }, { stake: 2 },
    { side:'home' }, { marketKey:'firstHalfRunline' }, { marketKey:'fullTotal' }, { water:.97 }, { home:'fake' },
    { analysisLinkStatus:'MISSING' }, { analysisEvidence:{} }, { analysisRevision },
    { recordedAt:record.startTime }, { recordedAt:'invalid' }, { date:'2025-01-01' }
  ]) {
    await putRecord(patch);
    assert.deepEqual(await lookup(), [null], JSON.stringify(patch));
  }
  await putRecord({}, record.startTime);
  assert.deepEqual(await lookup(), [null]);
  await putRecord({}, capture.captured_at_exact.replace('234Z','233Z'));
  assert.deepEqual(await lookup(), [null]);
  await putRecord({}, capture.captured_at_exact);
  assert.deepEqual(await lookup(), [expected]);
  const later = record.recordedAt.replace('.000Z','.000001Z');
  await putRecord({}, later);
  await putCapture(later, alternative('too late by one microsecond'));
  await putCapture(record.recordedAt, alternative('other game'), undefined, 'nba:espn:game:111');
  await putCapture(record.recordedAt, alternative('other date'), undefined, capture.game_id, '2025-03-01');
  assert.deepEqual(await lookup(), [expected]);
  const newer = alternative('newest');
  await putCapture(record.recordedAt, newer);
  assert.deepEqual(await lookup(), [{ ...expected, engineVersion:newer.engineVersion,
    revision:nbaCaptureRevision(newer), capturedAt:record.recordedAt.replace('.000Z','.000000Z') }]);
  await putCapture(record.recordedAt, alternative('tie'));
  assert.deepEqual(await lookup(), [null]);
  await db.exec('TRUNCATE nba_analysis_forward_v1');
  await putCapture();
  const changed = structuredClone(newer);
  changed.quotes.fullRunline.awayWater = .99;
  changed.marketAnalyses.fullRunline.quote.awayWater = .99;
  await putCapture(record.recordedAt, changed);
  assert.deepEqual(await lookup(), [null], 'no searching back for a more favorable revision');
  await db.exec('TRUNCATE nba_analysis_forward_v1');
  await putCapture(capture.captured_at_exact, newer, capture.revision);
  assert.deepEqual(await lookup(), [null], 'tampered hash');
  await db.exec('TRUNCATE nba_analysis_forward_v1');
  const unscored = structuredClone(newer);
  unscored.marketAnalyses.fullRunline.sides.away.robustExpectedNet = null;
  Object.assign(unscored.forwardSelection.markets.fullRunline.away,
    { S:null, R:null, reason:'missing_valid_stress_score', selected:false });
  await putCapture(capture.captured_at_exact, unscored);
  assert.deepEqual(await lookup(), [{ ...expected, revision:nbaCaptureRevision(unscored), engineVersion:unscored.engineVersion, S:null, R:null }]);
  await db.exec('TRUNCATE nba_analysis_forward_v1');
  await putRecord({ line:'0+25' });
  const pickem = structuredClone(newer);
  pickem.quotes.fullRunline.line = pickem.marketAnalyses.fullRunline.quote.line = '0+25';
  await putCapture(capture.captured_at_exact, pickem);
  assert.deepEqual(await lookup(), [null]);
  await putRecord();
  await db.exec('TRUNCATE nba_analysis_forward_v1');
  await putCapture(capture.captured_at_exact, { ...newer, excess: 'x'.repeat(460000) });
  assert.equal((await request()).status, 503);
  assert.ok(sql.every(q => /^SELECT/.test(q) && !/\b(?:CREATE|ALTER|INSERT|UPDATE|DELETE|TRUNCATE)\b/i.test(q)));
  let status;
  for (let n = 0; n < 121 && status !== 429; n++) status = (await request('ids=bad')).status;
  assert.equal(status, 429);
  console.log('PASS NBA legacy references: authenticated read-only route + PostgreSQL, exact contract, timestamp ties, no look-ahead or verified attribution');
} finally {
  await db.close();
  delete globalThis.__nbaReferenceSql;
}
