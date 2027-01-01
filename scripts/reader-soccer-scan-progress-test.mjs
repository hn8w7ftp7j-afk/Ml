import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const listener = { addListener() {} };
const timers = new Map();
let answer, sequence = 0;
const worker = vm.createContext({
  setTimeout(callback, milliseconds) {
    assert.equal(milliseconds, 8000);
    timers.set(++sequence, callback);
    return sequence;
  },
  clearTimeout(id) { timers.delete(id); },
  chrome: {
    runtime: { onInstalled: listener, onStartup: listener, onMessage: listener },
    alarms: { onAlarm: listener },
    tabs: { onUpdated: listener, sendMessage: () => new Promise(resolve => { answer = resolve; }) },
  },
});
const run = text => vm.runInContext(text, worker);
run(readFileSync('reader/background.js', 'utf8').replace(/^import .*?;\n/gm, ''));
const send = () => run("messageFrame(8, 0, 'TAI888_CAPTURE_BASEBALL_TABLE', 'doc')");
const progress = (league, reason='SCAN', doc='doc', frame=0) =>
  run(`noteBoardScanProgress({tab:{id:8},frameId:${frame},documentId:'${doc}'},
    {league:'${league}',captureReasons:['${reason}'],readerVersion:VERSION})`);
function tick() {
  assert.equal(timers.size,1);
  const [[id, callback]] = timers;
  timers.delete(id);
  callback();
}
for (const scenario of [[],['NHL'],['NBA','MUTATION'],['NBA','SCAN','other'],['NBA','SCAN','doc',2],['EPL','MUTATION'],['EPL','SCAN','stale'],['UCL','SCAN','doc',3]]) {
  const wait = send();
  if (scenario.length) progress(...scenario);
  tick();
  assert.equal(timers.size,0);
  assert.equal(await wait,null);
  assert.equal(run('inFlightFrames.size'),0);
}
for (const sport of ['NBA','EPL']) {
const live = send();
progress(sport);
tick();
assert.equal(timers.size,1);
answer({ok:true});
assert.equal((await live).ok,true);
assert.equal(timers.size,0);
}
const slow = send();
progress('UCL');
tick();
progress('UCL');
tick();
assert.equal(await slow,null);
answer({ok:true});
assert.equal(run('inFlightFrames.size'),0);
assert.equal(timers.size,0);
console.log('PASS same-document NBA and football progress: a single bounded wait, no raw substitution or late reuse');
