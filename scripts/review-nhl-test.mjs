import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nhlReaderEvidencePayload } from '../reader/parser.js';
import { nhlContentHash } from '../lib/nhl/context.js';
import { validateNhlCapture } from '../lib/nhl/reader.js';
import { expandNhl, resolve, grade } from '../lib/review/nhl.js';
import { readOriginals } from '../lib/review/archives.js';
import { directions } from '../lib/review/worker.js';

// Offline fixtures exercise the production wire formatter, ingress validator,
// JSONB key-order roundtrip, official normalizers and review adapter.
const boardDate = '2026-10-13';
const observedAt = '2026-10-12T19:00:00.000Z';
export function snapshot({ time = observedAt, water = '0.950', locked = false, extra = [] } = {}) {
  const game = { boardDate, boardTime: '07:00', awayRaw: 'BOS 棕熊', homeRaw: 'TOR 楓葉[主]',
    awayCode: 'BOS', homeCode: 'TOR', awayAbbrev: 'BOS', homeAbbrev: 'TOR', awayTeamId: 6, homeTeamId: 10,
    teamEvidence: ['BOS 棕熊', 'TOR 楓葉[主]'], marketStatus: locked ? 'locked' : 'open', rawMarketEvidence: [
      { key: 'runline', label: '讓球', rawRows: ['1 + 50 ' + water, '0.930'] },
      { key: 'total', label: '大小盤', rawRows: ['小 0.91', '6 - 50 大 0.970'] },
      ...extra,
    ] };
  const reader = nhlReaderEvidencePayload({ league: 'NHL', observedAt: time, boardDate, games: [game],
    pageUrl: 'https://www1.tai888.in/newapp/', pageLeagueLabel: '聯盟：NHL美式冰球--包括加時與點球(1)', readerVersion: '2.1.95' });
  const input = validateNhlCapture(reader, { now: Date.parse(time) });
  assert.ok(input.ok, JSON.stringify(input.errors));
  const payload = { ...input.payload, deviceId: 'not-for-public-review' };
  const jsonb = JSON.parse(JSON.stringify(payload), (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value);
  return { payload: jsonb, record_key: boardDate, observed_at: time, revision: nhlContentHash(payload),
    created_at: new Date(Date.parse(time) + 1000).toISOString() };
}
const first = snapshot({ extra: [
  { key: 'moneyline', label: '獨贏', rawRows: ['1.150', '0.750'] },
  { key: 'unclassified-0', label: '單雙', rawRows: ['雙 0.950', '單 0.940'] },
] });
const [row] = expandNhl(first);
assert.equal(row.integrity.ok, true);
assert.equal(row.gameKey, '07:00|BOS|TOR');
assert.equal(row.observedAt, observedAt);
assert.equal(JSON.stringify(row).includes('not-for-public-review'), false);
assert.deepEqual(row.markets.flatMap(m => m.directions.map(d => [d.side, d.pick, d.water])), [
  ['away', 'BOS讓1+50', .95], ['home', 'TOR受讓1+50', .93],
  ['over', '大6-50', .97], ['under', '小6-50', .91],
  ['away', 'BOS獨贏', 1.15], ['home', 'TOR獨贏', .75], ['even', '雙', .95], ['odd', '單', .94],
]);
const [later] = expandNhl(snapshot({ time: '2026-10-12T20:00:00Z', water: '0.96' }));
assert.equal(later.gameKey, row.gameKey);
assert.notEqual(later.recordId, row.recordId);
assert.equal(later.markets[0].directions[0].water, .96);
assert.deepEqual(later.markets.map(m => m.status), ['AVAILABLE', 'AVAILABLE', 'NOT_CAPTURED', 'NOT_CAPTURED']);
for (const mutation of [
  item => { item.payload.games[0].homeTeamId = 6; },
  item => { item.payload.sourceHash = '0'.repeat(64); },
  item => { item.revision = '0'.repeat(64); },
  item => { item.payload.deviceId = 'other-device'; },
  item => { item.record_key = '2026-10-14'; },
  item => { item.observed_at = '2026-10-12T18:00:00Z'; },
  item => { item.payload.league = 'NBA'; },
]) {
  const damaged = structuredClone(first);
  mutation(damaged);
  assert.equal(expandNhl(damaged)[0].integrity.ok, false);
}
const raw = { id: 2026020001, season: 20262027, gameType: 2, startTimeUTC: '2026-10-12T23:00:00Z',
  gameState: 'OFF', gameScheduleState: 'OK', gameOutcome: { lastPeriodType: 'REG' },
  awayTeam: { id: 6, abbrev: 'BOS', score: 1 }, homeTeam: { id: 10, abbrev: 'TOR', score: 0 } };
const goal = { teamAbbrev: { default: 'BOS' } };
const report = { ...raw, summary: { scoring: [1, 2, 3].map(number =>
  ({ periodDescriptor: { number, periodType: 'REG' }, goals: number === 1 ? [goal] : [] })) } };
function context(games = [raw], landing = report) {
  const calls = [];
  const now = Date.parse('2026-10-13T03:00:00Z');
  return { now, clock: () => now, cache: new Map(), calls, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, 'manual');
    assert.ok(url.startsWith('https://api-web.nhle.com/v1/'));
    return { ok: true, status: 200, json: async () => url.includes('/schedule/') ? { games } : landing };
  } };
}
const ctx = context();
const [result, repeated] = await Promise.all([resolve(row, ctx), resolve(later, ctx)]);
assert.deepEqual(result, repeated);
assert.equal(result.status, 'FINAL', result.reason);
assert.equal(ctx.calls.length, 2);
const reviewed = grade(row, JSON.parse(JSON.stringify(result)));
assert.equal(reviewed.length, 8);
assert.ok(reviewed.every(item => item.status === 'UNVERIFIED' && !('net' in item) && !('outcome' in item)));
assert.match(reviewed[0].note, /正規 1：0 \+50%/);
assert.match(reviewed[1].note, /正規 1：0 -50%/);
assert.equal(grade(later, result).length, 6);
assert.equal(grade(later, result)[5].water, null);
assert.equal(grade(expandNhl(snapshot({ locked: true }))[0], result)[0].reason, 'NHL_LOCKED');
assert.equal(grade(expandNhl({ ...first, created_at: raw.startTimeUTC })[0], result)[0].reason, 'NHL_NOT_PREGAME');
assert.equal(grade(expandNhl(snapshot({ time: raw.startTimeUTC }))[0], result)[0].reason, 'NHL_NOT_PREGAME');
const [mutated] = expandNhl(first);
mutated.markets[0].directions[0].water = 1.5;
assert.equal(grade(mutated, result)[0].note, undefined);
assert.equal(grade(row, { ...result, league: 'NBA' })[0].note, undefined);
assert.equal(grade(row, { ...result, final: { away: 5, home: 0 } })[0].note, undefined);
assert.equal(grade(row, { ...result, full: [0, 1] })[0].note, undefined);
const shootout = { ...raw, gameOutcome: { lastPeriodType: 'SO' } };
const extra = await resolve(row, context([shootout], { ...shootout, summary: { scoring:
  report.summary.scoring.map(period => ({ ...period, goals: [] })) } }));
assert.equal(extra.status, 'FINAL');
assert.match(grade(row, extra)[0].note, /正規 0：0 -100%，點球後 1：0 \+50%/);
assert.equal((await resolve(row, context([raw, { ...raw, id: 2026020002 }]))).reason, 'NHL_AMBIGUOUS_SCHEDULE');
assert.equal((await resolve(row, context([{ ...raw, startTimeUTC: '2026-10-12T23:30:00Z' }]))).reason, 'NHL_START_CONFLICT');
assert.equal((await resolve(row, context([{ ...raw, gameScheduleState: 'PPD' }]))).status, 'UNVERIFIED');
assert.equal((await resolve(row, context([raw], { ...report, id: 2026020002 }))).status, 'UNVERIFIED');
assert.equal((await resolve(row, context([raw], raw))).status, 'UNVERIFIED');
const future = { ...context(), now: Date.parse(observedAt) };
assert.equal((await resolve(row, future)).status, 'PENDING');
assert.equal(future.calls.length, 1);
const unavailable = { ...context(), fetchImpl: async () => ({ status: 403, ok: false }) };
assert.equal((await resolve(row, unavailable)).reason, 'NHL_SOURCE_FORBIDDEN');
// Retained official response, synthetic Reader board and mock schedule only.
const archived = JSON.parse(readFileSync(new URL('./fixtures/nhl/landing-2023020001.json', import.meta.url)));
const day = '2023-10-11', seen = '2023-10-10T20:00:00Z';
const oldCapture = validateNhlCapture(nhlReaderEvidencePayload({ ...first.payload, boardDate: day, observedAt: seen,
  games: [{ boardDate: day, boardTime: '05:30', awayRaw: 'NSH 掠奪者', homeRaw: 'TBL 閃電[主]',
    awayCode: 'NSH', homeCode: 'TBL', awayAbbrev: 'NSH', homeAbbrev: 'TBL', awayTeamId: 18, homeTeamId: 14,
    teamEvidence: ['NSH 掠奪者', 'TBL 閃電[主]'], rawMarketEvidence: [
      { key: 'total', label: '大小盤', rawRows: ['大6平 0.90', '小 0.93'] },
      { key: 'unclassified-0', label: '單雙', rawRows: ['單 0.90', '單 0.91'] },
    ] }] }), { now: Date.parse(seen) });
assert.ok(oldCapture.ok, JSON.stringify(oldCapture.errors));
const [oldRow] = expandNhl({ record_key: day, observed_at: seen, created_at: seen,
  payload: oldCapture.payload, revision: nhlContentHash(oldCapture.payload) });
const historical = await resolve(oldRow, context([archived], archived));
assert.equal(historical.status, 'FINAL', historical.reason);
assert.deepEqual(historical.full, [3, 5]);
assert.equal(grade(oldRow, historical)[1].score, '3：5');
assert.equal(grade(oldRow, historical).at(-1).reason, 'NHL_QUOTE_UNPARSED');
// The worker must keep the original receipt and redact device and payload
// details, even when PostgreSQL changes timestamp precision and key order.
const sql = async () => [{ ...first, ordinal: 1, rid: '177', game_key: row.gameKey,
  observed_at: observedAt.replace('.000Z', '.000000Z'), created_at: first.created_at.replace('.000Z', '.000555Z') }];
const rows = await readOriginals(sql, [{ league: 'NHL', rid: '177' }], ctx.now);
const reordered = JSON.parse(JSON.stringify(result), (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).reverse()) : value);
const items = directions(rows.get('177'), reordered);
assert.equal(items.length, 8);
assert.ok(items.every(item => item.status === 'UNVERIFIED' && item.net === null && item.outcome === null && item.note));
assert.ok(!JSON.stringify(items).includes('not-for-public-review'));
console.log('NHL review fixtures passed: Reader, quote history, pregame cutoff, official identity, regulation/SO, no unverified P&L');
