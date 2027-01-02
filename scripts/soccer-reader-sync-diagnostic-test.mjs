import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { diagnosticSchema } from '../lib/reader-diagnostic-store.js';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';

register('./next-route-test-loader.mjs', import.meta.url);
const fixture = await soccerSqlFixture(), { db } = fixture;
const keys = ['DATABASE_V2_URL','DATABASE_URL','APP_PASSWORD','SESSION_SECRET'];
const savedEnv = Object.fromEntries(keys.map(key => [key, process.env[key]])), originalFetch = globalThis.fetch;
try {
  delete process.env.DATABASE_V2_URL;
  process.env.DATABASE_URL = 'postgres://fixture.invalid/soccer';
  process.env.APP_PASSWORD = 'fixture-password';
  process.env.SESSION_SECRET = 'fixture-session';
  const { parseSoccerCapture } = await import('../reader/soccer-parser.js');
  const { validateSoccerCapture } = await import('../lib/soccer/reader.js');
  const { saveSoccerReaderSnapshot } = await import('../lib/soccer/reader-store.js');
  const { createSessionToken } = await import('../lib/security.js');
  const { GET } = await import('../app/api/soccer/reader/route.js');
  const session = await createSessionToken(), device = 'test-paired-football-reader', clock = Date.now();
  const stamp = offset => new Date(clock + offset).toISOString();
  const date = stamp(32*3600000).slice(0,10), otherDate = stamp(56*3600000).slice(0,10);
  globalThis.fetch = async url => {
    assert.ok(String(url).includes('/eng.1/scoreboard'));
    return Response.json({ leagues: [{ id:'700', slug:'eng.1' }], events: [{ id:'123', date:date+'T14:00:00.000Z',
      status:{type:{state:'pre'}}, competitions:[{competitors:[
        {homeAway:'home',team:{id:'376',displayName:'Brighton & Hove Albion'}},
        {homeAway:'away',team:{id:'384',displayName:'Crystal Palace'}},
      ]}]}] });
  };
  const read = async (day = date) => {
    const response = await GET(new Request('https://fixture.invalid/api/soccer/reader?league=EPL&date='+day,
      { headers: { cookie:'mlb_session='+session } }));
    assert.equal(response.status,200);
    assert.equal(response.headers.get('cache-control'),'no-store');
    return response.json();
  };
  const save = async (period, deviceId, offset) => {
    const at = stamp(offset), label = '聯盟: 英格蘭超級聯賽(25)';
    const capture = { league:'EPL', pageLeagueLabel:label, sourceHost:'www.tai888.in', pageUrl:'https://www.tai888.in/newapp/',
      observedAt:at, tables:[{ headers:['時間','主客隊伍',period+'讓球',period+'大小','','單雙','備註'],
        sectionTitle:label, rows:[{cells:[{pair:[date.slice(5),'22:00']},{pair:['水晶宮','白禮頓[主]']},
          {pair:['1+50 0.91','0.97']},{pair:['大3+50 0.85','小 1.01']},{pair:['主勝 -','和 -','客勝 -']}]}] }] };
    const wire = {...parseSoccerCapture(capture,new Date(at)), readerVersion:'2.1.89', pageActivityAt:stamp(offset-1000),
      soccerSourceUpdateKind:'DOCUMENT_LOAD'};
    const checked = validateSoccerCapture(wire,{ now:clock+offset, requireSourceActivity:true, headerVersion:wire.readerVersion });
    assert.equal(checked.ok,true,JSON.stringify(checked.errors));
    await saveSoccerReaderSnapshot({...checked.payload,deviceId},{ receivedAt:stamp(offset+200) });
  };
  await save('全場',device,-700000);
  const initial = await read();
  assert.equal(initial.games[0].matchStatus,'MATCHED');
  assert.equal(initial.games[0].prestart,true);
  assert.equal(initial.games[0].fresh,false);
  assert.equal(initial.readerReport,null,'optional diagnostics table may not exist yet');
  await diagnosticSchema(async ([sql]) => (await db.query(sql)).rows);
  const stale = {state:'error',errorCode:'stale-soccer-source-update',sourceRecovery:'PROTECTED_EDITED',
    boards:[{parsedGameCount:7,issues:['stale-soccer-source-update']}]};
  const report = async (offset, {league='EPL', row=stale, source=device, received=offset+100, expired=false, ...extra}={}) => {
    const id = randomUUID();
    const payload = sanitizeDiagnosticReport({schema:DIAGNOSTIC_SCHEMA,reportId:id,createdAt:stamp(offset),readerVersion:'2.1.90',
      syncTrigger:'alarm',autoEnabled:true,leagues:{[league]:row},...extra});
    await db.query(`INSERT INTO sports_reader_diagnostics_v1(report_id,device_id,received_at,expires_at,checksum,payload)
      VALUES($1,$2,$3,$4,'fixture',$5)`,[id,source,stamp(received),stamp(expired?-1000:86400000),JSON.stringify(payload)]);
  };
  await report(-295000,{league:'UCL'});
  await report(-294000,{source:'different-reader'});
  await report(-293000,{expired:true});
  await report(-800000,{received:-292000});
  await report(120000,{received:-291000});
  assert.equal((await read()).readerReport,null,'unrelated, expired, delayed and future reports are ineligible');
  await report(-315000,{received:-290000});
  assert.equal((await read()).readerReport,null,'created more than five minutes ago');
  await report(-280000);
  await report(-287000,{received:-270000,row:{state:'missing'}});
  const before = await read();
  assert.deepEqual(before.readerReport,{readerVersion:'2.1.90',receivedAt:stamp(-279900),state:'error',
    errorCode:stale.errorCode,sourceRecovery:'PROTECTED_EDITED',autoEnabled:true,parsedGameCount:7});
  assert.deepEqual({...before, readerReport:null},initial,'a diagnosis cannot change freshness, revision or original clocks');
  assert.equal((await read(otherDate)).readerReport,null,'no stored uploader');
  await report(-260000,{row:{state:'synced'},autoEnabled:false});
  const successful = (await read()).readerReport;
  assert.equal(successful.state,'synced');
  assert.equal(successful.sourceRecovery,null);
  assert.equal(successful.parsedGameCount,null);
  assert.equal(successful.autoEnabled,false);
  await report(-250000,{exceptionCode:'TIMEOUT'});
  assert.equal((await read()).readerReport,null,'failed scan may carry previous league state');
  await report(-240000,{row:{...stale,authority:{version:'SOCCER-AUTHORITY-DIAGNOSTICS-v1',sources:[{index:1,dates:[otherDate]}]}}});
  assert.equal((await read()).readerReport,null,'explicitly different day must not resurface older diagnoses');
  await report(-230000,{row:{...stale,boards:[...stale.boards,...stale.boards]}});
  const ambiguous = (await read()).readerReport;
  assert.equal(ambiguous.parsedGameCount,null);
  assert.equal(ambiguous.sourceRecovery,null);
  const silent = {state:'disconnected',recoveryLeague:'EPL',sourceRecovery:'RETRY_REQUESTED',rawGameCount:0,marketCount:0};
  await report(-229000,{row:silent});
  const retry = await read();
  assert.deepEqual(retry.readerReport,{readerVersion:'2.1.90',receivedAt:stamp(-228900),state:'disconnected',
    errorCode:null,sourceRecovery:'RETRY_REQUESTED',recoveryLeague:'EPL',autoEnabled:true,parsedGameCount:null});
  assert.deepEqual({...retry,readerReport:null},initial,'recovery does not renew or authorize any quote');
  await report(-228000,{row:{...silent,recoveryLeague:'UCL'}});
  assert.equal((await read()).readerReport.sourceRecovery,null,'a different league cannot authorize a retry message');
  await report(-227000,{row:{...silent,state:'missing',sourceRecovery:'RETRY_EXHAUSTED'}});
  assert.equal((await read()).readerReport.sourceRecovery,'RETRY_EXHAUSTED');
  await report(-226000,{row:{state:'synced'}});
  assert.equal((await read()).readerReport.sourceRecovery,null,'a newer scan supersedes the failed retry');
  await save('上半','second-paired-device',-220000);
  await report(-200000);
  assert.equal((await read()).readerReport,null,'different uploaders across FT and HT');
  await save('上半',device,-190000);
  assert.equal((await read()).readerReport,null,'a newer saved head supersedes a prior diagnostic');
  await save('全場',device,-30000);
  await report(-20000);
  assert.equal((await read()).readerReport,null,'a current period must not be labelled stalled');
  console.log('Soccer Reader diagnostic GET PASS: scoped, time-ordered, private, stale-only and read-only');
} finally {
  globalThis.fetch = originalFetch;
  for (const key of keys) if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
  await fixture.close();
}
