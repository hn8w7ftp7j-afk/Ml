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
run(`collectCandidates = getScan; recoverTabs = async () => false;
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
