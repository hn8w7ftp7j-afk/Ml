import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { deriveNbaRawSeenHistory, reassembleNbaRawSeenBatch } from '../lib/nba/raw-seen-history.js';
import { parseTai888Capture, readerMarketProperties } from '../reader/parser.js';
import '../reader/row-normalizer.js';

// The fixture retains the original cell order and split quote fragments, but
// no screen coordinates. Synthesize only the cell positions and header variants.
const parts = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/nba/nba-seen-pregame-20261108.json.gz', import.meta.url))));
const { evidence } = reassembleNbaRawSeenBatch(parts);
const archive = deriveNbaRawSeenHistory(parts);
const source = evidence.tables[archive.games[0].markets[0].source.tableIndex];
const games = archive.games.map(game => {
  const { tableIndex, rowIndex } = game.markets[0].source;
  return evidence.tables[tableIndex].rows[rowIndex].cells.map(({ pair }, index) => {
    if (index === 0) return pair;
    const split = index === 1 ? pair.findIndex(value => value.includes('[主]'))
      : pair.findIndex(value => /^\d\.\d{3}$/.test(value)) + 1;
    assert.ok(split > 0);
    return [pair.slice(0, split).join(' '), pair.slice(split).join(' ')];
  });
});
assert.deepEqual(games.map(row => row.length).sort(), [8, 9, 9, 9, 9]);

function record(columns, order) {
  const top = order * 60;
  const cells = columns.map((lines, index) => {
    const left = index * 100;
    return { text: lines.join(' '), lines, left, right: left + 100,
      rows: lines.map((text, n) => ({ text, left, top: top + 18 * n })) };
  });
  return { order, top, bottom: top + 40, text: cells.map(c => c.text).join(' '), cells };
}

function normalize(headers, rows, expectedLeague = 'NBA', marker = source.sectionTitle) {
  const records = [headers.map(value => [value]), [[marker]], ...rows].map(record);
  return globalThis.Tai888RowNormalizer.normalizeRowRecords(records, { expectedLeague });
}

function replay(headers, rows = games) {
  const normalized = normalize(headers, rows);
  return parseTai888Capture({ version: 'TAI888-DOM-CAPTURE-v2.2.0', league: 'NBA',
    sourceHost: 'www.tai888.in', observedAt: evidence.observedAt, ...normalized }, new Date(evidence.observedAt));
}

const keys = readerMarketProperties('NBA');
const quote = m => m?.lineSide ? [m.line, m.lineSide, m.awayWater, m.homeWater] : [m?.line, m?.overWater, m?.underWater];
const variants = [
  source.headers,
  ...[' ', '\n', '\u3000'].map(space => source.headers.map(h => h.replace('上半', '上半' + space))),
  source.headers.map(h => h.replace('上半', '上半場')),
  source.headers.map(h => h.replace('讓球', '讓分')),
  ['時 間', '主客 隊伍', '全場 讓分', '全場 大小', '單 雙', '獨 贏', '上 半 場 讓 分', '上半 場 大小', '上半 場 單雙'],
  ['时间', '主客队伍', '让分', '大小盘', '单双', '独赢', '上半场 让球', '上半场 大小', '上半场 单双'],
];
for (const headers of variants) {
  // Remove both half quotes, retaining the last odd/even and any moneyline.
  // The resulting six- and seven-cell rows cannot create either HT market.
  const fullOnly = games.map(row => [...row.slice(0, -3), row.at(-1)]);
  assert.deepEqual(fullOnly.map(row => row.length).sort(), [6, 7, 7, 7, 7]);
  for (const rows of [games, fullOnly]) {
    const result = replay(headers, rows);
    assert.deepEqual(result.parseIssues, []);
    assert.equal(result.games.length, 5);
    for (const original of archive.games) {
      const game = result.games.find(g => g.awayCode === original.awayKey && g.homeCode === original.homeKey);
      assert.ok(game);
      const count = rows === games ? 4 : 2;
      assert.deepEqual(keys.slice(0, count).map(k => quote(game[k])), original.markets.slice(0, count).map(quote));
      for (const key of keys.slice(count)) {
        assert.equal(game[key], null);
        assert.equal(game.marketStates[key], 'UNAVAILABLE');
      }
    }
  }
}

for (const period of ['下半', '半場', '第一節', '前五']) {
  const result = replay(source.headers.map(h => h.replace('上半', period)));
  assert.equal(result.games.length, 5);
  assert.ok(result.games.every(g => !g.firstHalfRunline && !g.firstHalfTotal));
  if (period === '前五') assert.ok(result.parseIssues.includes('wrong-period-header:NBA:first-five'));
}
const unknown = replay(variants[1].map(h => h === '獨贏' ? '其他' : h)).games.find(g => g.homeCode === 'OKC');
assert.equal(unknown.firstHalfRunline, null);
assert.equal(unknown.firstHalfTotal, null);
assert.equal(normalize(variants[1], games, 'MLB').tables.length, 0);

// The same split labels in a baseball section must not gain NBA authority.
const baseball = structuredClone(games[0]);
baseball[1] = ['BOS-紅襪', 'NYY-洋基[主]'];
const baseballRow = headers => normalize(headers, [baseball], 'MLB', '聯盟：MLB 美國職棒(1)').tables[0].rows[0];
for (const index of [6, 7]) {
  assert.deepEqual(baseballRow(variants[1]).cells[index].pair, ['', '']);
  assert.deepEqual(baseballRow(source.headers.map(h => h.replace('上半', '前五'))).cells[index].pair, baseball[index]);
}
console.log('NBA Reader half headers PASS: 5 archived games, 8 header variants, full-only rows and league isolation');
