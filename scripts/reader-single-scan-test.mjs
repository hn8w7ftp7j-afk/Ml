import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { Clock, desktopDocument, manifest, now, RenderedElement } from './helpers/soccer-reader-dom-fixture.mjs';

// Count actual DOM operations, not wall time on a particular CI runner.
// The board is behind 456 unrelated rows plus ten smaller foreign tables.
const { document } = desktopDocument('EPL', { precedingRows: 456, precedingTables: 11 });
const table = document.body.children.at(-1);
const price = table.children[2].children[4];
const queries = new Map(), seen = [];
const query = document.querySelectorAll.bind(document);
document.querySelectorAll = selector => {
  queries.set(selector, (queries.get(selector) || 0) + 1);
  return query(selector);
};
let priceWalks = 0, handler, observer;
const walker = document.createTreeWalker.bind(document);
document.createTreeWalker = (node, ...args) => {
  if (node === price) priceWalks++;
  return walker(node, ...args);
};
const context = vm.createContext({
  document, location: document.location, Element: RenderedElement, URL, Date: Clock, console,
  NodeFilter: { SHOW_TEXT: 4, FILTER_REJECT: 2, FILTER_ACCEPT: 1 },
  Node: { ELEMENT_NODE: 1, DOCUMENT_POSITION_FOLLOWING: 4, DOCUMENT_POSITION_PRECEDING: 2 },
  getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
  performance: { timeOrigin: now, now: () => 0, getEntriesByType: () => [] },
  MutationObserver: class { constructor(callback) { observer = callback; } observe() {} disconnect() {} },
  chrome: { runtime: { id: 'scan-test', onMessage: { addListener(listener) { handler = listener; } },
    async sendMessage(message) {
      if (message.type === 'TAI888_SEEN_CAPTURE') seen.push(message.evidence);
      return {};
    } } },
  addEventListener() {}, setInterval() {}, setTimeout() {}, clearTimeout() {},
});
for (const file of manifest.content_scripts[0].js) {
  vm.runInContext(fs.readFileSync(`reader/${file}`, 'utf8'), context, { filename: file });
}

function read(type = 'TAI888_CAPTURE_BASEBALL_TABLE') {
  queries.clear();
  seen.length = priceWalks = 0;
  let response;
  handler({ type }, {}, value => { response = value; });
  assert.equal(response?.ok, true);
  assert.equal(queries.get('*'), 2, 'raw evidence and bounded live layout each walk the roots once');
  assert.equal(queries.get('div,span,h1,h2,h3,h4,p,strong,button'), 1, 'card paths share one heading list');
  assert.equal(queries.get('div,li'), 1, 'desktop and geometry paths share candidate nodes');
  assert.equal(priceWalks, 2, 'one raw price read and one live read across generic, physical and geometry paths');
  assert.ok(response.capture.frameEvidence.recordCount > 456);
  assert.ok(response.capture.captures.every(item => item.league === 'EPL'));
  return response.capture.captures[0];
}

const original = read();
assert.equal(original.tables[0].rows[0].cells[2].pair[1], '1-50 1.070');
assert.equal(original.diagnostics.headerCount, 1);
price.fragments[0].text = '1.080';
seen.length = 0;
observer([{ target: price }]);
assert.ok(seen.some(item => JSON.stringify(item.tables).includes('1.080')), 'mutation evidence must see new prices immediately');
price.fragments[0].text = '1.090';
const changed = read('TAI888_READER_RECOVER');
assert.equal(changed.tables[0].rows[0].cells[2].pair[1], '1-50 1.090');
assert.notEqual(changed.marketHash, original.marketHash);
assert.ok(seen.some(item => JSON.stringify(item.tables).includes('1.090')));

const header = table.children.shift();
const partial = read();
assert.equal(partial.tables.length, 0, 'old headers cannot survive the next scan');
assert.ok(seen.some(item => item.league === 'EPL' && item.tables.some(t => t.rows.length && !t.headers.length)));
table.children.unshift(header);
assert.equal(read().marketHash, changed.marketHash);
console.log('PASS Reader per-scan DOM reuse, independent raw evidence, live mutation, recovery, missing and restored headers');
