import { readFileSync as readNbaRecoverySource } from 'node:fs';
import { installArchiveWorkerFixture } from './reader-archive-receipt-fixture.mjs';
import assert from 'node:assert/strict';
import { readerSaveReceiptFixture } from './reader-save-receipt-fixture.mjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { parseTai888Capture, canonicalReaderPayload, readerMarketProperties, nhlReaderEvidencePayload } from '../reader/parser.js';
import { readerPayloadsByDate, selectAuthoritativeBoard, selectAuthoritativeSoccerBoards, shouldSkipSuccessfulPayload } from '../reader/board-selector.js';
import { validateSoccerCapture, matchSoccerReaderGames } from '../lib/soccer/reader.js';
import { createReaderToken, verifyReaderToken } from '../lib/reader-auth-v2.js';

// Text and relative coordinates reconstructed from IMG_3533.jpeg. This is a
// desktop table regression fixture, not a recorded live DOM or a verified
// football settlement contract. The final two rows are separate prop markets.
import { manifest, now, Clock, captureDesktop } from './helpers/soccer-reader-dom-fixture.mjs';

function assertFootball(capture) {
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.deepEqual(parsed.parseIssues, [], JSON.stringify(parsed));
  assert.equal(parsed.games.length, 1, 'three alternative quote rows belong to one event; prop rows are excluded');
  const game = parsed.games[0];
  assert.equal(game.boardDate, '2026-10-20'); assert.equal(game.boardTime, '03:00');
  assert.equal(game.homeKey, globalThis.Tai888SoccerTeams.key(capture.league === 'EPL' ? 'Tottenham' : 'Real Madrid'));
  assert.equal(game.awayKey, globalThis.Tai888SoccerTeams.key(capture.league === 'EPL' ? 'Coventry City' : 'Barcelona'));
  assert.equal(game.markets.length, 10, 'seven unlabelled-period goal quotes and three explicitly first-half handicaps');
  const unknown = game.markets.filter(market => market.period === 'UNKNOWN');
  assert.equal(unknown.length, 7, 'the plain screenshot headers do not assert a full-time period');
  assert.ok(unknown.every(market => market.periodEvidence.status === 'UNKNOWN'));
  const handicaps = unknown.filter(market => market.kind === 'HANDICAP');
  assert.deepEqual(handicaps.map(market => [market.line, market.lineSide, market.homeWater, market.awayWater]), [
    ['1-50', 'home', 1.070, .810], ['1平', 'home', .790, 1.100], ['1.5', 'home', 1.320, .640],
  ]);
  assert.deepEqual(unknown.filter(market => market.kind === 'TOTAL').map(market => [market.line, market.overWater, market.underWater]), [
    ['3平', .920, .940], ['3+50', .700, 1.190], ['3-50', 1.190, .700],
  ]);
  assert.deepEqual(game.markets.filter(market => market.period === 'HT').map(market => [market.kind, market.line, market.lineSide, market.homeWater, market.awayWater]), [
    ['HANDICAP', '0.5', 'home', .970, .910], ['HANDICAP', '0-50', 'home', .660, 1.390], ['HANDICAP', '1+50', 'home', 1.370, .610],
  ]);
  assert.ok(game.markets.filter(market => market.period === 'HT').every(market => market.periodEvidence.status === 'EXPLICIT' && /上半/.test(market.periodEvidence.marketHeader)));
  assert.deepEqual([...game.periodsCovered].sort(), ['HT', 'UNKNOWN']);
  const moneyline = game.markets.find(market => market.kind === 'MONEYLINE');
  assert.deepEqual([moneyline.homeWater, moneyline.drawWater, moneyline.awayWater], [.390, 3.650, 4.600]);
  assert.ok(game.markets.every(market => market.unit === 'GOALS'));
  assert.equal(parsed.executable, false);
  assert.equal(JSON.stringify(parsed.sourceCapture).includes('角球數'), false);
  assert.equal(JSON.stringify(parsed.sourceCapture).includes('罰牌數'), false);
  const wire = { ...parsed, readerVersion: manifest.version, soccerSourceUpdateKind: 'DOCUMENT_LOAD', pageActivityAt: new Date(now).toISOString() };
  const checked = validateSoccerCapture(wire, { now, headerVersion: manifest.version });
  assert.equal(checked.ok, true, JSON.stringify(checked));
  const official = {
    id: `soccer:${capture.league.toLowerCase()}:desktop-fixture`, league: capture.league.toLowerCase(),
    date: game.boardDate, startTime: '2026-10-19T19:00:00.000Z', status: 'scheduled',
    home: { name: capture.league === 'EPL' ? 'Tottenham Hotspur' : 'Real Madrid' },
    away: { name: capture.league === 'EPL' ? 'Coventry City' : 'Barcelona' },
  };
  assert.equal(matchSoccerReaderGames(checked.payload, [official], now)[0].officialGameId, official.id,
    'desktop Chinese team labels must match the official English team identities');
  assert.equal(matchSoccerReaderGames(checked.payload, [{ ...official, home: official.away, away: official.home }], now)[0].matchStatus, 'UNMATCHED');
  const selection = selectAuthoritativeBoard([{ tabId: 1, frameId: 0, active: true, capture, parsed }], { now, league: capture.league });
  assert.equal(selection.ok, true, JSON.stringify(selection.assessed));
  return wire;
}

const captures = ['EPL', 'UCL'].map(league => {
  const capture = captureDesktop(league); assertFootball(capture); return capture;
});
for (const league of ['EPL', 'UCL']) {
  captureDesktop(league, { secondGame: true, exercise({ document, context, observer, scan }) {
    let clock = now;
    context.Date = class extends Date {
      static now() { return clock; }
      constructor(...args) { super(...(args.length ? args : [clock])); }
    };
    const choose = capture => selectAuthoritativeSoccerBoards([{ tabId: 1, frameId: 0, capture,
      parsed: parseTai888Capture(capture, new Date(clock)) }], { league, now: clock });
    const insert = (...addedNodes) => observer([{ type: 'childList', target: document.body, addedNodes }]);
    const paint = (...elements) => {
      for (const element of elements.flatMap(row => [row, ...row.descendants()]))
        element.fragments = element.fragments.map(fragment => ({ ...fragment }));
      const added = [];
      for (const element of elements) {
        const walker = document.createTreeWalker(element);
        while (walker.nextNode()) added.push(walker.currentNode);
      }
      insert(...added);
    };
    const initial = scan(), origin = new Date(now).toISOString();
    assert.equal(initial.soccerSourceUpdateKind, 'DOCUMENT_LOAD');
    assert.equal(initial.soccerSourceUpdatedAt, origin);
    clock += 180000;
    document.visibilityState = 'hidden';
    context.performance.getEntriesByType = () => [{ name: 'https://tai888.in/clock', initiatorType: 'fetch', responseEnd: clock-now }];
    const rows = document.querySelectorAll('tr').filter(row => row.top >= 155);
    insert(...rows);
    assert.equal(scan().soccerSourceUpdatedAt, origin, 'sorting existing DOM nodes cannot renew an expired price');
    paint(rows[0].children[2], rows[0].children[8], rows[3]); // moneyline, odd/even, corner
    const frozen = scan();
    assert.notEqual(frozen.observedAt, origin);
    assert.equal(frozen.soccerSourceUpdatedAt, origin);
    assert.equal(choose(frozen).ok, false, 'clock, network and unrelated cells cannot renew a frozen board');
    clock += 10;
    paint(rows[0]);
    assert.equal(choose(scan()).ok, false, 'an updated match cannot renew its neighbours or alternate lines');
    clock += 10;
    paint(...rows.slice(1, 3).map(row => row.children[10]));
    const onlyHalf = choose(scan());
    assert.equal(onlyHalf.ok, true);
    assert.deepEqual(onlyHalf.selections[0].periodsCovered, ['HT']);
    assert.deepEqual(onlyHalf.expiredScopes, [{ boardDate: '2026-10-20', period: 'UNKNOWN' }]);
    assert.equal(onlyHalf.selections[0].sourceScopes[0].pageActivityAt, new Date(clock-10).toISOString());
    clock += 10;
    paint(...rows.slice(1, 3).map(row => row.children[4]));
    assert.deepEqual(choose(scan()).selections[0].periodsCovered, ['HT'], 'stale totals still veto their dated period');
    paint(...rows.slice(1, 3).map(row => row.children[6]));
    clock += 10;
    const renewed = scan();
    assert.equal(renewed.soccerSourceUpdateKind, 'SOCCER_QUOTE_RENDER');
    assert.deepEqual(renewed.tables, initial.tables, 'an actual same-price repaint is allowed');
    assert.equal(renewed.soccerSourceUpdatedAt, new Date(now + 180010).toISOString());
    assert.deepEqual(choose(renewed).selections[0].periodsCovered, ['HT', 'UNKNOWN']);
    clock += 180000;
    assert.equal(choose(scan()).ok, false, 'repeated background scans never extend the quote clock');
  } });
}
assertFootball(captureDesktop('EPL', { homeFirst: false }));
assertFootball(captureDesktop('EPL', { separatedRows: true }));
for (const [layout, textOnlyHeading] of [['split-tables', 'DIV'], ['nested-tables', 'SPAN'], ['div-grid', 'H3']]) {
  const envelope = captureDesktop('EPL', { layout, headingCount: 45, textOnlyHeading, envelopeOnly: true });
  assert.deepEqual(envelope.captures.map(capture => capture.league), ['EPL']);
  assert.ok(envelope.sectionDiagnostics.some(section => section.accepted && section.league === 'EPL'));
  assertFootball(envelope.captures[0]);
  const isolated = captureDesktop('EPL', { layout, textOnlyHeading, foreignHeading: true });
  assert.equal(isolated.diagnostics.gameCount, 1);
  assert.doesNotMatch(JSON.stringify(isolated.tables), /皇家馬德里|巴塞隆納/);
}
for (const layout of ['table', 'split-tables', 'nested-tables', 'div-grid']) for (const malformed of [false, true]) {
  const capture = captureDesktop('UCL', { layout, malformed, malformedAlternative: !malformed, headingCount: 36 });
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.deepEqual(capture.diagnostics.tableIssues, []);
  assert.equal(capture.diagnostics.skippedAlternativeCount, 1);
  assert.equal(capture.diagnostics.expectedGameCount, 1, 'an excluded alternative cannot remove the already validated match');
  assert.equal(parsed.games.length, 1);
  assert.equal(parsed.games[0].markets.length, malformed ? 6 : 7);
  assert.ok(parsed.games[0].markets.every(market => !market.rawRows.some(value => value.includes('UNKNOWN'))));
  assert.ok(Object.values(parsed.games[0].periodStates).every(value => value === 'open'), 'unreadable odds never become lock outcomes');
  const healthy = parseTai888Capture(captureDesktop('UCL', { layout, headingCount: 36 }), new Date(now));
  for (const market of parsed.games[0].markets) assert.ok(healthy.games[0].markets.some(value => JSON.stringify(value) === JSON.stringify(market)), 'all retained contracts and prices remain exact');
  assert.equal(selectAuthoritativeSoccerBoards([{ capture, parsed, tabId: 1, frameId: 0 }], { now, league: 'UCL' }).ok, true);
  assert.equal(validateSoccerCapture({ ...parsed, readerVersion: manifest.version, soccerSourceUpdateKind: 'DOCUMENT_LOAD', pageActivityAt: new Date(now).toISOString() }, { now, headerVersion: manifest.version }).ok, true);
  assert.ok(JSON.stringify(capture.diagnostics.samples[0]).includes('UNKNOWN'), 'diagnostics prioritise the actual rejected alternative rather than the first healthy rows');
}
// IMG_3535: the (36) heading counts displayed rows, including card props.
{
  const capture = captureDesktop('UCL', { malformed: true, singleRow: true });
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.equal(capture.diagnostics.skippedAlternativeCount, 0);
  assert.ok(capture.diagnostics.tableIssues.includes('SOCCER_TABLE_QUOTES_AMBIGUOUS'));
  assert.equal(selectAuthoritativeSoccerBoards([{ capture, parsed, tabId: 1, frameId: 0 }], { now, league: 'UCL' }).ok, false,
    'a sole unreadable match cannot disappear to make a board look complete');
}
for (const cardProp of ['副牌數', '副牌数']) {
  const capture = captureDesktop('UCL', { headingCount: 36, cardProp, malformedCard: true });
  assert.equal(capture.diagnostics.expectedGameCount, 1);
  assert.equal(capture.diagnostics.excludedProps, 2);
  assertFootball(capture);
  assert.equal(JSON.stringify(capture.tables).includes(cardProp), false);
}
{
  const file = 'soccer-table-normalizer.js';
  const previous = fs.readFileSync(`reader/${file}`, 'utf8').replace('角球|副牌|', '角球|');
  const capture = captureDesktop('UCL', { headingCount: 36, cardProp: '副牌數', malformedCard: true,
    sourceOverrides: { [file]: previous } });
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.equal(capture.diagnostics.expectedGameCount, null);
  const result = selectAuthoritativeBoard([{ capture, parsed, tabId: 1, frameId: 0 }], { now, league: 'UCL' });
  assert.equal(result.ok, false, 'a malformed non-goal card row blocked valid goal odds before this fix');
  assert.ok(result.assessed[0].issues.includes('missing-expected-game-count'));
}
// A bad quote may reject the source or the affected match; it may never be
// repaired by borrowing odds from the adjacent odd/even or first-half columns.
const malformed = parseTai888Capture(captureDesktop('EPL', { malformed: true }), new Date(now));
assert.ok(malformed.parseIssues.length || !malformed.games.length || malformed.games[0].markets.length < 10);

function assertForeignScope(capture) {
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.deepEqual(parsed.parseIssues, []);
  assert.equal(parsed.games.length, 1, 'a bare foreign-league heading must terminate the preceding EPL section');
  assert.equal(parsed.games[0].homeKey, globalThis.Tai888SoccerTeams.key('Tottenham'));
  assert.equal(parsed.games[0].markets.length, 4, 'only the first EPL quote block precedes the foreign heading');
  assert.equal(JSON.stringify(parsed.sourceCapture).includes('皇家馬德里'), false, 'foreign table rows cannot inherit the EPL identity');
}
assertForeignScope(captureDesktop('EPL', { foreignHeading: true }));

function assertTruncatedLock(capture) {
  assert.ok(capture.diagnostics.tableIssues.includes('SOCCER_TABLE_QUOTES_AMBIGUOUS'),
    'one displayed dash is incomplete outcome evidence, not a closed pair or three-way market');
  assert.equal(capture.diagnostics.expectedGameCount, null, 'an omitted invalid quote block cannot shrink the expected slate');
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.ok(parsed.games.every(game => Object.values(game.periodStates).every(value => value !== 'locked')),
    'truncated outcomes must not synthesize a locked period or tombstone');
  const selection = selectAuthoritativeSoccerBoards([{ tabId: 1, frameId: 0, active: true, capture, parsed }], { now, league: 'EPL' });
  assert.equal(selection.ok, false, 'normalization errors must block authoritative uploads even when other alternatives parsed');
}
for (const lockMarket of ['runline', 'total', 'moneyline', 'half']) assertTruncatedLock(captureDesktop('EPL', { lockMarket, lockCount: 1 }));

for (const [lockMarket, lockCount, cellIndex] of [['runline', 2, 2], ['total', 2, 3], ['moneyline', 3, 4]]) {
  const capture = captureDesktop('EPL', { lockMarket, lockCount });
  assert.deepEqual(capture.diagnostics.tableIssues, []);
  const table = capture.tables.find(value => value.headers[cellIndex] === ({ runline: '讓球', total: '大小盤', moneyline: '獨贏' })[lockMarket]);
  assert.deepEqual(table.rows[0].cells[cellIndex].pair, Array(lockCount).fill('-'), 'complete closed markets retain exactly their displayed outcome count');
  const parsed = parseTai888Capture(capture, new Date(now));
  assert.deepEqual(parsed.parseIssues, []);
  assert.equal(parsed.games[0].markets.length, 9);
  assert.equal(selectAuthoritativeSoccerBoards([{ tabId: 1, frameId: 0, active: true, capture, parsed }], { now, league: 'EPL' }).ok, true);
}
{
  const capture = captureDesktop('EPL', { fullyLocked: true }), parsed = parseTai888Capture(capture, new Date(now));
  assert.deepEqual(capture.diagnostics.tableIssues, []);
  assert.equal(parsed.games.length, 1); assert.equal(parsed.games[0].marketStatus, 'locked');
  assert.deepEqual(parsed.games[0].markets, []);
  assert.deepEqual(parsed.games[0].periodStates, { UNKNOWN: 'locked', HT: 'locked' });
  assert.equal(validateSoccerCapture({ ...parsed, readerVersion: manifest.version, soccerSourceUpdateKind: 'DOCUMENT_LOAD', pageActivityAt: new Date(now).toISOString() }, { now, headerVersion: manifest.version }).ok, true);
  assert.equal(selectAuthoritativeSoccerBoards([{ tabId: 1, frameId: 0, active: true, capture, parsed }], { now, league: 'EPL' }).ok, true);
}
{
  const capture = captureDesktop('EPL', { omitColumnHeader: true }), parsed = parseTai888Capture(capture, new Date(now));
  assert.equal(capture.diagnostics.sawLeagueMarker, true);
  assert.deepEqual(capture.tables, []);
  assert.equal(capture.diagnostics.gameCount, 0);
  assert.equal(selectAuthoritativeSoccerBoards([{ tabId: 1, frameId: 0, active: true, capture, parsed }], { now, league: 'EPL' }).ok, false,
    'a recognized league with missing columns remains a detected-but-unreadable board');
}

// Sensitivity checks execute the actual collector with one safety guard removed
// only inside its VM. They prove the regressions fail without each fix; no
// Reader source or historical revision is rewritten for these comparisons.
{
  const file = 'soccer-table-normalizer.js', current = fs.readFileSync(`reader/${file}`, 'utf8');
  const boundary = 'identified || headingRow ||';
  assert.ok(current.includes(boundary));
  assert.throws(() => assertForeignScope(captureDesktop('EPL', {
    foreignHeading: true, sourceOverrides: { [file]: current.replace(boundary, 'identified ||') },
  })), { code: 'ERR_ASSERTION' }, 'the foreign-heading regression must fail when its boundary guard is removed');
  const cardinality = "      if (rows.length !== (key === 'moneyline' ? 3 : 2)) return null;\n";
  assert.ok(current.includes(cardinality));
  assert.throws(() => assertTruncatedLock(captureDesktop('EPL', {
    lockMarket: 'moneyline', lockCount: 1, sourceOverrides: { [file]: current.replace(cardinality, '') },
  })), { code: 'ERR_ASSERTION' }, 'the truncated-lock regression must fail when its outcome-cardinality guard is removed');
}

const event = { addListener() {} }, uploaded = [], deviceId = 'soccer-desktop-fixture';
let workerCaptures = captures;
const oldSecret = process.env.READER_PAIR_SECRET;
try {
  process.env.READER_PAIR_SECRET = 'desktop-local-fixture-secret';
  const readerToken = await createReaderToken({ deviceId });
  const state = { deviceId, readerToken };
  const chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: event }, alarms: { onAlarm: event },
    tabs: { onUpdated: event, query: async () => [{ id: 7, active: true }], sendMessage: async () => ({ ok: true, capture: { readerVersion: manifest.version, captures: workerCaptures } }) },
    webNavigation: { getAllFrames: async () => [{ frameId: 0 }] },
    storage: { local: { get: async () => structuredClone(state), set: async value => Object.assign(state, value), remove: async () => {} } },
  };
  const worker = vm.createContext({ chrome, Date: Clock, URL, setTimeout, clearTimeout, queueMicrotask, TextEncoder, AbortController, crypto: webcrypto,
    parseTai888Capture, canonicalReaderPayload, readerMarketProperties, nhlReaderEvidencePayload, selectAuthoritativeBoard, selectAuthoritativeSoccerBoards, readerPayloadsByDate, shouldSkipSuccessfulPayload,
    fetch: async (url, options) => {
      assert.equal(url, 'https://mlb-positive-ev.vercel.app/api/soccer/reader');
      assert.equal(options.headers['X-Reader-Version'], manifest.version);
      assert.equal(options.headers['X-Device-Id'], deviceId);
      assert.equal((await verifyReaderToken(options.headers.Authorization.replace(/^Bearer /, '')))?.deviceId, deviceId);
      const body = JSON.parse(options.body), checked = validateSoccerCapture(body, { now, headerVersion: manifest.version });
      assert.equal(checked.ok, true, JSON.stringify(checked));
      const marketCount = body.games[0].markets.length;
      assert.equal(checked.payload.games[0].markets.length, marketCount);
      uploaded.push(body.league);
      return { ok: true, status: 200, text: async () => JSON.stringify(readerSaveReceiptFixture(body, { rawGameCount: 1, marketCount, executable: false })) };
    },
  });
  installArchiveWorkerFixture(worker);
  vm.runInContext(fs.readFileSync('reader/background.js', 'utf8').replace(/^import .*?;\n/gm, line => line.includes('./nba-conflict-recovery.js') ? readNbaRecoverySource('reader/nba-conflict-recovery.js', 'utf8').replace(/^export /gm, '') + '\n' : ''), worker);
  const result = await vm.runInContext("performSync('manual')", worker);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(uploaded, ['EPL', 'UCL']);
  for (const league of uploaded) { assert.equal(state.readerStatuses[league].marketCount, 10); assert.equal(state.readerStatuses[league].executable, false); }
  uploaded.length = 0;
  await vm.runInContext("performSync('alarm')", worker);
  assert.deepEqual(uploaded, [], 'unchanged desktop football quotes retain existing heartbeat throttling');
  workerCaptures = [captureDesktop('UCL', { malformedAlternative: true, headingCount: 36 })];
  assert.equal((await vm.runInContext("performSync('manual')", worker)).ok, true);
  assert.deepEqual(uploaded, ['UCL']);
  assert.equal(state.readerStatuses.UCL.marketCount, 7);
  assert.equal(state.readerStatuses.UCL.skippedAlternativeCount, 1);
  assert.match(state.readerStatuses.UCL.message, /略過 1 組/);
  uploaded.length = 0;
  workerCaptures = [captureDesktop('EPL', { omitColumnHeader: true })];
  assert.equal((await vm.runInContext("performSync('manual')", worker)).ok, false);
  assert.equal(state.readerStatuses.EPL.state, 'error');
  assert.match(state.readerStatuses.EPL.message, /已偵測到聯盟標題.*無法組成賽事列/);
  assert.deepEqual(uploaded, [], 'missing desktop columns must show an explicit read failure without an upload');
  workerCaptures = [captureDesktop('EPL', { lockMarket: 'moneyline', lockCount: 1 })];
  assert.equal((await vm.runInContext("performSync('manual')", worker)).ok, false);
  assert.equal(state.readerStatuses.EPL.state, 'error');
  assert.match(state.readerStatuses.EPL.message, /檢查未通過/);
  assert.deepEqual(uploaded, [], 'a truncated outcome must not reach the upload boundary');
} finally {
  if (oldSecret === undefined) delete process.env.READER_PAIR_SECRET; else process.env.READER_PAIR_SECRET = oldSecret;
}
// Diagnostic reasons must describe the unchanged identity rejection, including
// an invalid row after valid quotes. They cannot turn a rejected identity into
// a market or copy names/DOM into the automatic numeric report.
await import('../reader/soccer-table-normalizer.js');
// Primary cells and headers observed on the December 13 credit board. Freeze
// the replay clock so this verifies protocol compatibility without publishing
// an archived quote as a present observation.
{
  const observedAt = '2026-12-13T02:13:59.895Z', clock = Date.parse(observedAt);
  const sectionTitle = '聯盟: 英格蘭超級聯賽(25)';
  const headers = ['時間', '主客隊伍', '獨贏', '讓球', '大小盤', '單雙', '上半讓球', '上半大小', '備註'];
  const row = pairs => ({ marketLocked: false, cells: pairs.map(pair => ({ pair })) });
  const primary = row([
    ['12-13', '22:00', '滾球'], ['新特蘭[主]', '諾定咸森林', 'grade'], ['2.450', '1.040', '2.150'],
    ['1.040', '0-50', '0.840'], ['2平', '大', '0.830', '小', '1.030'], ['單', '0.970', '雙', '0.910'],
    ['0.660', '0-50', '1.280'], ['1+50', '大', '0.760', '小', '1.110'],
  ]);
  const alternatives = [
    row([['12-13', '22:00'], ['新特蘭[主]', '諾定咸森林', 'grade'],
      ['0.540', '1+50', '1.520'], ['2+50', '大', '0.600', '小', '1.350'],
      ['0.420', '0.5', '1.870'], ['0.5', '大', '0.520', '小', '1.520']]),
    row([['12-13', '22:00'], ['新特蘭[主]', '諾定咸森林', 'grade'],
      ['0.760', '0.5', '1.130'], ['2-50', '大', '1.150', '小', '0.730'],
      ['0', '1.390', '0.600'], ['1平', '大', '1.300', '小', '0.630']]),
  ];
  const table = rows => ({ sectionTitle, headers, rows });
  function candidate(tables) {
    const result = globalThis.Tai888SoccerTableNormalizer.normalizeCreditTables(tables, 'EPL');
    const capture = { league: 'EPL', sourceHost: 'www.tai888.in', pageUrl: 'https://www.tai888.in/newapp/index.html',
      observedAt, soccerSourceUpdatedAt: observedAt, soccerSourceUpdateKind: 'DOCUMENT_LOAD', tables: result?.tables || [], diagnostics: result?.diagnostics || {},
      pageLeagueLabel: result?.diagnostics?.pageLeagueLabel || '' };
    return { tabId: 1, frameId: 0, capture, parsed: parseTai888Capture(capture, new Date(clock)) };
  }
  const prop = structuredClone(primary);
  prop.cells[1].pair = ['新特蘭-角球數[主]', '諾定咸森林-角球數', 'grade'];
  const other = structuredClone(primary);
  other.cells[1].pair = ['皇家馬德里[主]', '巴塞隆納', 'grade'];
  const board = candidate([table([primary, ...alternatives, prop, row([['聯盟: 西班牙甲級聯賽']]), other]),
    { ...table([other]), sectionTitle: '聯盟: 歐洲冠軍聯賽' }]);
  assert.deepEqual(board.parsed.parseIssues, []);
  assert.equal(board.parsed.games.length, 1, 'foreign competition and corner prices must stay out of EPL');
  const [game] = board.parsed.games;
  assert.deepEqual([game.homeRaw, game.awayRaw, game.boardDate, game.boardTime],
    ['新特蘭[主]', '諾定咸森林', '2026-12-13', '22:00']);
  assert.equal(game.markets.length, 13);
  const market = (period, kind, line) => game.markets.find(value => value.period === period && value.kind === kind && value.line === line);
  const handicap = (period, line) => {
    const value = market(period, 'HANDICAP', line);
    return [value.line, value.lineSide, value.homeWater, value.awayWater];
  };
  const total = (period, line) => {
    const value = market(period, 'TOTAL', line);
    return [value.line, value.overWater, value.underWater];
  };
  assert.deepEqual(handicap('UNKNOWN', '0-50'), ['0-50', 'away', 1.040, .840]);
  assert.deepEqual(handicap('HT', '0-50'), ['0-50', 'away', .660, 1.280]);
  assert.deepEqual(handicap('UNKNOWN', '1+50'), ['1+50', 'away', .540, 1.520]);
  assert.deepEqual(handicap('HT', '0'), ['0', 'home', 1.390, .600]);
  assert.deepEqual(total('UNKNOWN', '2平'), ['2平', .830, 1.030]);
  assert.deepEqual(total('HT', '1+50'), ['1+50', .760, 1.110]);
  assert.deepEqual(total('UNKNOWN', '2-50'), ['2-50', 1.150, .730]);
  const moneyline = market('UNKNOWN', 'MONEYLINE');
  assert.deepEqual([moneyline.homeWater, moneyline.drawWater, moneyline.awayWater], [2.450, 2.150, 1.040]);
  assert.ok(game.markets.every(value => value.periodEvidence.status === (value.period === 'HT' ? 'EXPLICIT' : 'UNKNOWN')));
  const authority = selectAuthoritativeSoccerBoards([board], { league: 'EPL', now: clock });
  assert.equal(authority.ok, true, JSON.stringify(authority.assessed));
  const wire = { ...board.parsed, readerVersion: manifest.version, soccerSourceUpdateKind: 'DOCUMENT_LOAD', pageActivityAt: observedAt };
  const checked = validateSoccerCapture(wire, { headerVersion: manifest.version, now: clock });
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.deepEqual(checked.payload.games, board.parsed.games);
  assert.equal(selectAuthoritativeSoccerBoards([board], { league: 'EPL', now: clock + 180001 }).ok, false);
  assert.ok(validateSoccerCapture(wire, { headerVersion: manifest.version, now: clock + 180001 }).errors.includes('SOCCER_READER_STALE'));

  // The same header can remain on screen when half-time columns have
  // no rendered cells. The two shorter rows do not prove the period.
  const short = row(primary.cells.slice(0,6).map(c => c.pair));
  const compact = alternatives.map(item => row(item.cells.slice(0,4).map(c => c.pair)));
  const nestedTotal = row([['3-50'], ['大'], ['0.810'], ['小'], ['0.950']]);
  const shortTable = table([short, ...compact, nestedTotal, prop, row([['聯盟: 英格蘭超級聯賽U21(7)']]), other]);
  const before = structuredClone(shortTable);
  const compactBoard = candidate([shortTable]);
  assert.deepEqual(shortTable, before);
  assert.deepEqual(compactBoard.parsed.games.map(g => g.markets),
    [game.markets.filter(m => m.period === 'UNKNOWN')], 'only observed main columns survive blank half-time columns');
  assert.equal(compactBoard.parsed.games[0].markets.length, 7);
  assert.deepEqual(compactBoard.capture.diagnostics.tableIssues, []);
  const choose = rows => selectAuthoritativeSoccerBoards([candidate([table(rows)])], {league:'EPL',now:clock}).ok;
  assert.equal(choose([short, ...compact]),true);
  assert.equal(validateSoccerCapture({...compactBoard.parsed,readerVersion:manifest.version,soccerSourceUpdateKind:'DOCUMENT_LOAD',pageActivityAt:observedAt},
    {headerVersion:manifest.version,now:clock}).ok,true);
  assert.equal(choose(compact),false,'a four-column price cannot establish its own period');
  assert.equal(choose([primary, ...compact]),false,'two-period layout cannot certify a short alternative');
  assert.equal(choose([short, alternatives[0]]),false,'do not blend layouts for the same game');
  assert.equal(choose([{...short,marketLocked:true}, ...compact]),false);
  const shifted = structuredClone(short);
  shifted.cells[5].pair = ['大','0.970','小','0.910'];
  assert.equal(choose([shifted,...compact]),false,'no odd/even anchor');
  const otherSide = structuredClone(compact[0]);
  otherSide.cells[1].pair[1] = '曼城';
  assert.equal(choose([short, otherSide]),false,'different opponent');
  const anotherPrice = structuredClone(compact[0]);
  anotherPrice.cells[2].pair[2] = '0.870';
  assert.equal(choose([short, compact[0], anotherPrice]),false,'conflicting prices');
  assert.equal(globalThis.Tai888SoccerTableNormalizer.normalizeCreditTables([shortTable], 'UCL'),null);

  const pad = value => ' \t' + value + '\u00a0\n';
  const padded = {
    sectionTitle: pad(sectionTitle), headers: headers.map(pad),
    rows: [primary, ...alternatives, prop, row([['聯盟: 西班牙甲級聯賽']]), other]
      .map(source => row(source.cells.map(cell => cell.pair.map(pad)))),
  };
  const untouched = structuredClone(padded);
  const trimmed = candidate([padded]);
  assert.deepEqual(padded, untouched, 'credit parsing must not change archived fragments');
  assert.deepEqual(trimmed.parsed, board.parsed, 'padded primary and alternate prices must retain all 13 contracts and league boundaries');
  assert.equal(selectAuthoritativeSoccerBoards([trimmed], { league: 'EPL', now: clock }).ok, true);
  const splitPrice = structuredClone(padded);
  splitPrice.rows[0].cells[3].pair[0] = pad('1.0 40');
  assert.equal(selectAuthoritativeSoccerBoards([candidate([splitPrice])], { league: 'EPL', now: clock }).ok, false,
    'interior whitespace cannot join separate price tokens');
  const splitHeader = structuredClone(padded);
  splitHeader.headers[3] = pad('讓 球');
  assert.equal(candidate([splitHeader]).parsed.games.length, 0, 'keep the exact credit header requirement');

  const conflict = structuredClone(primary);
  conflict.cells[3].pair[2] = '0.950';
  assert.equal(selectAuthoritativeSoccerBoards([candidate([table([primary, conflict])])],
    { league: 'EPL', now: clock }).ok, false, 'two current prices for one contract cannot be selected');
  const bad = structuredClone(primary);
  bad.cells[3].pair = ['0-50', 'bad', '0.900'];
  const malformed = candidate([table([bad])]);
  assert.ok(!malformed.parsed.games.some(item => item.markets.some(value => value.kind === 'HANDICAP' && value.period === 'UNKNOWN')),
    'a malformed side cannot borrow the other side or an adjacent price');
  assert.ok(!candidate([{ ...table([primary]), headers: [...headers.slice(0, 3), '單雙', ...headers.slice(4)] }]).parsed.games.length,
    'a displaced market column cannot satisfy the observed credit profile');
  for (const boundary of ['歐洲冠軍聯賽', '西班牙甲級聯賽']) {
    const mixed = candidate([table([primary, row([[boundary]]), other])]);
    assert.equal(mixed.parsed.games.length, 1, 'a bare competition divider closes the preceding credit-table section');
    assert.equal(mixed.parsed.games[0].homeRaw, '新特蘭[主]');
  }
}
{
  const keys = ['identityDateFailures', 'identityTimeFailures', 'identityTeamCountFailures',
    'identityUnresolvedTeamFailures', 'identityDuplicateTeamFailures', 'identityHomeMarkerFailures'];
  const cell = (left, width, lines, top) => ({ left, right: left + width, top, text: lines.join(' '), lines,
    rows: lines.map((text, index) => ({ text, top: top + index * 18, left })) });
  const record = (cells, top) => ({ tag: 'DIV', left: 0, right: 500, top, bottom: top + 80,
    text: cells.map(value => value.text).join(' '), cells });
  const header = record(['時間', '主客隊伍', '讓球', '大小盤'].map((text, index) => cell(index * 125, 125, [text], 0)), 0);
  const heading = record([cell(0, 500, ['聯盟: 歐洲冠軍聯賽'], 20)], 20);
  const row = ({ dates = ['10-20'], times = ['03:00'], teams = ['皇家馬德里[主]', '巴塞隆拿'], top = 100 } = {}) => record([
    cell(0, 125, [...dates, ...times], top), cell(125, 125, teams, top),
    cell(250, 125, ['1平 0.950', '0.910'], top), cell(375, 125, ['3平 大 0.950', '小 0.910'], top),
  ], top);
  const cases = [
    { dates: ['10-20', '10-21'] }, { times: [] },
    { teams: ['皇家馬德里[主]', '巴塞隆拿', '阿仙奴'] }, { teams: ['皇家馬德里[主]', '12345'] },
    { teams: ['皇家馬德里[主]', '皇家馬德里'] }, { teams: ['皇家馬德里', '巴塞隆拿'] },
  ];
  for (let index = 0; index < cases.length; index++) {
    const output = globalThis.Tai888SoccerTableNormalizer.normalize([[header, heading, row(), row({ ...cases[index], top: 250 })]], 'UCL');
    assert.ok(output.diagnostics.tableIssues.includes('SOCCER_TABLE_IDENTITY_INVALID'), JSON.stringify({ index, diagnostics: output.diagnostics }));
    assert.equal(output.diagnostics.expectedGameCount, null, 'identity diagnostics never relax the rejection');
    assert.deepEqual(Object.fromEntries(keys.map(key => [key, output.diagnostics[key]])),
      Object.fromEntries(keys.map((key, position) => [key, Number(index === position)])),
      'fixed reason counts preserve the actual independent failure');
    assert.equal(output.diagnostics.samples[0].top, 250, 'bounded local samples prioritize the rejected identity');
    assert.equal(output.diagnostics.samples.length <= 8, true);
    assert.equal(output.diagnostics.gameCount, 1, 'the rejected identity never becomes another valid match');
  }
}
console.log('PASS desktop soccer screenshot reconstruction: actual content-script table collection, split date/time, home/away row order, 3-way home/away/draw reorder, seven unlabelled-period goal quotes, three separate HT handicaps, foreign-section/prop/odd-even exclusion, exact closed-outcome counts, incomplete-lock/missing-header upload blocks, guard-removal sensitivity, signed EPL/UCL uploads, server reparse, numeric identity diagnostics and heartbeat. Live PC/DOM NOT VERIFIED.');
