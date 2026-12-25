import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { validNbaJob } from '../lib/nba/analysis-job-display.js';
import { prepareNbaNotification } from '../lib/nba/analysis-notification-start.js';
const source = readFileSync(new URL('../app/nba/main-workspace.js', import.meta.url), 'utf8');
const start = source.slice(source.indexOf('  async function start('), source.indexOf('  const changeDate'));
for (const prepare of [() => new Promise(() => {}), () => Promise.reject(new Error('push unavailable')), () => { throw new Error('push blocked'); }]) {
  let submissions = 0, boardReads = 0, job;
  const board = { date: '2026-10-06', rows: [{ canAnalyze: true, result: null }], tasks: [{ nbaQuery: { id: '401898388' }, game: { id: 'nba:espn:game:401898388' } }] };
  const context = vm.createContext({ AbortController, readerWait: { current: null }, operation: { current: false }, busy: false, jobRef: { current: null }, nbaBatchLoaded: true, allRun: { runId: 'prior-global-batch' }, notification: { current: { prepare } }, prepareNbaNotification,
    date: '2026-10-05', dateRef: { current: '2026-10-05' }, load: async () => { boardReads++; return board; }, crypto: { randomUUID: () => 'fixture-uuid' }, Date,
    setStarting() {}, setError() {}, setMessage() {}, setProgress() {}, setRows() {}, store: () => true, setJob: value => { job = value; },
    api: async (url, options) => { submissions++; assert.equal(context.jobRef.current.supersedesBatchRunId, 'prior-global-batch'); assert.equal(context.jobRef.current.requestId, 'nba-analysis-fixture-uuid'); assert.equal(url, '/api/analysis-jobs'); assert.equal(JSON.parse(options.body).date, board.date); return { runId: 'fixture-run-id' }; } });
  vm.runInContext(start + '\nthis.startNba = start;', context);
  await Promise.race([context.startNba(), new Promise((_, reject) => { const timer = setTimeout(() => reject(new Error('notification blocked analysis')), 500); timer.unref(); })]);
  assert.equal(boardReads, 1); assert.equal(submissions, 1); assert.equal(job.status, 'running'); assert.equal(job.supersedesBatchRunId, 'prior-global-batch'); assert.equal(context.operation.current, false);
  board.readerUpdateRequired = true;
  let blockedMessage = '';
  context.setMessage = message => { blockedMessage = message; };
  await context.startNba();
  assert.equal(boardReads, 2);
  assert.equal(submissions, 1, 'a legacy rescan cannot relaunch a previously eligible task');
  assert.match(blockedMessage, /更新 Reader/);
  assert.equal(context.operation.current, false);
}
// Mount effects run before the restored state triggers another render. An old
// all-league notification and a late poll may both arrive in that interval.
const restored = { runId: 'new-standalone-nba', supersedesBatchRunId: 'prior-global-batch',
  date: '2026-10-06', status: 'completed', startedAt: '2026-10-06T10:00:00Z' };
const setJobSource = source.slice(source.indexOf('  function setJob(next)'), source.indexOf('  const explicitDate'));
const effects = source.slice(source.indexOf('  useEffect(() => { try { const saved ='),
  source.indexOf('  // Keep the outer league summary'));
const guard = source.slice(source.indexOf('    const expected = job.runId'), source.indexOf('    async function poll()'));
const writes = [];
const resumed = vm.createContext({ validNbaJob, localStorage: { getItem: () => JSON.stringify(restored) },
  NBA_JOB_STORAGE: 'fixture', jobRef: { current: null }, dateRef: { current: restored.date }, explicitDate: { current: false },
  allRun: { runId: restored.supersedesBatchRunId, state: 'running', leagues: { NBA: { total: 2, boardDate: restored.date } } },
  notificationJob: { runId: restored.supersedesBatchRunId, date: restored.date, startedAt: '2026-10-06T11:00:00Z' },
  setJobState: value => writes.push(value.runId), useEffect: effect => effect(), setDate() {}, store() {},
  activePoll: true, job: { runId: restored.supersedesBatchRunId } });
vm.runInContext(setJobSource + effects + guard + '\nglobalThis.canApplyOldPoll=current;', resumed);
assert.deepEqual(writes, [restored.runId]);
assert.equal(resumed.canApplyOldPoll(), false);
assert.ok(source.includes("window.addEventListener('focus', resume)"));
assert.ok(source.includes("document.addEventListener('visibilitychange', resume)"));
const pollSource=source.slice(source.indexOf('    async function poll()'),source.indexOf('    void poll(); return'));
for(const kind of ['invalid-result','wrong-run','transport','completed']) {
  let job, message='', retries=0, error='', saved;
  const handle={runId:'fixture-nba-run',date:'2026-10-22',status:'running'};
  const game = { id:'nba:espn:game:401999001' };
  const batch={runId:kind==='wrong-run'?'another-run':handle.runId,results:[{task:{game}}]};
  let rechecks=0, rows;
  const context=vm.createContext({job:handle,openScopeRef:{current:null},dateRef:{current:handle.date},rowsRef:{current:[]},current:()=>true,
    api:async()=>{if(kind==='transport')throw Error('temporary transport');return{status:'completed',result:batch};},
    mergeNbaAnalysisResults:()=>{if(kind==='invalid-result')throw Error('NBA 跨季例行賽分析無效');return [{game,canAnalyze:true,quote:{fullRunline:{line:'1-25'}}}];},
    load:async(date,options)=>{assert.equal(date,handle.date);assert.equal(options.followLatest,false);rechecks++;
      assert.equal(rows[0].canAnalyze,false,'a completed job cannot expose the pre-job quote before Reader readback');},
    setRows(next){rows=next;},setProgress(){},onBatchProgress(){},nbaBatchFinished:()=>true,summarizeNbaBatchOutcome:()=>({status:'done'}),
    nbaCompletionSummary:()=>'completed',setError:value=>{error=value;},setMessage:value=>{message=value;},
    store:value=>{saved=value;},setJob:value=>{job=value;},setTimeout:()=>{retries++;},timer:null});
  vm.runInContext(pollSource+'\nthis.pollNba=poll;',context);await context.pollNba();
  assert.equal(rechecks,kind==='completed'?1:0);
  if(kind==='transport'){assert.equal(retries,1);assert.equal(job,undefined);}
  else {assert.equal(retries,0);assert.equal(job.status,kind==='completed'?'completed':'failed');assert.equal(saved,job);
    if(kind!=='completed'){assert.ok(error);assert.match(message,/可重新分析/);}}
}
console.log('NBA actual start: pending/rejected/throwing push setup cannot block submission; latest board date preserved; foreground reconnect PASS');
