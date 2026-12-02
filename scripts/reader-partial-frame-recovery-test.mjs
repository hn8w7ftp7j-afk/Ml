import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../reader/background.js', import.meta.url), 'utf8').replace(/^import .*?;\n/gm, '');
const registry = readFileSync(new URL('../reader/league-registry.js', import.meta.url), 'utf8');
const version = JSON.parse(readFileSync(new URL('../reader/manifest.json', import.meta.url), 'utf8')).version;
const event = { addListener() {} };
const top = { frameId: 0, documentId: 'top', url: 'https://tai888.in/' };
const board = { frameId: 9, documentId: 'board', url: 'https://odds.tai888.in/board' };
const foreign = { frameId: 25, documentId: 'other', url: 'https://example.test/' };
const inherited = { frameId: 18, documentId: 'inherited', url: 'about:blank' };
const reply = recordCount => ({ ok: true, capture: { readerVersion: version, captures: [],
  seenCaptureVersion: 'READER-SEEN-CAPTURE-v1', frameEvidence: { rowModule: true, recordCount } } });

function setup({ frames = [foreign, board, top, inherited], shellRecords = 0, recover = false, changed = false, switchTab = false } = {}) {
  const tab = { id: 4, url: top.url, active: true };
  const calls = { recover: [], reload: [], sync: [], scans: 0 };
  let restored = false;
  let activeQueries = 0;
  const chrome = {
    runtime: { onInstalled: event, onStartup: event, onMessage: event }, alarms: { onAlarm: event },
    tabs: {
      onUpdated: event,
      async query(options) {
        assert.ok(options.url.includes('https://tai888.in/*'));
        if (options.active) {
          assert.equal(options.lastFocusedWindow, true);
          if (++activeQueries === 2 && switchTab) return [{ ...tab, id: 55 }];
        }
        return [tab];
      },
      async sendMessage(id, { type }, target) {
        assert.equal(id, tab.id);
        if (type === 'TAI888_READER_RECOVER') {
          calls.recover.push(target.documentId);
          if (recover && target.documentId === board.documentId) {
            restored = true;
            return reply(4);
          }
          throw new Error('No receiver');
        }
        const frameId = target.documentId ? frames.find(frame => frame.documentId === target.documentId)?.frameId : target.frameId;
        if (frameId === top.frameId) return reply(shellRecords);
        if (frameId === board.frameId && restored) return reply(4);
        throw new Error('No receiver');
      },
      async reload(id) { calls.reload.push(id); },
    },
    webNavigation: { async getAllFrames() {
      calls.scans++;
      if (changed && calls.scans > 1) return [top, { ...board, documentId: 'new-page' }];
      return frames;
    } },
    storage: { local: { async get() { return { readerToken: 'fixture' }; }, async set() {} } },
  };
  const context = vm.createContext({ chrome, URL, setTimeout, clearTimeout, calls, tab });
  vm.runInContext(registry, context);
  vm.runInContext(source, context);
  vm.runInContext("wait = async () => {}; syncNow = async (...args) => { calls.sync.push(args); return { ok: true }; };", context);
  const run = code => vm.runInContext(code, context);
  const sync = () => run("performSyncAttempt('alarm', null, { leagues: {}, authority: {} })");
  return { calls, run, sync };
}

const recoverable = setup({ recover: true });
await recoverable.sync();
assert.deepEqual(recoverable.calls.recover, ['board']);
assert.equal(recoverable.calls.scans, 2, 'a restored listener is rescanned through the normal flow');
assert.deepEqual(recoverable.calls.reload, []);

const unavailable = setup();
await unavailable.sync();
await unavailable.sync();
assert.deepEqual(unavailable.calls.recover, ['board'], 'unresponsive children respect the cooldown');
assert.deepEqual(unavailable.calls.reload, [], 'automatic sync cannot reload a partially responsive tab');
await unavailable.run('repairReader()');
await unavailable.run('repairReader()');
assert.deepEqual(unavailable.calls.reload, [4]);

for (const options of [
  { frames: [top, foreign, inherited] },
  { frames: [top, { ...board, url: 'https://tai888.in.example.test/' }] },
  { frames: [top, { ...board, url: 'http://odds.tai888.in/' }] },
  { shellRecords: 12 },
]) {
  const other = setup(options);
  await other.sync();
  await other.run('repairReader()');
  assert.deepEqual(other.calls.recover, []);
  assert.deepEqual(other.calls.reload, []);
  assert.deepEqual(Array.from(other.calls.sync[0]), ['manual', 4]);
}

for (const options of [
  { changed: true }, { switchTab: true },
  { frames: [top, { ...board, documentId: undefined }] },
  { frames: [{ ...top, documentId: undefined }, board] },
]) {
  const unverified = setup(options);
  const result = await unverified.run('repairReader()');
  assert.equal(result.ok, false);
  assert.deepEqual(unverified.calls.reload, []);
}
console.log('Reader partial-frame recovery passed');
