import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { canonicalReaderPayload, parseTai888Capture } from '../reader/parser.js';
import { assertNbaReaderMonotonic, normalizeNbaReaderPayload } from '../lib/nba/reader.js';
import { assessBoardCandidate } from '../reader/board-selector.js';
import { desktopDocument, RenderedElement, manifest } from './helpers/soccer-reader-dom-fixture.mjs';

const at = Date.parse('2026-12-14T19:39:26Z');
let clock = at;
class Clock extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
  static now() { return clock; }
}
const headers = ['時間', '主客隊伍', '讓球', '大小盤', '單雙', '獨贏', '上半讓球', '上半大小', '上半單雙'];
const wideHeaders = ['時 間', '主客 隊伍', '全場 讓分', '全場 大小', '單 雙', '獨 贏', '上 半 場 讓 分', '上半 場 大小', '上半 場 單雙'];
const columns = [
  ['12-15', '08:05'], ['BKN 籃網', '滾球', 'DET 活塞[主]', 'grade'], ['0.950', '5.5 0.950'],
  ['222.5 大 0.940', '小 0.940'], ['單 0.930', '雙 0.950'], ['1.420', '0.530'],
  ['0.940', '2-50 0.940'], ['113平 大 0.930', '小 0.950'], ['單 0.930', '雙 0.950'],
];
const modules = manifest.content_scripts[0].js.map(name => new vm.Script(fs.readFileSync('reader/' + name, 'utf8'), { filename: name }));

function capture(mode, moneyline = true, { boxed = false, plain = false, full = false, timeOrigin = at, headerSize = 9,
  headings = headers, quotes = columns } = {}) {
  // Reuse the DOM/Range harness only. Every original row is replaced.
  clock = at;
  const { document } = desktopDocument('EPL');
  // The shared fixture walks every fragment. Respect the actual filter here
  // and keep text node identity stable for characterData mutations.
  const originalWalker = document.createTreeWalker.bind(document), nodes = new WeakMap();
  document.createTreeWalker = (element, mask, filter) => {
    const walk = originalWalker(element);
    return { currentNode: null, nextNode() {
      while (walk.nextNode()) {
        const node = walk.currentNode;
        if (!nodes.has(node.fragment)) nodes.set(node.fragment, node);
        const current = Object.assign(nodes.get(node.fragment), node);
        if (filter.acceptNode(current) === 1) { this.currentNode = current; return true; }
      }
      return false;
    } };
  };
  document.location.hash = '#/BS';
  const root = document.documentElement, table = document.body.children[0];
  table.children = [];
  function addRow(top, values, event = false) {
    const row = table.append(new RenderedElement(plain ? 'DIV' : 'TR', { left: 0, top, height: 52, width: 1440 }));
    for (const [i, lines] of values.entries()) {
      if (headerSize < 9 && i === 5 || headerSize === 6 && (i === 4 || i === 8)) continue;
      const half = event && (i === 6 || i === 7);
      const tested = full ? event && (i === 2 || i === 3) : half;
      if ((event && i === 5 && !moneyline) || (half && mode === 'absent')) continue;
      const left = (headerSize === 9 ? i : row.children.length) * 160;
      const cell = row.append(new RenderedElement(plain ? 'DIV' : top === 100 ? 'TH' : 'TD', { left, top, height: 52, width: 160 }));
      if (half && !boxed && mode !== 'ordinary') {
        cell.display = mode === 'hidden' ? 'none' : mode === 'zero' ? 'block' : 'contents';
        cell.width = cell.height = 0;
        if (mode === 'transparent') cell.opacity = '0';
        if (mode === 'empty') continue;
      }
      for (const [j, line] of lines.entries()) {
        const parts = event && i >= 2 ? line.split(' ') : [line];
        for (const [k, text] of parts.entries()) {
          const x = left + 2 + k * 48 + (half && mode === 'wrong-column' ? 160 : 0);
          const y = top + j * (event && i === 1 ? 10 : 20) + (half && mode === 'wrong-team' ? 10 : 0);
          const child = cell.append(new RenderedElement('SPAN', { left: x, top: y, width: 40, height: 10, fragments: [{ text, left: x, top: y }] }));
          if (tested && mode === 'hidden-child') child.visibility = 'hidden';
          if (tested && mode === 'transparent-child') child.opacity = '0';
          if (tested && mode === 'clipped') child.clipPath = 'inset(100%)';
          if (tested && mode === 'transparent-color') child.color = 'rgba(0, 0, 0, 0)';
          if (tested && (i % 2 === 0 && mode === 'spread-hidden' || i % 2 === 1 && mode === 'total-hidden')) child.color = 'transparent';
          if (tested && mode === 'transparent-fill') child.webkitTextFillColor = 'color(srgb 0 0 0 / 0)';
          if (tested && mode.startsWith('overflow-')) {
            child.overflowX = 'hidden'; child.overflowY = 'clip';
            if (mode === 'overflow-zero') child.width = 0;
            if (mode === 'overflow-cropped') child.height = 5;
          }
        }
      }
    }
  }
  addRow(100, (mode === 'wide-header' ? wideHeaders : headings).map((h, i) => [mode === 'wrong-header' && i === 6 ? '第一節讓球'
    : mode === 'split-header' ? h.replace('上半', '上半 場 ') : h]));
  addRow(160, [[mode === 'baseball' ? '聯盟：MLB 美國職棒(1)' : '聯盟：NBA 美國職業籃球(1)']]);
  if (mode === 'period') addRow(220, [['第一節']]);
  const values = structuredClone(quotes);
  if (full) {
    values[2] = ['7-75 0.950', '0.950'];
    values[3] = ['235+50 大 0.940', '小 0.940'];
  }
  if (mode === 'prices') values[6] = columns[5];
  if (mode === 'parity') values[7] = columns[8];
  if (mode === 'away') values[6] = ['2-50 0.940', '0.940'];
  addRow(280, values, true);
  for (const node of [root, ...root.descendants()]) node.ownerDocument = document;

  const messages = [];
  const listeners = {};
  let handler, response, observer, debounce;
  const resources = [];
  const context = vm.createContext({
    document, location: document.location, Element: RenderedElement, Date: Clock, URL,
    NodeFilter: { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 },
    Node: { ELEMENT_NODE: 1, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
    getComputedStyle: el => ({ display: el.display || 'block', visibility: el.visibility || 'visible', opacity: el.opacity || '1',
      color: el.color || 'rgb(0, 0, 0)', webkitTextFillColor: el.webkitTextFillColor, clipPath: el.clipPath, overflowX: el.overflowX, overflowY: el.overflowY }),
    performance: { timeOrigin, now: () => clock - timeOrigin, getEntriesByType: () => resources },
    MutationObserver: class { constructor(fn) { observer = fn; } observe() {} disconnect() {} },
    chrome: { runtime: { id: 'fixture', sendMessage: async message => { messages.push(message); return {}; },
      onMessage: { addListener(fn) { handler = fn; } } } },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    setInterval() {},
    setTimeout(fn, delay) { debounce = { fn, due: clock + delay }; return debounce; },
    clearTimeout(timer) { if (timer === debounce) debounce = null; },
  });
  for (const script of modules) script.runInContext(context);
  const league = mode === 'baseball' ? 'MLB' : 'NBA';
  function scan() {
    handler({ type: 'TAI888_CAPTURE_BASEBALL_TABLE' }, {}, result => { response = result; });
    assert.equal(response.ok, true);
    return response.capture.captures.find(item => item.league === league);
  }
  function advance(ms) {
    clock += ms;
    if (debounce && debounce.due <= clock) {
      const { fn } = debounce;
      debounce = null;
      fn();
    }
  }
  function mutate(mutation) {
    observer([mutation]);
    advance(2500);
    return scan();
  }
  const live = scan();
  const raw = messages.find(m => m.evidence?.league === league)?.evidence;
  const cells = raw.tables.flatMap(t => t.rows).find(row => row.cells[0]?.pair[0] === '12-15').cells;
  const game = live && parseTai888Capture(live, new Date(at)).games[0];
  function idle() {
    handler({ type: 'TAI888_NBA_IDLE_CHECK' }, {}, result => { response = result; });
    assert.deepEqual(Object.keys(response).sort(), ['canRenewBackground', 'noVisibleChild', 'ok', 'readerVersion', 'unattended']);
    assert.equal(response.readerVersion, manifest.version);
    return response;
  }
  const unattended = (early = false) => early ? idle().canRenewBackground : idle().unattended;
  return { cells, game, scan, mutate, resources, live, nodes, table, document, listeners, unattended, idle,
    observer, advance, messages };
}

function boardChanges(reader) {
  return reader.messages.filter(m => m.type === 'TAI888_BOARD_MUTATED' && m.leagues.includes('NBA'));
}

{
  // A large synchronous redraw could exceed the JS function argument limit
  // and leave a pending price without any timer for the rest of the session.
  const reader = capture('ordinary');
  const row = reader.table.children.at(-1);
  const fragment = row.children[3].children[0].fragments[0];
  const mutation = { type: 'characterData', target: reader.nodes.get(fragment) };
  reader.advance(181000);
  const first = clock;
  fragment.text = '227平';
  reader.observer(Array(150000).fill(mutation));
  reader.advance(2499);
  assert.equal(boardChanges(reader).length, 0);
  reader.advance(1);
  assert.equal(boardChanges(reader).length, 1);
  assertSource(reader.scan(), first, 'NBA_MARKET_CHANGE');
  reader.advance(181000);
  assertSource(reader.mutate(mutation), first, 'NBA_MARKET_CHANGE');
  const second = clock;
  fragment.text = '228平';
  assertSource(reader.mutate(mutation), second, 'NBA_MARKET_CHANGE');
  assert.equal(boardChanges(reader).length, 2);
}

for (const nextLine of ['2平', '2']) {
  const quotes = structuredClone(columns);
  quotes[1] = ['CHA 黃蜂', '滾球', 'ATL 老鷹[主]'];
  quotes[6] = ['0.940', '3+50 0.960'];
  const reader = capture('ordinary', true, { quotes });
  const row = reader.table.children.at(-1);
  const fragment = row.children[6].children[1].fragments[0];
  const update = { type: 'characterData', target: reader.nodes.get(fragment) };
  const tick = { type: 'childList', target: row, addedNodes: [row.children[0]] };
  assert.equal(reader.game.firstHalfRunline.line, '3+50');
  reader.advance(1000);
  const changedAt = clock;
  fragment.text = nextLine;
  reader.observer([update]);
  // No manual scan or quiet window. The one-second timer must not suppress
  // the price change or turn a repeated write into a new source refresh.
  for (let i = 0; i < 2; i++) {
    reader.advance(1000);
    reader.observer([tick, update]);
  }
  reader.advance(500);
  assert.deepEqual(boardChanges(reader).map(m => m.nbaQuoteChanged), [true]);
  const changed = reader.scan();
  assertSource(changed, changedAt, 'NBA_MARKET_CHANGE');
  const game = snapshot(changed).games[0];
  assert.deepEqual([game.awayCode, game.homeCode, game.firstHalfRunline.line, game.firstHalfRunline.lineSide],
    ['CHA', 'ATL', nextLine, 'home']);
  for (let i = 0; i < 8; i++) {
    reader.advance(1000);
    reader.observer([tick, update]);
  }
  reader.advance(181000);
  assertSource(reader.scan(), changedAt, 'NBA_MARKET_CHANGE');
  assert.equal(boardChanges(reader).length, 1);
}

{
  // Synthetic visible rows. A packed half total can follow full odd/even
  // directly when both the moneyline and half spread are absent.
  const full = [columns[0], ['CHA 黃蜂', '滾球', 'ATL 老鷹[主]', 'grade'], columns[2], ['214平 大 0.940', '小 0.940'], columns[4]];
  const total = ['111平 大 0.930', '小 0.950'];
  const read = (quotes, headings = headers) => capture('ordinary', true, { quotes, headings }).game;
  for (const tail of [[], [columns[8]]]) {
    const g = read([...full, total, ...tail]);
    assert.deepEqual([g.awayCode, g.homeCode, g.fullTotal.line, g.firstHalfTotal?.line,
      g.firstHalfTotal?.overWater, g.firstHalfTotal?.underWater, g.firstHalfRunline],
      ['CHA', 'ATL', '214平', '111平', 0.93, 0.95, null]);
    const reader = capture('ordinary', true, { quotes: [...full, columns[7], ...tail] });
    const fragment = reader.table.children.at(-1).children[5].children[0].fragments[0];
    reader.advance(181000);
    const changedAt = clock;
    fragment.text = '111平';
    const changed = reader.mutate({ type: 'characterData', target: reader.nodes.get(fragment) });
    assertSource(changed, changedAt, 'NBA_MARKET_CHANGE');
    const game = snapshot(changed).games[0];
    assert.deepEqual([game.fullTotal.line, game.firstHalfTotal.line, game.firstHalfRunline],
      ['214平', '111平', null]);
    assert.deepEqual(boardChanges(reader).map(m => m.nbaQuoteChanged), [true]);
  }
  const reversed = read([...full, [...total].reverse(), columns[8]]).firstHalfTotal;
  assert.deepEqual([reversed.line, reversed.overWater, reversed.underWater], ['111平', 0.93, 0.95]);
  for (const rest of [[columns[8]], [columns[5], columns[8]], [total, columns[5]],
    [['111平 大 0.930', '小'], columns[8]], [['111平 大 0.930', '大 0.950'], columns[8]],
    [['111平 大 0.930', '112平 小 0.950'], columns[8]], [['主隊 111平 大 0.930', '小 0.950'], columns[8]]]) {
    const g = read([...full, ...rest]);
    assert.equal(g.fullTotal.line, '214平');
    assert.equal(g.firstHalfTotal, null);
    assert.equal(g.firstHalfRunline, null);
  }
  const packed = [...full, total, columns[8]];
  for (const [quotes, headings] of [
    [[...full, columns[5], columns[8]]],
    [[...full, total, columns[5]]],
    [[...full, ['111平 大 0.930', '大 0.950']]],
    [[...full, ['111平 大 0.930', '115平 小 0.950'], columns[8]]],
    [[...full, ['111平 大 0.930', '小 0.000'], columns[8]]],
    [[...full.slice(0, 4), columns[5], total, columns[8]]],
    [packed, headers.map(h => h === '上半大小' ? '上半大小(主隊)' : h)],
  ]) {
    const reader = capture('ordinary', true, { quotes, headings });
    const fragment = reader.table.children.at(-1).children[5].children[0].fragments[0];
    reader.advance(181000);
    fragment.text = fragment.text === '1.420' ? '1.430' : '112平';
    const changed = reader.mutate({ type: 'characterData', target: reader.nodes.get(fragment) });
    assert.equal(changed.nbaSourceUpdatedAt, reader.live.nbaSourceUpdatedAt);
    assert.equal(boardChanges(reader).some(m => m.nbaQuoteChanged), false);
  }
  assert.equal(read(packed, headers.map(h => h === '獨贏' ? '其他' : h)).firstHalfTotal, null);
  assert.equal(read([...full.slice(0, 4), columns[5], total, columns[8]]).firstHalfTotal, null);
  for (const label of ['上半大小(主隊)', '上半大小（單隊）', '上半大小 TEAM TOTAL']) {
    const g = read([...full, columns[5], columns[6], total, columns[8]], headers.map(h => h === '上半大小' ? label : h));
    assert.equal(g.fullTotal.line, '214平');
    assert.equal(g.firstHalfTotal, null, label);
  }
  const ctx = vm.createContext({});
  modules[manifest.content_scripts[0].js.indexOf('league-registry.js')].runInContext(ctx);
  const nba = suffix => ctx.Tai888LeagueRegistry.standardMarker('聯盟：NBA 美國職業籃球 ' + suffix, 'NBA');
  assert.equal(nba('(1)'), true);
  for (const suffix of ['TEAM TOTAL', 'Team Totals', 'TEAM-TOTAL', '黃蜂隊得分', '單隊大小', '主推過關']) {
    assert.equal(nba(suffix), false, suffix);
  }
}

{
  const { document, listeners, unattended, table } = capture('wide-header', true, { boxed: true, full: true });
  document.readyState = 'complete';
  document.querySelectorAll = () => [];
  clock += 119_000;
  assert.equal(unattended(true),false,'visible document stays protected');
  document.visibilityState = 'hidden';
  assert.equal(unattended(true),true,'untouched background document may renew');
  assert.equal(unattended(),false,'foreground path still requires three minutes');
  clock += 60_999;
  assert.equal(unattended(), false);
  clock++;
  assert.equal(unattended(), true);
  listeners.pointerdown[0]({ isTrusted: true });
  assert.equal(unattended(true),false,'user activity protects a background tab too');
  assert.equal(unattended(), false);
  clock += 180_001;
  assert.equal(unattended(), true);
  document.querySelectorAll = () => [table];
  assert.equal(unattended(), false, 'visible prompt or input protects selected document');
  document.querySelectorAll = () => [];
  listeners.input[0]({ isTrusted: true });
  clock += 180_001;
  assert.equal(unattended(true), false, 'editing protects even a hidden tab');
  assert.equal(unattended(), false, 'editing permanently protects this selected document');
}

{
  const { document, table, idle, listeners } = capture('ordinary');
  document.readyState = 'complete';
  document.visibilityState = 'hidden';
  const frame = new RenderedElement('IFRAME', { left: 0, top: 0, width: 200, height: 100 });
  document.querySelectorAll = selector => selector === 'iframe,frame' ? [frame] : [];
  clock += 180_000;
  assert.equal(idle().noVisibleChild, false, 'visible child cannot be silently excluded from the idle check');
  frame.display = 'none';
  assert.equal(idle().noVisibleChild, true);
  document.activeElement = { matches: selector => selector === 'iframe,frame' };
  assert.equal(idle().noVisibleChild, false, 'focused child remains protected even if no longer painted');
  document.activeElement = null;
  const filter = { matches: selector => selector.includes('select'), closest: () => null, form: null };
  for (const type of ['input', 'change']) listeners[type][0]({ isTrusted: true, target: filter });
  clock += 179_999;
  assert.equal(idle().canRenewBackground, false, 'changing a display filter still counts as interaction');
  assert.equal(idle().unattended, false);
  clock++;
  document.activeElement = filter;
  assert.equal(idle().unattended, false, 'a focused control remains protected');
  document.activeElement = null;
  assert.equal(idle().canRenewBackground, true, 'a standalone filter cannot permanently block renewal');
  assert.equal(idle().unattended, true);
  document.querySelectorAll = selector => selector.includes('dialog[open]') ? [table] : [];
  assert.equal(idle().canRenewBackground, false, 'visible dialog blocks even a hidden tab');
  assert.equal(idle().unattended, false);
}
for (const [type, target] of [
  ['input', { matches: () => true, form: {} }],
  ['change', { matches: () => true, closest: () => ({}) }],
  ['beforeinput', { matches: () => true, closest: () => null }],
  ['submit', { matches: () => true, closest: () => null }],
  ['input', { matches: () => false }],
]) {
  const { document, idle, listeners } = capture('ordinary');
  document.readyState = 'complete';
  document.visibilityState = 'hidden';
  document.querySelectorAll = () => [];
  listeners[type][0]({ isTrusted: true, target });
  clock += 3600_000;
  assert.equal(idle().unattended, false, type);
  assert.equal(idle().canRenewBackground, false, type);
}

for (const moneyline of [true, false]) {
  for (const boxed of [true, false]) {
    const { game, cells } = capture('wide-header', moneyline, { boxed, plain: true });
    assert.equal(cells.length, moneyline ? 9 : 8);
    assert.equal(game.firstHalfRunline.line, '2-50');
    assert.equal(game.firstHalfTotal.line, '113平');
    for (const mode of ['clipped', 'transparent-color', 'transparent-fill', 'overflow-zero', 'overflow-cropped',
      'hidden-child', 'transparent-child', 'overflow-fit', 'spread-hidden', 'total-hidden']) {
      const { game, cells } = capture(mode, moneyline, { boxed, full: true });
      const spread = mode === 'total-hidden' || mode === 'overflow-fit';
      const total = mode === 'spread-hidden' || mode === 'overflow-fit';
      assert.equal(cells.length, moneyline ? 9 : 8);
      assert.equal(cells[2].pair.length, spread ? 3 : 0, mode);
      assert.equal(cells[3].pair.length, total ? 5 : 0, mode);
      assert.equal(game.fullRunline?.line, spread ? '7-75' : undefined, mode);
      assert.equal(game.fullTotal?.line, total ? '235+50' : undefined, mode);
      assert.equal(game.firstHalfRunline.line, '2-50', mode);
      assert.equal(game.firstHalfTotal.line, '113平', mode);
    }
  }
  for (const mode of ['clipped', 'transparent-color', 'transparent-fill', 'overflow-zero', 'overflow-cropped',
    'overflow-fit', 'spread-hidden', 'total-hidden']) {
    const { game, cells } = capture(mode, moneyline, { boxed: true });
    const spread = mode === 'total-hidden' || mode === 'overflow-fit';
    const total = mode === 'spread-hidden' || mode === 'overflow-fit';
    assert.equal(cells.length, moneyline ? 9 : 8);
    assert.equal(cells.at(-3).pair.length, spread ? 3 : 0, mode);
    assert.equal(cells.at(-2).pair.length, total ? 5 : 0, mode);
    assert.equal(game.firstHalfRunline?.line, spread ? '2-50' : undefined, mode);
    assert.equal(game.firstHalfTotal?.line, total ? '113平' : undefined, mode);
    assert.equal(game.fullRunline.line, '5.5');
    assert.equal(game.fullTotal.line, '222.5');
  }
  for (const mode of ['ordinary', 'contents', 'away', 'split-header', 'wide-header', 'overflow-fit']) {
    const { game, cells } = capture(mode, moneyline);
    assert.equal(cells.length, moneyline ? 9 : 8);
    assert.equal(cells[1].pair.join('\n'), 'BKN 籃網\n滾球\nDET 活塞[主]\ngrade');
    assert.equal(game.awayCode, 'BKN');
    assert.equal(game.homeCode, 'DET');
    assert.equal(cells.at(-3).pair.join(' '), mode === 'away' ? '2-50 0.940 0.940' : '0.940 2-50 0.940');
    assert.equal(cells.at(-2).pair.join(' '), '113平 大 0.930 小 0.950');
    assert.equal(game.fullRunline.line, '5.5');
    assert.equal(game.fullTotal.line, '222.5');
    assert.equal(game.firstHalfRunline.line, '2-50');
    assert.equal(game.firstHalfRunline.lineSide, mode === 'away' ? 'away' : 'home');
    assert.equal(game.firstHalfTotal.line, '113平');
    assert.equal(game.firstHalfTotal.underWater, 0.95);
  }
  for (const mode of ['absent', 'empty', 'hidden', 'zero', 'transparent', 'transparent-child', 'hidden-child',
    'clipped', 'transparent-color', 'transparent-fill', 'overflow-zero', 'overflow-cropped',
    'wrong-column', 'wrong-team', 'wrong-header', 'period', 'prices', 'parity', 'baseball']) {
    const { game, cells } = capture(mode, moneyline);
    assert.equal(cells.length, moneyline ? 7 : 6, mode);
    assert.equal(game?.firstHalfRunline ?? null, null, mode);
    assert.equal(game?.firstHalfTotal ?? null, null, mode);
    if (mode !== 'baseball' && mode !== 'period') {
      assert.equal(game.fullRunline.line, '5.5', mode);
      assert.equal(game.fullTotal.line, '222.5', mode);
    }
  }
}
function assertSource(live, timestamp, kind) {
  const iso = timestamp ? new Date(timestamp).toISOString() : null;
  for (const record of [live, live.diagnostics]) {
    assert.equal(record.nbaSourceUpdatedAt, iso);
    assert.equal(record.nbaSourceUpdateKind, kind);
    assert.equal(record.activityAt, iso);
  }
  assert.equal(live.diagnostics.lastMutationAt, iso);
  assert.equal(live.observedAt, new Date(clock).toISOString());
  const parsed = parseTai888Capture(live, new Date(clock));
  const assessment = assessBoardCandidate({ capture: live, parsed, tabId: 1, frameId: 0 }, clock);
  const reason = !timestamp ? 'missing-nba-source-update' : clock - timestamp > 180000 ? 'stale-nba-source-update' : null;
  assert.deepEqual(assessment.issues, reason ? [reason] : []);
  assert.equal(assessment.ok, !reason);
}
for (const boxed of [true, false]) {
  const timeOrigin = at - 7200000;
  const { scan, mutate, resources, table, live, nodes } = capture('contents', true, { full: true, boxed, timeOrigin });
  assertSource(live, timeOrigin, 'DOCUMENT_LOAD');
  clock += 20000;
  resources.push({ name: 'https://tai888.in/account', initiatorType: 'xmlhttprequest', responseEnd: clock - timeOrigin });
  assertSource(scan(), timeOrigin, 'DOCUMENT_LOAD');
  const row = table.children.at(-1);
  const timer = new RenderedElement('SPAN', { fragments: [{ text: '每60秒更新' }] });
  assertSource(mutate({ type: 'childList', target: table, addedNodes: [timer] }), timeOrigin, 'DOCUMENT_LOAD');
  // A scan after changing visibility can see a different group of prices.
  // It cannot prove the source has refreshed.
  const total = row.children[3].children[0];
  total.color = 'transparent';
  assertSource(mutate({ type: 'childList', target: row.children[3], addedNodes: [total] }), timeOrigin, 'DOCUMENT_LOAD');
  total.color = '';
  // A hidden change followed by CSS unhide is still not a painted refresh.
  assertSource(scan(), timeOrigin, 'DOCUMENT_LOAD');
  const newQuoteAt = clock;
  const fragment = total.fragments[0];
  fragment.text = '237平';
  const changed = mutate({ type: 'characterData', target: nodes.get(fragment) });
  assertSource(changed, newQuoteAt, 'NBA_MARKET_CHANGE');
  assert.equal(parseTai888Capture(changed, new Date(clock)).games[0].fullTotal.line, '237平');
  clock += 60000;
  const half = row.children[7];
  // Neither reinserting the same painted quote nor redrawing an entire
  // unchanged row is proof of a source refresh.
  assertSource(mutate({ type: 'childList', target: half, addedNodes: [half.children[0]] }), newQuoteAt, 'NBA_MARKET_CHANGE');
  clock += 60000;
  // Neither the moneyline nor a non-market subtree is NBA quote evidence.
  assertSource(mutate({ type: 'childList', target: row, addedNodes: [row.children[5]] }), newQuoteAt, 'NBA_MARKET_CHANGE');
  total.color = 'transparent';
  assertSource(scan(), newQuoteAt, 'NBA_MARKET_CHANGE');
  total.color = '';
  assertSource(scan(), newQuoteAt, 'NBA_MARKET_CHANGE');
  assertSource(mutate({ type: 'childList', target: table, addedNodes: [row] }), newQuoteAt, 'NBA_MARKET_CHANGE');
}
assertSource(capture('ordinary', true, { timeOrigin: 0 }).live, null, null);
assertSource(capture('ordinary').live, at, 'DOCUMENT_LOAD');
assert.equal(capture('baseball').live?.nbaSourceUpdatedAt, undefined);

function snapshot(live) {
  const deviceId = 'nba-compact-layout-test';
  const payload = { ...parseTai888Capture(live, new Date(clock)), deviceId, readerVersion: manifest.version,
    expectedGameCount: 1, detectedGameCount: 1, pageActivityAt: live.nbaSourceUpdatedAt,
    nbaSourceUpdatedAt: live.nbaSourceUpdatedAt, nbaSourceUpdateKind: live.nbaSourceUpdateKind };
  payload.payloadHash = createHash('sha256').update(canonicalReaderPayload(payload)).digest('hex');
  return normalizeNbaReaderPayload(payload, { deviceId, now: clock });
}

for (const headerSize of [6, 8, 9]) {
  const options = { boxed: true, full: true, headerSize, timeOrigin: at - 10000 };
  const { live, table, mutate, nodes, scan } = capture('ordinary', true, options);
  const row = table.children.at(-1);
  const before = snapshot(live);
  assert.equal(before.games[0].fullTotal.line, '235+50');
  clock += 20000;
  const timeCell = row.children[0];
  assertSource(mutate({ type: 'childList', target: row, addedNodes: [timeCell] }), options.timeOrigin, 'DOCUMENT_LOAD');
  const changePrice = (cell, value) => {
    const fragment = cell.children[0].fragments[0];
    fragment.text = value;
    return mutate({ type: 'characterData', target: nodes.get(fragment) });
  };
  const fullAt = clock;
  const changed = changePrice(row.children[3], '237平');
  assertSource(changed, fullAt, 'NBA_MARKET_CHANGE');
  const full = snapshot(changed);
  assert.equal(full.games[0].fullTotal.line, '237平');
  assertNbaReaderMonotonic(before, full);
  const halfAt = clock;
  const halfTotal = headerSize === 6 ? row.children.at(-1) : row.children.at(-2);
  const halfChange = changePrice(halfTotal, '114平');
  assertSource(halfChange, halfAt, 'NBA_MARKET_CHANGE');
  const half = snapshot(halfChange);
  assert.equal(half.games[0].firstHalfTotal.line, '114平');
  assertNbaReaderMonotonic(full, half);
  halfTotal.children[0].color = 'transparent';
  changePrice(halfTotal, '115平');
  halfTotal.children[0].color = '';
  assertSource(scan(), halfAt, 'NBA_MARKET_CHANGE');
  for (const mode of ['wrong-header', 'period']) {
    const other = capture(mode, true, options);
    const market = other.table.children.at(-1).children[3];
    const ignored = other.mutate({ type: 'childList', target: market, addedNodes: [market.children[0]] });
    assert.equal(ignored?.nbaSourceUpdatedAt, live.nbaSourceUpdatedAt);
  }
}
// A vacant parity slot must not hide an actual price change in a complete,
// geometrically aligned standard board. No other mutation can renew it.
for (const headerSize of [8, 9]) {
  for (const absent of ['full', 'half', 'both']) {
    const timeOrigin = at - 7200000;
    const { table, mutate, nodes, scan } = capture('ordinary', true, { boxed: true, full: true, headerSize, timeOrigin });
    const row = table.children.at(-1);
    if (absent !== 'half') row.children[4].children = [];
    if (absent !== 'full') row.children.at(-1).children = [];
    assertSource(scan(), timeOrigin, 'DOCUMENT_LOAD');
    const change = (cell, price) => {
      const fragment = cell.children[0].fragments[0];
      fragment.text = price;
      return mutate({ type: 'characterData', target: nodes.get(fragment) });
    };
    const total = row.children[3];
    const fullAt = clock, full = change(total, '237平');
    assertSource(full, fullAt, 'NBA_MARKET_CHANGE');
    assert.equal(snapshot(full).games[0].fullTotal.line, '237平');
    const halfAt = clock, half = change(row.children.at(-2), '114平');
    assertSource(half, halfAt, 'NBA_MARKET_CHANGE');
    assert.equal(snapshot(half).games[0].firstHalfTotal.line, '114平');
    clock += 181000;
    assertSource(scan(), halfAt, 'NBA_MARKET_CHANGE');
    assertSource(mutate({ type: 'childList', target: row, addedNodes: [row.children[0]] }), halfAt, 'NBA_MARKET_CHANGE');
    total.children[0].color = 'transparent';
    change(total, '238平');
    total.children[0].color = '';
    assertSource(scan(), halfAt, 'NBA_MARKET_CHANGE');
  }
}
for (const mode of ['misaligned', 'bad-parity', 'wrong-header', 'period', 'short-row', 'off-column']) {
  const timeOrigin = at - 7200000;
  const { table, mutate, nodes } = capture(mode, mode !== 'short-row', { boxed: true, full: true, timeOrigin });
  const row = table.children.at(-1);
  if (mode === 'bad-parity') row.children[4].children[0].fragments[0].text = '第一節';
  else row.children[4].children = [];
  if (mode === 'misaligned') row.children.at(-1).left -= 160;
  const fragment = row.children[3].children[0].fragments[0];
  fragment.text = '237平';
  if (mode === 'off-column') fragment.left += 160;
  const changed = mutate({ type: 'characterData', target: nodes.get(fragment) });
  assert.equal(changed?.nbaSourceUpdatedAt, new Date(timeOrigin).toISOString(), mode);
}
{
  const timeOrigin = at - 7200000;
  const { table, mutate, nodes, scan } = capture('ordinary', true, { boxed: true, full: true, timeOrigin });
  const row = table.children.at(-1);
  row.children[0].children[0].fragments[0].text = '12-5';
  row.children[0].children[1].fragments[0].text = '8:05';
  assertSource(scan(), timeOrigin, 'DOCUMENT_LOAD');
  const stamp = clock, fragment = row.children[3].children[0].fragments[0];
  fragment.text = '237平';
  const changed = mutate({ type: 'characterData', target: nodes.get(fragment) });
  assertSource(changed, stamp, 'NBA_MARKET_CHANGE');
  assert.equal(parseTai888Capture(changed, new Date(clock)).games[0].boardTime, '08:05');
}
console.log('NBA full and half painted quotes, archive and independent source activity regression passed');
