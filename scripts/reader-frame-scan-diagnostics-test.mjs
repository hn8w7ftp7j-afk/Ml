import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';
import { createDiagnosticOutbox } from '../reader/diagnostic-outbox.js';

const source = name => readFileSync(new URL('../reader/' + name, import.meta.url), 'utf8');
const privateText = 'private-account-text';
const label = '聯盟：英格蘭超級聯賽(45)';
const listener = { addListener() {} };
let receive;
const content = vm.createContext({
  chrome: { runtime: { onMessage: { addListener(fn) { receive = fn; } } } },
  addEventListener() {}, setInterval() {}, document: { addEventListener() {} },
});
vm.runInContext(source('tai888-content.js'), content);
let withoutModules;
receive({ type: 'TAI888_CAPTURE_BASEBALL_TABLE' }, {}, response => { withoutModules = response; });
assert.equal(withoutModules.ok, true);
assert.deepEqual({ ...withoutModules.capture.frameEvidence }, { rowModule: false, tableModule: false, cardModule: false });

let readerVersion;
const reply = capture => ({ ok: true, capture: {
  readerVersion, captures: [], seenCaptureVersion: 'READER-SEEN-CAPTURE-v1', ...capture,
} });
const worker = vm.createContext({
  setTimeout, clearTimeout, URL,
  chrome: {
    runtime: { onInstalled: listener, onStartup: listener, onMessage: listener }, alarms: { onAlarm: listener },
    webNavigation: { async getAllFrames({ tabId }) {
      if (tabId === 80246) throw Error(privateText);
      return [
        { frameId: 0, parentFrameId: -1, url: 'https://tai888.in/' },
        { frameId: 80241, parentFrameId: 0, url: 'https://tai888.in/' },
        { frameId: 80242, parentFrameId: 0, url: 'https://example.invalid/' },
        { frameId: 80243, parentFrameId: 0, url: 'https://odds.tai888.in/' + privateText },
        { frameId: 80244, parentFrameId: 0, url: 'about:srcdoc' },
      ];
    } },
    tabs: { onUpdated: listener, async sendMessage(tabId, message, { frameId }) {
      assert.equal(message.type, 'TAI888_CAPTURE_BASEBALL_TABLE');
      if (tabId === 80246) return withoutModules;
      if (frameId === 80241) return reply({ readerVersion: '1.0' });
      if (frameId === 80242) return { ok: false, error: privateText };
      if (frameId === 80243) throw Error(privateText);
      if (frameId === 80244) return null;
      return reply({
        frameEvidence: { rowModule: true, recordCount: 20, physicalGroups: 1, geometryGroups: 2, tableModule: true, cardModule: true, token: privateText },
        sectionDiagnostics: [{ league: 'EPL', label, accepted: true }],
        soccerLayouts: [{ league: 'EPL', label, samples: [privateText], paths: {
          geometry: { tableCount: 0, sawLeagueMarker: true, issues: ['SOCCER_TABLE_IDENTITY_INVALID', privateText] },
        } }],
      });
    } },
  },
});
vm.runInContext(source('league-registry.js'), worker);
vm.runInContext(source('background.js').replace(/^import .*?;\n/gm, ''), worker);
readerVersion = vm.runInContext('VERSION', worker);
const { frameScan } = await vm.runInContext('collectCandidates([{id:80245}, {id:80246}])', worker);
assert.deepEqual([frameScan.attempted, frameScan.replied, frameScan.versionMismatch, frameScan.rejected, frameScan.noReply], [6, 2, 1, 1, 2]);
assert.equal(frameScan.enumerationFailures, 1);
assert.equal(frameScan.processingErrors, 0);
assert.deepEqual(Array.from(frameScan.details, x => [x.tab, x.frame]), [[1,1], [1,2], [1,3], [1,4], [1,5], [2,1]]);
assert.equal(frameScan.details[0].evidence.recordCount, 20);
assert.equal(Object.hasOwn(frameScan.details[5].evidence, 'recordCount'), false);
assert.equal(frameScan.soccer.EPL.acceptedHeadings, 1);
assert.equal(frameScan.soccer.EPL.layouts, 1);
assert.equal(frameScan.soccer.EPL.geometry.markers, 1);
assert.deepEqual(Array.from(frameScan.soccer.EPL.geometry.issues), ['SOCCER_TABLE_IDENTITY_INVALID']);
assert.equal(frameScan.soccer.UCL.layouts, 0);

const report = { schema: DIAGNOSTIC_SCHEMA, createdAt: new Date().toISOString(), readerVersion, reportId: randomUUID(), syncTrigger: 'alarm' };
assert.equal(Object.hasOwn(sanitizeDiagnosticReport(report), 'frameScan'), false);
const oldScan = { noReply: 1, details: [{ tab: 1, frame: 2, outcome: 'noReply' }] };
const previous = sanitizeDiagnosticReport({ ...report, readerVersion: '2.1.66', frameScan: oldScan }).frameScan;
assert.deepEqual(previous.details, oldScan.details);
assert.equal(Object.hasOwn(previous, 'noReplyBySource'), false);
const stored = { readerToken: 'fixture', deviceId: 'test' };
let persisted;
const storage = { async get() { return structuredClone(stored); }, async set(updates) { Object.assign(stored, updates); } };
const outbox = createDiagnosticOutbox({ storage, async upload(input) {
  persisted = sanitizeDiagnosticReport(input);
  return { ok: true, durable: true, reportId: input.reportId, receivedAt: new Date().toISOString() };
} });
frameScan.details[0].url = privateText;
frameScan.details[0].evidence.body = privateText;
frameScan.soccer.EPL.geometry.issues.push(privateText);
const measured = { tai888: 1, inherited: 1, other: 0, unknown: 0 };
assert.deepEqual({ ...frameScan.noReplyBySource }, measured);
assert.equal(frameScan.details[0].level, 'top');
assert.equal(frameScan.details[4].sourceKind, 'inherited');
const classified = structuredClone(frameScan);
classified.noReplyBySource[privateText] = 20;
classified.details[1].level = privateText;
classified.details[1].sourceKind = privateText;
await outbox.enqueue({ ...report, frameScan: classified });
await outbox.flush();
assert.equal(stored.diagnosticDelivery.state, 'sent');
assert.equal(persisted.frameScan.replied, 2);
assert.equal(persisted.frameScan.soccer.EPL.geometry.markers, 1);
assert.deepEqual(persisted.frameScan.noReplyBySource, measured);
assert.deepEqual(persisted.frameScan.details.map(({ level, sourceKind }) => [level, sourceKind]),
  [['top', 'tai888'], [undefined, undefined], ['child', 'other'], ['child', 'tai888'],
    ['child', 'inherited'], ['top', 'unknown']]);
assert.ok(!JSON.stringify(persisted.frameScan).includes(privateText));
assert.ok(!JSON.stringify(persisted.frameScan).includes('8024'));
const bounded = sanitizeDiagnosticReport({ ...report, frameScan: { attempted: 60, noReply: 60,
  noReplyBySource: { tai888: 24, inherited: 0, other: 36, unknown: 0 },
  details: Array.from({ length: 60 }, (_, i) => ({ tab: 1, frame: i + 1, level: 'child',
    outcome: 'noReply', sourceKind: i < 24 ? 'tai888' : 'other' })) } });
assert.equal(bounded.frameScan.details.length, 24);
assert.equal(bounded.frameScan.noReplyBySource.other, 36);
for (const invalid of [{ tai888: -1, inherited: 3, other: 0, unknown: 0 }, { ...measured, unknown: 2 }, {}]) {
  const clean = sanitizeDiagnosticReport({ ...report, frameScan: { ...classified, noReplyBySource: invalid } });
  assert.equal(Object.hasOwn(clean.frameScan, 'noReplyBySource'), false);
}
assert.equal(Object.hasOwn(sanitizeDiagnosticReport({ ...report, frameScan, syncTrigger: 'auto-setting', autoEnabled: true }), 'frameScan'), false);
console.log('Reader automatic frame scan coverage and privacy regression passed');
