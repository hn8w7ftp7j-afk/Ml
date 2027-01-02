import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { parseSoccerCapture, canonicalSoccerPayload } from '../reader/soccer-parser.js';
import { soccerJournalHash } from '../lib/soccer/journal.js';
import { soccerReviewRow, prepareSoccerRows, resolve, grade } from '../lib/review/soccer.js';

const start = '2026-12-20T15:00:00.000Z', now = Date.parse(start) + 3 * 3600000;
const at = '2026-12-20T13:00:00.000Z';
const captureRow = (handicap, total, ml = ['主勝 -', '和 -', '客勝 -']) => ({ cells: [
  { pair: ['12-20', '23:00'] }, { pair: ['Arsenal', 'Chelsea[主]'] }, { pair: handicap }, { pair: total }, { pair: ml },
] });
const main = captureRow(['0.95', '1-50 0.91'], ['大3+50 0.95', '小 0.89'], ['主勝 1.20', '和 3.55', '客勝 2.23']);
const alternative = captureRow(['0.94', '1.5 0.84'], ['大3平 0.92', '小 0.93']);
const firstHalf = captureRow(['0.90', '0.5 0.90'], ['大0.5 0.85', '小 0.95']);
export function dbRow(league = 'EPL', flags = {}) {
  const label = league === 'EPL' ? '英超' : '歐冠';
  const tables = [
    { sectionTitle: label + (flags.unknown ? '' : ' 全場'),
      headers: flags.unknown ? ['時間','主客隊伍','讓球','大小盤','獨贏','單雙','備註'] : ['時間','主客隊伍','全場讓球','全場大小','全場獨贏'],
      rows: [main, alternative] },
    { sectionTitle: label, headers: ['時間','主客隊伍','上半讓球','上半大小','','單雙','備註'], rows: [firstHalf] },
  ];
  const p = parseSoccerCapture({ league, pageLeagueLabel: label, sourceHost: 'www.tai888.in', pageUrl: 'https://www.tai888.in/newapp/',
    observedAt: flags.at || at, tables }, new Date(at));
  assert.deepEqual(p.parseIssues, []);
  p.deviceId = 'fixture-reader-only';
  p.contentHash = createHash('sha256').update(canonicalSoccerPayload(p)).digest('hex');
  const [game] = p.games;
  return { league, board_date: p.boardDate, game_key: [game.boardTime, game.awayKey, game.homeKey].join('|'),
    game: structuredClone(game), payload: p, observation_id: soccerJournalHash(p), content_hash: p.contentHash,
    observed_at: p.observedAt, received_at: p.observedAt, persisted_at: p.observedAt };
}

// Synthetic ESPN responses pass through the same normalizers and identity admission as production.
export function context(league, flags = {}) {
  const scope = league === 'EPL' ? { id: '700', slug: 'eng.1' } : { id: '775', slug: 'uefa.champions' };
  const status = { type: flags.live ? { state: 'in', completed: false, name: 'STATUS_IN_PROGRESS' }
    : { state: 'post', completed: true, name: flags.extra ? 'STATUS_FINAL_AET' : 'STATUS_FULL_TIME' } };
  const competition = { date: start, status, competitors: [
    { homeAway: 'home', team: { id: '111', displayName: flags.other ? 'Everton' : 'Chelsea' }, score: '2' },
    { homeAway: 'away', team: { id: '222', displayName: 'Arsenal' }, score: '1' },
  ] };
  if (!flags.noHalf) competition.competitors.forEach((t, i) => {
    t.linescores = [{ period: 1, value: 1 - i }, { period: 2, value: 1 }];
  });
  const header = { id: '12345', league: scope, competitions: [competition] };
  const summary = { header, keyEvents: [], format: { regulation: { periods: 2, clock: 2700 } } };
  const event = structuredClone({ ...header, date: start, status });
  if (flags.mismatch) event.competitions[0].competitors[0].score = '3';
  if (flags.halfConflict) event.competitions[0].competitors[0].linescores[0].value = 0;
  const events = flags.ambiguous ? [event, { ...event, id: '999' }] : [event];
  const calls = [];
  return { cache: new Map(), now, calls, fetchImpl: async url => {
    calls.push(url);
    if (flags.missing) return Response.json({}, { status: 503 });
    return Response.json(url.includes('/summary?') ? summary : { leagues: [scope], events });
  } };
}

for (const league of ['EPL', 'UCL']) {
  const row = soccerReviewRow(dbRow(league));
  const ctx = context(league);
  const [verdict, repeated] = await Promise.all([resolve(row, ctx), resolve(row, ctx)]);
  assert.equal(verdict.status, 'FINAL', JSON.stringify(verdict));
  assert.deepEqual(verdict, repeated);
  assert.equal(ctx.calls.length, 3, 'two UTC dates and one summary, coalesced');
  const result = JSON.parse(JSON.stringify(verdict));
  const reviewed = grade(row, result);
  assert.equal(reviewed.length, 15, JSON.stringify(reviewed));
  assert.ok(reviewed.every(q => q.status === 'REVIEWED'), JSON.stringify(reviewed));
  const q = (market, side, line) => reviewed.find(m => m.market === market && m.side === side && m.line === line);
  assert.equal(q('全場讓分', 'home', '1-50').net, -0.495);
  assert.equal(q('全場讓分', 'away', '1-50').net, 0.48);
  assert.equal(q('全場大小', 'over', '3+50').net, 0.48);
  assert.equal(q('全場大小', 'under', '3平').net, 0);
  assert.equal(q('全場大小', 'under', '3平').outcome, 'PUSH');
  assert.equal(q('全場勝平負', 'home', null).outcome, 'WIN');
  assert.equal(q('全場勝平負', 'draw', null).outcome, 'LOSS');
  assert.equal(q('全場勝平負', 'home', null).net, undefined);
  assert.equal(q('上半讓分', 'home', '0.5').score, '0：1');
  assert.equal(q('上半大小', 'under', '0.5').net, -0.99);
  assert.ok(!JSON.stringify([row, result, reviewed]).includes('fixture-reader-only'));
  const other = soccerReviewRow(dbRow(league === 'EPL' ? 'UCL' : 'EPL'));
  assert.ok(grade(other, result).every(q => q.status === 'UNVERIFIED'));
  const late = soccerReviewRow({ ...dbRow(league), persisted_at: start });
  assert.ok(grade(late, result).every(q => q.reason === 'SOCCER_NOT_PREGAME'));
  result.result.fullTime.home = 100;
  assert.ok(grade(row, result).every(q => q.reason === 'SOCCER_RESULT_HASH_MISMATCH'));
}

const row = soccerReviewRow(dbRow());
for (const flag of ['extra', 'other', 'ambiguous', 'mismatch', 'missing', 'live']) {
  const result = await resolve(row, context('EPL', { [flag]: true }));
  assert.equal(result.status, flag === 'live' ? 'PENDING' : 'UNVERIFIED');
  assert.ok(grade(row, result).every(q => q.net == null && q.status !== 'REVIEWED'));
}
for (const flag of ['noHalf', 'halfConflict']) {
  const rated = grade(row, await resolve(row, context('EPL', { [flag]: true })));
  assert.ok(rated.filter(q => q.market.startsWith('上半')).every(q => q.status === 'UNVERIFIED' && q.net == null));
  assert.ok(rated.filter(q => q.market.startsWith('全場')).every(q => q.status === 'REVIEWED'));
}
const result = await resolve(row, context('EPL'));
const corrupt = dbRow();
corrupt.game.markets[0].homeWater = 0.2;
assert.ok(grade(soccerReviewRow(corrupt), result).every(q => q.status === 'UNVERIFIED'));
const unknown = Array.from({ length: 30 }, () => soccerReviewRow(dbRow('EPL', { unknown: true })));
let queries = 0;
await prepareSoccerRows(unknown, { now, query: async () => { queries++; return []; } });
assert.equal(queries, 1);
assert.ok(grade(unknown[0], result).every(q => q.market.startsWith('上半') || q.status === 'UNVERIFIED'));
const saved = process.env.SOCCER_READER_PERIOD_BINDING_JSON;
try {
  const config = { version: 'TAI888-ACCOUNT-PERIOD-BINDING-v1', profile: 'TAI888-DESKTOP-PRIMARY-WITH-EXPLICIT-HT-v1',
    sourceHost: 'www.tai888.in', deviceHash: createHash('sha256').update('fixture-reader-only').digest('hex'),
    leagues: ['epl'], proofKey: 'a'.repeat(64), confirmedAt: '2026-12-01T00:00:00Z' };
  process.env.SOCCER_READER_PERIOD_BINDING_JSON = JSON.stringify(config);
  const paired = grade(unknown[0], result);
  assert.equal(paired.filter(q => q.status === 'REVIEWED').length, 12, 'all credit alternatives, no 1X2 assumption');
  assert.ok(!JSON.stringify(paired).includes(config.deviceHash));
  process.env.SOCCER_READER_PERIOD_BINDING_JSON = JSON.stringify({ ...config, confirmedAt: start });
  assert.ok(grade(unknown[0], result).every(q => q.market.startsWith('上半') || q.status === 'UNVERIFIED'));
} finally {
  if (saved === undefined) delete process.env.SOCCER_READER_PERIOD_BINDING_JSON;
  else process.env.SOCCER_READER_PERIOD_BINDING_JSON = saved;
}
console.log('PASS EPL/UCL board review fixtures, no bet or analysis, alternatives, both halves, 1X2 outcome only, credit payouts, timing and source isolation');
