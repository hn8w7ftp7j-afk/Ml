import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { GET as cron } from '../app/api/cron/analyst/route.js';
import { GET as dashboard } from '../app/api/analyst/route.js';
import { createSessionToken } from '../lib/security.js';
import { buildAnalystReport } from '../lib/analyst-report.js';
import { alertReader } from '../lib/analyst-reader-alert.js';
import { diagnosticSchema } from '../lib/reader-diagnostic-store.js';
import { readSignals, runMonitor, readMonitor, readerSignals, notify, reportPage } from '../lib/analyst-monitor.js';

process.env.APP_PASSWORD = 'local-analyst-fixture';
process.env.SESSION_SECRET = 'local-analyst-fixture-not-a-site-secret';
delete process.env.CRON_SECRET;
const req = (suffix='',headers={})=>new Request('https://fixture.test/api/analyst'+suffix,{headers});
assert.equal((await cron(req())).status,401);
process.env.CRON_SECRET='cron-fixture';
assert.equal((await cron(req('',{authorization:'Bearer wrong'}))).status,401);
assert.equal((await dashboard(req())).status,401);
const cookie = 'mlb_session=' + await createSessionToken();
assert.equal((await dashboard(req('?offset=100',{cookie}))).status,400);
assert.equal((await dashboard(req('?at=invalid',{cookie}))).status,400);

const now = Date.now(), created = new Date(now).toISOString();
const error = { NBA:{state:'error',errorCode:'stale-nba-source-update'} };
const reader = readerSignals([{created,leagues:error}],now);
assert.equal(reader.length,1);
assert.deepEqual(readerSignals([{created,leagues:{NBA:{state:'synced'}}},{created,leagues:error}],now),[]);
assert.deepEqual(readerSignals([{created,leagues:error}],now+900001),[]);
const reportAt = (seconds, state, league='EPL', device_id='isolated-source-1') => ({
  device_id, created:new Date(now - 1000 * seconds).toISOString(), enabled:true,
  leagues:{[league]:{state,rawGameCount:state === 'synced'?7:0,marketCount:state === 'synced'?91:0}},
});
for (const league of ['EPL','UCL']) {
  const row = (s, state='missing')=>reportAt(s,state,league);
  const gap = [row(2350,'synced'),row(220),row(150),row(40)];
  const alert = readerSignals(gap,now);
  assert.equal(alert[0].id,'READER:'+league+':MISSING_AFTER_SYNC');
  assert.equal(alert[0].severity,'P1');
  assert.ok(!JSON.stringify(alert).includes('isolated-source-1'));
  assert.deepEqual(readerSignals(gap.slice(1),now),[],'no baseline for league');
  assert.deepEqual(readerSignals([row(3601,'synced'),...gap.slice(1)],now),[],'expired baseline');
  assert.deepEqual(readerSignals([...gap.slice(0,3),row(41)],now),[],'short gap');
  assert.deepEqual(readerSignals([gap[0],gap[1],gap[1],gap[3]],now),[],'duplicate report');
  assert.deepEqual(readerSignals([{...gap[0],device_id:'other'},...gap.slice(1)],now),[]);
  assert.deepEqual(readerSignals([reportAt(2350,'synced',league==='EPL'?'UCL':'EPL'),...gap.slice(1)],now),[]);
  assert.deepEqual(readerSignals([...gap,{...row(9),enabled:false}],now),[]);
  assert.deepEqual(readerSignals([gap[2],gap[3],row(30,'synced'),gap[1],gap[0]],now),[],'one gap cleared, late delivery');
  const unstable = [row(460,'synced'),row(430,'error'),row(420),row(330,'synced'),row(120,'disconnected'),row(59,'synced')];
  const [signal] = readerSignals(unstable.reverse(),now);
  assert.equal(signal.id,'READER:'+league+':REPEATED_GAPS');
  assert.equal(signal.severity,'P2');
  assert.equal(signal.observedAt,row(120).created);
  assert.match(signal.detail,/2 次中斷/);
  assert.match(signal.title,/已再同步/);
  assert.deepEqual(readerSignals(unstable,now+901000),[],'no alert based on silence');
  assert.equal(readerSignals([...unstable,reportAt(15,'error',league,'other')],now)[0].severity,'P1');
  assert.equal(readerSignals([...gap,row(29,'error'),row(10,'error')],now).length,1);
}
assert.deepEqual(readerSignals([reportAt(450,'synced','NBA'),...[330,180,14].map(s=>reportAt(s,'missing','NBA'))],now),[]);
const devices = async()=>[{id:'device1'}];
const delivered = new Set();
const send = async(id,message,key)=>{
  assert.equal(id,'device1');
  assert.ok(['/reader-diagnostics','/analyst'].includes(message.url));
  if (delivered.has(key)) return {status:'already-claimed'};
  delivered.add(key);
  return {status:'sent'};
};
await alertReader({createdAt:created,leagues:error},now,devices,send);
await notify({},reader,devices,send);
assert.equal(delivered.size,1,'same event does not re-push during polling');
assert.equal((await notify({i:created},[],devices,async()=>{throw Error('timeout');})).failed,1);
const games = Array.from({length:101},(_,i)=>({gameId:String(i)}));
assert.equal(reportPage({games},0,created,now).nextOffset,100);
assert.equal(reportPage({games},100,created,now).nextOffset,null);

// Run the actual monitor SQL with PostgreSQL-compatible transactions.
const pg = new PGlite();
function sql(parts,...params) {
  const query = parts.reduce((q,s,i)=>q + (i?'$'+i:'') + s,'');
  const run = async client => (await client.query(query,params)).rows;
  return {run,then:(success,error)=>run(pg).then(success,error)};
}
sql.transaction = queries => pg.transaction(async tx=>{
  const out=[];
  for (const q of queries) out.push(await q.run(tx));
  return out;
});
try {
  await diagnosticSchema(async (...args)=>sql(...args));
  for (const [n, kind] of [[360,'synced'],[245,'missing'],[100,'missing'],[5,'missing']]) {
    const row = reportAt(n,kind);
    const payload = {createdAt:row.created, autoEnabled:true, leagues:{...row.leagues,UCL:{state:'missing'}}};
    await sql`INSERT INTO sports_reader_diagnostics_v1 (report_id, device_id, checksum, payload)
      VALUES (gen_random_uuid(),${row.device_id}, 'test', ${JSON.stringify(payload)}::jsonb)`;
  }
  const signals = await readSignals(sql,now);
  assert.deepEqual(signals.map(s=>s.id),['READER:EPL:MISSING_AFTER_SYNC']);
  assert.equal((await notify({},signals,devices,send)).failed,0);
  assert.equal((await notify({},signals,devices,send)).sent,0,'dedup repeated scan');
  const start = Date.parse(new Date().toISOString().slice(0,10)+'T02:00:00Z');
  const tick = (n,issues=['fixture'])=>runMonitor({sql,now:start+n*300000,
    compute:async(_,time)=>buildAnalystReport({rows:[],issues},{now:time}),
    deliver:(incidents,alerts)=>notify(incidents,alerts,devices,send)});
  const first = await tick(0);
  assert.equal(first.newAlerts,1);
  assert.equal(first.push.sent,1);
  assert.equal((await tick(0)).skipped,true);
  assert.equal((await tick(1)).push.sent,0);
  assert.equal((await readMonitor({sql,at:first.at})).report.generatedAt,first.at);
  assert.deepEqual((await tick(2,[])).counts,{});
  assert.equal(await readMonitor({sql,at:first.at}),null);
  assert.equal((await tick(3)).push.sent,1,'a resolved and recurring alert is a new incident');
  assert.equal((await pg.query('SELECT * FROM analyst_daily_v1')).rows.length,1);
  assert.equal((await pg.query('SELECT * FROM analyst_reports_v1')).rows.length,2);
  assert.equal((await readMonitor({sql})).report.alerts.length,1);
} finally { await pg.close(); }
console.log('PASS analyst monitor: access, PGlite transaction, pagination, notification retry keys, recovery, retention');
