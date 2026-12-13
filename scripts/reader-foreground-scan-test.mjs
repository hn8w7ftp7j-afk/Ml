import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';

const event = { addListener() {} };
const tabs = [17892, 18673].map(id => ({ id, active: true, url: 'https://www.tai888.in/newapp/index.html' }));
const reports = [];
const state = { readerToken: 'fixture', deviceId: 'fixture', pairedAt: 1, autoEnabled: true };
let focused = tabs[1], listen, hold;
const chrome = {
  runtime: { onInstalled: event, onStartup: event, onMessage: { addListener(fn) { listen = fn; } } },
  tabs: { onUpdated: event, async query(options) {
    assert.ok(options.url.includes('https://tai888.in/*'));
    if (!options.active) return tabs;
    assert.equal(options.lastFocusedWindow, true);
    return focused ? [focused] : [];
  } },
  alarms: { onAlarm: event },
  storage: { local: { async get() { return state; }, async set(values) { Object.assign(state, values); } } },
};
const scan = { silentTabIds: [], emptyCaptures: [], sections: [], soccerLayouts: [], candidates: [], frameScan: { details: [] } };
const worker = vm.createContext({ chrome, URL, setTimeout, clearTimeout, crypto: { randomUUID }, DIAGNOSTIC_SCHEMA,
  getScan: async () => { if (hold) await hold; return scan; },
  observe(report) { reports.push(sanitizeDiagnosticReport(report)); } });
const source = name => readFileSync(new URL('../reader/' + name, import.meta.url), 'utf8');
const run = code => vm.runInContext(code, worker);
run(source('background.js').replace(/^import .*?;\n/gm, ''));
run(`const realCollect = collectCandidates; collectCandidates = getScan; recoverTabs = async () => false;
  getMarketOutbox = () => ({flush: async () => {}});
  getSeenOutbox = () => ({flush: async () => {}, status: async () => ({})});
  getDiagnosticOutbox = () => ({enqueue: observe, flush: async () => {}})`);
const sync = () => new Promise(resolve => listen({ type: 'SYNC_NOW' }, {}, resolve));
const plain = item => JSON.parse(JSON.stringify(item));
const missing = { state: 'SCANNED', tab: 2, soccer: { EPL: 'NOT_DETECTED', UCL: 'NOT_DETECTED' } };
scan.sections = [{ tabId: tabs[0].id, league: 'EPL', accepted: true }];
let result = await sync();
assert.deepEqual(plain(result.foreground), missing, 'another active window cannot supply football evidence');
assert.deepEqual(reports.at(-1).foreground, missing);
assert.ok(!JSON.stringify(reports.at(-1)).includes('18673'));
focused = tabs[0];
assert.equal((await sync()).foreground.soccer.EPL, 'HEADING');
focused = null;
assert.deepEqual(plain((await sync()).foreground), { state: 'OUTSIDE' });
focused = tabs[1];
scan.silentTabIds = [tabs[1].id];
assert.deepEqual(plain((await sync()).foreground), { state: 'NO_REPLY', tab: 2 });
scan.silentTabIds = [];

const closed = { tabId: focused.id, parsed: { league: 'UCL', games: [{ markets: [] }] } };
const open = { tabId: focused.id, parsed: { league: 'EPL', games: [{ markets: [{}] }] } };
worker.example = { ...scan, candidates: [closed, open] };
worker.tabsList = tabs;
assert.deepEqual(plain(run('describeForegroundScan(18673, 18673, tabsList, example).soccer')),
  { EPL: 'QUOTES', UCL: 'GAMES' });

// A pending popup is fulfilled by a new manual scan, not by the heartbeat's result.
let release;
hold = new Promise(resolve => { release = resolve; });
const alarm = run("syncNow('alarm')");
const pending = sync();
await new Promise(resolve => setImmediate(resolve));
focused = tabs[0];
release();
await alarm;
assert.deepEqual(plain((await pending).foreground), { state: 'CHANGED' });
assert.deepEqual(reports.at(-1).foreground, { state: 'CHANGED' });
assert.equal(reports.at(-2).syncTrigger, 'alarm');
assert.equal(reports.at(-2).foreground, undefined);
hold = null;
assert.equal((await sync()).foreground.soccer.EPL, 'HEADING');

const report = reports.at(-1);
const tampered = { ...report, foreground: { ...missing, tabId: 18673, url: 'https://private.invalid/',
  soccer: { ...missing.soccer, unrelated: 'private' } } };
assert.deepEqual(sanitizeDiagnosticReport(tampered).foreground, missing);
assert.equal(sanitizeDiagnosticReport({ ...tampered, tabCount: 1 }).foreground, undefined);
assert.equal(sanitizeDiagnosticReport({ ...report, foreground: undefined }).foreground, undefined);

// The popup's real message renderer keeps page-local evidence distinct from a
// successful global sync, including when the active page has no football.
let output;
const popup = vm.createContext({ show(message, tone) { output = { message, tone }; } });
const popupSource = source('popup.js');
vm.runInContext(popupSource.slice(popupSource.indexOf('function showSyncResult'), popupSource.indexOf('function show(')), popup);
popup.result = { ok: true, foreground: missing, message: '全部分頁共同步 1 個聯盟' };
vm.runInContext('showSyncResult(result)', popup);
assert.match(output.message, /目前分頁：英超未辨識到，歐冠未辨識到。全部分頁共同步 1 個聯盟/);
assert.equal(output.tone, '');
console.log('Reader focused-tab capture, queued sync, popup feedback and durable diagnostics passed');

// A permitted board may be a child of an unlisted outer document. The
// popup window, not the worker's last focused window, selected this tab.
const target = { id: 56199, windowId: 12 };
const foreign = { frameId: 0, url: 'https://private.invalid/?secret', documentId: 'wrapper' };
const child = { frameId: 9, url: 'https://www.tai888.in/newapp/', documentId: 'child' };
const unrelated = { frameId: 2, url: 'https://unrelated.invalid/', documentId: 'other' };
const sender = { id: 'extension', url: 'chrome-extension://extension/popup.html' };
const memory = new Map();
const sent = [];
let frames = [foreign, unrelated, child];
chrome.runtime.id = sender.id;
chrome.runtime.getURL = path => 'chrome-extension://extension/' + path;
chrome.storage.session = {
  async getKeys() { return [...memory.keys()]; },
  async set(values) { for (const [key, value] of Object.entries(values)) memory.set(key, value); },
  async get(keys) { return Object.fromEntries(keys.map(key => [key, memory.get(key)])); },
  async remove(key) { memory.delete(key); },
};
chrome.tabs.query = async options => options.windowId === target.windowId ? [target] : [];
chrome.tabs.get = async id => ({ ...target, id, active: true });
chrome.webNavigation = { async getAllFrames() { return frames; } };
chrome.tabs.sendMessage = async (id, message, options) => {
  sent.push([id, options.documentId]);
  return { ok: true, capture: { readerVersion: run('VERSION'), captures: [],
    seenCaptureVersion: 'READER-SEEN-CAPTURE-v1',
    sectionDiagnostics: [{ league: 'EPL', label: '聯盟: 英格蘭超級聯賽(25)', accepted: true }] } };
};
worker.target = target;
worker.sender = sender;
worker.childURL = child.url;
assert.equal(run('popupTarget({ target }, { ...sender, tab: target, url: childURL })'), null);
assert.equal(run('popupTarget({ target }, { ...sender, url: "https://private.invalid/" })'), null);
assert.deepEqual(plain(run('popupTarget({ target }, sender)')), target);
assert.equal((await run('readerSources()')).tabs.length, 0);
const manualScan = () => new Promise(resolve => listen({ type: 'SYNC_NOW', target }, sender, resolve));
run('collectCandidates = realCollect');
const embedded = await manualScan();
assert.deepEqual(plain(embedded.foreground), { state: 'SCANNED', tab: 1,
  soccer: { EPL: 'HEADING', UCL: 'NOT_DETECTED' } });
assert.deepEqual(sent, [[target.id, child.documentId]]);
assert.equal(reports.at(-1).frameScan.details[0].level, 'child');
assert.doesNotMatch(JSON.stringify(reports.at(-1)), /56199|private.invalid|unrelated.invalid|wrapper/);
assert.deepEqual([...memory.values()], ['wrapper']);
const saved = await run('readerSources()');
assert.equal(saved.tabs.length, 1);
frames = [{ ...foreign, documentId: 'navigated' }, child];
worker.oldTabs = saved.tabs;
await run('collectCandidates(oldTabs)');
assert.equal(sent.length, 1, 'do not send to a replaced document');
assert.equal((await run('readerSources()')).tabs.length, 0);
assert.equal(memory.size, 0);
for (const [url, reason] of [['https://private.invalid/', 'NO_SOURCE'], ['http://www.tai888.in/', 'HTTP'],
  ['https://www.tai888.in/', 'ACCESS']]) {
  frames = [{ ...foreign, url }, unrelated];
  await manualScan();
  assert.deepEqual(reports.at(-1).foreground, { state: 'OUTSIDE', reason });
}
assert.equal(sent.length, 1);
console.log('Reader popup window binding, permitted embedded source, navigation and scoped diagnostics passed');
