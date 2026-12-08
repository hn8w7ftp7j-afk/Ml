import assert from 'node:assert/strict';
import fs from 'node:fs';
import { register } from 'node:module';
import { normalizeSoccerSchedule } from '../lib/soccer/data.js';
import { normalizeSoccerPrematch } from '../lib/soccer/prematch.js';
import { buildSoccerAnalysis, soccerAnalysisHash } from '../lib/soccer/analysis.js';
import { soccerForwardAnalysisRevision } from '../lib/soccer/forward-validation.js';
const fixture=name=>JSON.parse(fs.readFileSync(`scripts/fixtures/soccer/${name}.json`));
const at='2026-10-18T13:35:00.000Z',now=Date.parse(at),source={provider:'ESPN',url:'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=401878769',fetchedAt:at,contentHash:'bounded-real-provider-extraction'};
function gameFrom(p,league='epl'){const c=p.header.competitions[0];return normalizeSoccerSchedule({leagues:[p.header.league],events:[{...p.header,date:c.date,status:c.status}]},league,source).games[0];}
for(const [name,league]of [['epl-summary','epl'],['ucl-summary','ucl'],['historic-summary','epl']]){
 const p=fixture(name),game=gameFrom(p,league),e=normalizeSoccerPrematch(p,game,source,now);assert.equal(e.ok,true);
 const a=buildSoccerAnalysis({evidence:e,now});assert.equal(a.directions.length,8);assert.equal(a.executable,false);assert.ok(a.directions.every(d=>d.W===null&&d.R===null&&d.score===null&&d.eligible===false));
 if(name==='historic-summary'){assert.equal(e.phase,'POSTSTART_AUDIT');assert.equal(a.prediction,null);assert.equal(e.teams.home.lineup.starters.length,11);assert.equal(e.teams.home.lineup.status,'POSTSTART_XI');assert.ok(e.teams.home.lineup.starters.every(p=>p.expectedMinutes===null));}
 else{assert.equal(a.prediction.status,'RESEARCH_ONLY');assert.equal(e.teams.home.injuries.status,'UNKNOWN');assert.equal(e.teams.home.lineup.status,'NOT_PUBLISHED');assert.equal(e.teams.home.lineup.sourcePublishedAt,null);}
 const swap=structuredClone(game);[swap.home,swap.away]=[swap.away,swap.home];assert.equal(normalizeSoccerPrematch(p,swap,source,now).ok,false);
 assert.equal(normalizeSoccerPrematch(p,{...game,sourceId:'999999'},source,now).ok,false);
 const foreign=structuredClone(p);foreign.header.league.slug=league==='epl'?'uefa.champions':'eng.1';assert.equal(normalizeSoccerPrematch(foreign,game,source,now).ok,false);
}
const p=fixture('epl-summary'),game=gameFrom(p),evidence=normalizeSoccerPrematch(p,game,source,now),analysis=buildSoccerAnalysis({evidence,now});
assert.equal(analysis.personnelPrediction,null);
assert.equal(analysis.personnelResearch.status,'NOT_AVAILABLE_AT_CUTOFF');
assert.equal(analysis.personnelResearch.reason,'PERSONNEL_ARTIFACT_NOT_AVAILABLE_AT_CUTOFF');
for(const key of ['artifactHash','protocolHash','trainingHash','baselineHash'])assert.equal(analysis.personnelResearch[key],null,'future personnel artifacts must not enter old cutoff snapshots');
assert.equal(analysis.personnelResearch.validation,undefined);
assert.equal(analysis.inputVersions.personnelArtifactHash,null);
const {soccerPersonnelArtifacts}=await import('../lib/soccer/personnel-frozen.js');
const personnelCreated=Date.parse(soccerPersonnelArtifacts().createdAt),currentEvidence=structuredClone(evidence);
currentEvidence.source.fetchedAt=new Date(personnelCreated).toISOString();currentEvidence.game.startTime=new Date(personnelCreated+86400000).toISOString();
const currentPersonnel=buildSoccerAnalysis({evidence:currentEvidence,now:personnelCreated});
assert.equal(currentPersonnel.personnelResearch.status,'PERSONNEL_INPUTS_INSUFFICIENT');
assert.match(currentPersonnel.personnelResearch.artifactHash,/^[a-f0-9]{64}$/);
assert.equal(currentPersonnel.personnelPrediction,null,'unpublished XI cannot be filled from historical rosters');
for(const side of ['主隊','客隊'])for(const label of ['傷停與復出','停賽與出賽資格','預計分鐘與替補'])assert.ok(analysis.missing.some(value=>value.label===side+label),'each side retains its own missing personnel evidence');
const oneSided=structuredClone(evidence);oneSided.teams.home.injuries={status:'PROVIDER_REPORTED',value:[]};
const asymmetric=buildSoccerAnalysis({evidence:oneSided,now});assert.ok(asymmetric.missing.some(value=>value.label==='客隊傷停與復出'));assert.ok(!asymmetric.missing.some(value=>value.label==='主隊傷停與復出'));
const withWorkload=structuredClone(evidence);withWorkload.workload={sources:[{url:'https://fixture.invalid/summary',fetchedAt:at,contentHash:'a'.repeat(64)}]};
assert.deepEqual(buildSoccerAnalysis({evidence:withWorkload,now}).inputVersions.workloadSourceVersions,withWorkload.workload.sources);
const rawReader={league:'EPL',boardDate:game.date,observedAt:at,revision:'synthetic-goal-quote',games:[{league:'EPL',boardDate:game.date,boardTime:'23:30',homeKey:globalThis.Tai888SoccerTeams.key(game.home.name),awayKey:globalThis.Tai888SoccerTeams.key(game.away.name),markets:[{unit:'GOALS',kind:'TOTAL',line:'3+50',overWater:.64,underWater:1.28,rawRows:['大3+50 0.64','小 1.28']}]}]};
const schedule={ok:true,league:{id:game.league},date:game.date,until:game.date,games:[game],coverage:{complete:true,identityComplete:true}};
const reviewed=buildSoccerAnalysis({evidence,reader:rawReader,schedule,now});assert.equal(reviewed.settlementReviews.length,0,'an unverified schedule cannot produce identity-bound settlement reviews');assert.equal(reviewed.readerIdentityEvidence,null);assert.ok(reviewed.directions.every(d=>d.W===null&&d.R===null&&d.score===null&&d.executable===false));
const foreignReader={...rawReader,league:'UCL'};assert.equal(buildSoccerAnalysis({evidence,reader:foreignReader,now}).settlementReviews.length,0);
assert.throws(()=>buildSoccerAnalysis({evidence,now:now+180001}),/EVIDENCE_INVALID/);
assert.throws(()=>buildSoccerAnalysis({evidence:{...evidence,source:{...evidence.source,fetchedAt:new Date(now+1).toISOString()}},now}),/EVIDENCE_INVALID/);
assert.throws(()=>buildSoccerAnalysis({evidence,reader:{...rawReader,receivedAt:new Date(now+1).toISOString()},now}),/READER_AFTER_CUTOFF/);
const bad=fixture('historic-summary');bad.rosters[0].roster[1].athlete.id=bad.rosters[0].roster[0].athlete.id;assert.equal(normalizeSoccerPrematch(bad,gameFrom(bad),source,now).code,'SOCCER_ROSTER_PLAYER_CONFLICT');
console.log('PASS real provider extraction: EPL/UCL summaries, separate pre/post phases, complete XI audit, unknown minutes/injury/referee, side/league/player identity, stale snapshots and eight blocked directions');

// Execute the real API, SQL and constraints in an isolated PostgreSQL engine.
register('./next-route-test-loader.mjs',import.meta.url);
const {soccerSqlFixture}=await import('./helpers/soccer-sql-fixture.mjs');
const fixtureDb=await soccerSqlFixture(),{db}=fixtureDb;
const originalFetch=globalThis.fetch,originalNow=Date.now,keys=['APP_PASSWORD','SESSION_SECRET','DATABASE_URL','DATABASE_V2_URL'],env=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
const count=async()=>(await db.query('SELECT count(*)::int AS n FROM sports_soccer_analysis_v1')).rows[0].n;
try{
 Date.now=()=>now;delete process.env.DATABASE_V2_URL;process.env.DATABASE_URL='postgres://fixture.invalid/analysis';process.env.APP_PASSWORD='fixture-soccer';process.env.SESSION_SECRET='fixture-soccer-session';
 let calls=0;globalThis.fetch=async url=>{calls++;assert.match(String(url),/^https:\/\/site.api.espn.com\/apis\/site\/v2\/sports\/soccer\/eng.1\/(?:summary\?event=401878769|scoreboard\?dates=202610(?:17|18|19))$/);if(String(url).includes('summary'))return Response.json(p);return Response.json({leagues:[p.header.league],events:[{...p.header,date:p.header.competitions[0].date,status:p.header.competitions[0].status}]});};
 const {POST,GET}=await import('../app/api/soccer/analysis/route.js'),{createSessionToken}=await import('../lib/security.js'),{listSoccerAnalysis,listSoccerAnalysisHistorySummaries,listSoccerHistoryIndex,readSoccerHistoryVersion,saveSoccerAnalysis,readVerifiedSoccerSave}=await import('../lib/soccer/analysis-store.js');
 const token=await createSessionToken(),body={league:'epl',date:game.date,eventId:game.sourceId};
 const request=(b=body,headers={})=>new Request('https://fixture.invalid/api/soccer/analysis',{method:'POST',headers:{cookie:`mlb_session=${token}`,'Content-Type':'application/json',Origin:'https://fixture.invalid',...headers},body:JSON.stringify(b)});
 assert.equal((await POST(request(body,{cookie:''}))).status,401);assert.equal((await POST(request(body,{Origin:'https://evil.invalid'}))).status,403);assert.equal(calls,0);
 assert.equal((await POST(request({...body,eventId:'x/../'}))).status,400);assert.equal(calls,0);
 const absent=await POST(request({...body,date:'2026-10-19'}));assert.equal(absent.status,404);assert.equal((await absent.json()).analysisStatus,'INSUFFICIENT_DATA');
 const result=await POST(request());assert.equal(result.status,200,JSON.stringify(await result.clone().json()));const resultBody=await result.json();assert.equal(resultBody.persisted,true);assert.equal(resultBody.journalPersisted,true);assert.equal(resultBody.analysisStatus,'COMPLETED');assert.equal(resultBody.selectionResult,'RESEARCH_SHADOW');assert.equal(resultBody.gameId,game.id);assert.equal(resultBody.prediction.status,'RESEARCH_ONLY');assert.equal(await count(),1);assert.equal(resultBody.requirements.layers.length,6);
 await saveSoccerAnalysis(analysis);const previous=await count();await saveSoccerAnalysis(analysis);assert.equal(await count(),previous,'identical immutable revisions deduplicate');
 const later=buildSoccerAnalysis({evidence,now:now+1000});await saveSoccerAnalysis(later);assert.equal(await count(),previous+1);
 await assert.rejects(()=>db.query('UPDATE sports_soccer_analysis_v1 SET payload=payload'),/SOCCER_IMMUTABLE_HISTORY/);
 const historyRequest=(query='league=epl&date=2026-10-18&eventId=401878769',auth=true)=>new Request('https://fixture.invalid/api/soccer/analysis?'+query,{headers:auth?{cookie:`mlb_session=${token}`}:{}});
 assert.equal((await GET(historyRequest(undefined,false))).status,401);assert.equal((await GET(historyRequest('league=NHL&date=2026-10-18&eventId=1'))).status,400);
 const saved=await (await GET(historyRequest())).json();assert.equal(saved.versions.length,await count());assert.ok(saved.versions.every(v=>v.persisted));assert.equal(saved.runs[0].analysisStatus,'COMPLETED');assert.equal((await (await GET(historyRequest('league=ucl&date=2026-10-18&eventId=401878769'))).json()).versions.length,0);
 const historyQuery=new URL(historyRequest().url).searchParams;
 historyQuery.set('view','history-summary');
 assert.equal((await GET(historyRequest(historyQuery.toString(),false))).status,401);
 const summaryResponse=await GET(historyRequest(historyQuery.toString())),summary=await summaryResponse.json();
 assert.equal(summaryResponse.status,200,JSON.stringify(summary));assert.equal(summaryResponse.headers.get('cache-control'),'no-store');
 assert.deepEqual(Object.keys(summary).sort(),['ok','view','league','date','gameId','versions','runs'].sort());
 assert.equal(summary.view,'history-summary');assert.deepEqual(summary.runs,saved.runs);
 assert.deepEqual(summary.versions.map(v=>v.revision),saved.versions.map(v=>v.revision));
 for(const [i,v] of summary.versions.entries()){
   const original=saved.versions[i];assert.equal(v.gameId,original.gameId);assert.equal(v.league,original.league);
   assert.equal(v.date,original.date);assert.equal(v.observedAt,original.observedAt);assert.equal(v.executable,false);
   assert.equal(v.prediction?.outcomes?.home,original.prediction?.outcomes?.home);
   assert.equal(v.readerEvidence?.observedAt??null,original.readerEvidence?.observedAt??null);
   for(const key of ['evidence','directions','currentResearch','publishedCurrent','historicalPrediction'])assert.ok(!Object.hasOwn(v,key));
 }
 const bytes=value=>Buffer.byteLength(JSON.stringify(value));
 assert.ok(bytes(summary)<bytes(saved)/5,'the drawer sends only its displayed history');
 console.log(`Scoped history API fixture: ${saved.versions.length} versions, ${bytes(saved)} full bytes, ${bytes(summary)} summary bytes`);
 const indexQuery=new URLSearchParams(historyQuery);indexQuery.set('view','history-index');
 const readQuery=params=>GET(historyRequest(params.toString()));
 assert.equal((await GET(historyRequest(indexQuery.toString(),false))).status,401);
 const indexResponse=await readQuery(indexQuery),index=await indexResponse.json();
 assert.equal(indexResponse.status,200,JSON.stringify(index));assert.equal(indexResponse.headers.get('cache-control'),'no-store');
 assert.deepEqual(Object.keys(index).sort(),['ok','view','league','date','gameId','entries','runs'].sort());
 assert.deepEqual(index.runs,summary.runs);
 assert.deepEqual(index.entries.map(entry=>entry.revision),summary.versions.map(version=>version.revision));
 for(const [position,entry] of index.entries.entries()){
   assert.deepEqual(Object.keys(entry).sort(),['revision','version']);
   if(entry.version)assert.deepEqual(entry.version,summary.versions[position]);
   const one=new URLSearchParams(indexQuery);one.set('view','history-version');one.set('revision',entry.revision);
   const response=await readQuery(one),pinned=await response.json();
   assert.equal(response.status,200,JSON.stringify(pinned));assert.equal(response.headers.get('cache-control'),'no-store');
   assert.deepEqual(Object.keys(pinned).sort(),['ok','view','league','date','gameId','version'].sort());
   assert.equal(pinned.gameId,game.id);assert.deepEqual(pinned.version,summary.versions[position]);
 }
 const pinnedQuery=new URLSearchParams(indexQuery);pinnedQuery.set('view','history-version');
 assert.equal((await readQuery(pinnedQuery)).status,400,'a pinned read requires exactly one canonical revision');
 pinnedQuery.set('revision','not-a-hash');assert.equal((await readQuery(pinnedQuery)).status,400);
 pinnedQuery.set('revision',index.entries[0].revision);
 assert.equal((await GET(historyRequest(pinnedQuery.toString(),false))).status,401);
 for(const [key,value] of [['league','ucl'],['date','2026-10-19'],['eventId','123456']]){
   const foreign=new URLSearchParams(pinnedQuery);foreign.set(key,value);assert.equal((await readQuery(foreign)).status,404);
 }
 pinnedQuery.append('revision',index.entries[0].revision);assert.equal((await readQuery(pinnedQuery)).status,400);
 indexQuery.set('revision',index.entries[0].revision);assert.equal((await readQuery(indexQuery)).status,400);
 for(const key of ['revision='+ 'b'.repeat(64),'view=head','unexpected=1'])
   assert.equal((await GET(historyRequest(historyQuery+'&'+key))).status,400);
 historyQuery.set('league','ucl');
 assert.deepEqual((await(await GET(historyRequest(historyQuery.toString()))).json()).versions,[]);
 historyQuery.set('league','epl');historyQuery.set('date','2026-10-19');
 assert.deepEqual((await(await GET(historyRequest(historyQuery.toString()))).json()).versions,[]);
 const failedRuns=(await db.query("SELECT analysis_status,selection_result FROM sports_soccer_analysis_events_v2 WHERE analysis_status='INSUFFICIENT_DATA'")).rows;assert.equal(failedRuns.length,1);assert.equal(failedRuns[0].selection_result,null);
 assert.ok((await db.query('SELECT * FROM sports_soccer_cohort_v2')).rows.length>0,'entire observed schedule is retained, including unselected games');
 // Verify post-commit readback against the submitted input on fresh writes and
 // conflicts, including old JSONB number spellings and deliberately corrupt rows.
 const originalAnalysis={...analysis};delete originalAnalysis.analysisHash;
 const snapshot=probe=>{const payload={...originalAnalysis,readbackProbe:probe};return {...payload,analysisHash:soccerAnalysisHash(payload)};};
 const fresh=snapshot(1),revision=soccerForwardAnalysisRevision(fresh);
 const before=await count(),transport=globalThis.__SOCCER_TEST_SQL,readbacks=[];
 let originalTransfers=0;
 globalThis.__SOCCER_TEST_SQL=async(queries,transaction)=>{
   const result=await transport(queries,transaction);
   for(const rows of result) for(const row of rows){
     if(Object.hasOwn(row,'differing_payload'))readbacks.push(row);
     if(row.payload?.analysisHash===fresh.analysisHash)originalTransfers++;
   }
   return result;
 };
 try{
   const saved=await Promise.all([saveSoccerAnalysis(fresh),saveSoccerAnalysis(fresh)]);
   assert.deepEqual(saved,[{persisted:true,revision},{persisted:true,revision}]);
   const receipt=saved[0],read=()=>readVerifiedSoccerSave(receipt,fresh,revision);
   assert.deepEqual(read(),(await db.query('SELECT payload FROM sports_soccer_analysis_v1 WHERE analysis_hash=$1',[revision])).rows[0].payload);
   read().evidence.game.home.sourceId='mutated-copy';
   assert.equal(read().evidence.game.home.sourceId,fresh.evidence.game.home.sourceId);
   assert.equal(readVerifiedSoccerSave({...receipt},fresh,revision),null);
   for(const other of [{...fresh,league:'ucl'},{...fresh,gameId:fresh.gameId+'1'},{...fresh,date:'2031-01-02'}])
     assert.equal(readVerifiedSoccerSave(receipt,other,revision),null);
   assert.equal(readVerifiedSoccerSave(receipt,fresh,'0'.repeat(64)),null);
   const certified=(await db.query(`SELECT p.payload_digest=encode(sha256(convert_to(a.payload::text,'UTF8')),'hex') AS matches
     FROM sports_soccer_history_proofs_v1 p JOIN sports_soccer_analysis_v1 a USING(league,game_id,analysis_hash)
     WHERE p.analysis_hash=$1`,[revision])).rows;
   assert.deepEqual(certified,[{matches:true}],'successful post-commit write verification also anchors the database-native digest');
   assert.equal(await count(),before+1);
   assert.deepEqual(readbacks,[{differing_payload:null},{differing_payload:null}]);
   const {captureSoccerCalibrationShadow}=await import('../lib/soccer/calibration-shadow-store.js');
   const {captureSoccerMinutesForward}=await import('../lib/soccer/minutes-forward-validation.js');
   const {captureSoccerForwardSnapshot}=await import('../lib/soccer/forward-validation-service.js');
   const captures=saveReceipt=>Promise.all([captureSoccerCalibrationShadow,captureSoccerMinutesForward,captureSoccerForwardSnapshot]
     .map(capture=>capture(fresh,revision,{saveReceipt})));
   const fromDatabase=await captures({...receipt});
   const fallbackTransfers=originalTransfers;
   assert.ok(fallbackTransfers>=2,JSON.stringify(fromDatabase));
   assert.deepEqual(await captures(receipt),fromDatabase);
   assert.equal(originalTransfers,fallbackTransfers,'the verified save adds zero whole-analysis transfers');
   const changing=snapshot(7),submittedRevision=soccerForwardAnalysisRevision(changing);
   const pending=saveSoccerAnalysis(changing);changing.readbackProbe=8;
   const submitted=await pending;
   assert.deepEqual(submitted,{persisted:true,revision:submittedRevision});
   assert.equal(readVerifiedSoccerSave(submitted,changing,submittedRevision).readbackProbe,7);
   const frozen=await db.query("SELECT payload->>'readbackProbe' AS probe FROM sports_soccer_analysis_v1 WHERE analysis_hash=$1",[submittedRevision]);
   assert.equal(frozen.rows[0].probe,'7');
   for(const [value,storedValue,valid] of [[2,'2.000',true],[3,'4',false]]){
     const submission=snapshot(value),key=soccerForwardAnalysisRevision(submission);
     await db.query(`INSERT INTO sports_soccer_analysis_v1(league,game_id,analysis_hash,observed_at,payload)
       VALUES($1,$2,$3,$4,jsonb_set($5::jsonb,'{readbackProbe}',$6::jsonb))`,
       [submission.league,submission.gameId,key,submission.observedAt,JSON.stringify(submission),storedValue]);
     if(valid)assert.deepEqual(await saveSoccerAnalysis(submission),{persisted:true,revision:key});
     else await assert.rejects(()=>saveSoccerAnalysis(submission),/SOCCER_ANALYSIS_READBACK_FAILED/);
     assert.equal(readbacks.at(-1).differing_payload.readbackProbe,Number(storedValue));
   }
   await db.exec(`CREATE FUNCTION fixture_change_analysis_input() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN NEW.payload=jsonb_set(NEW.payload,'{readbackProbe}','6'::jsonb);RETURN NEW;END;$$;
     CREATE TRIGGER fixture_change_analysis_before_insert BEFORE INSERT ON sports_soccer_analysis_v1
     FOR EACH ROW WHEN (NEW.payload->>'readbackProbe'='5') EXECUTE FUNCTION fixture_change_analysis_input();`);
   await assert.rejects(()=>saveSoccerAnalysis(snapshot(5)),/SOCCER_ANALYSIS_READBACK_FAILED/);
   assert.equal(readbacks.at(-1).differing_payload.readbackProbe,6,'a new insert must verify the actual stored value too');
 }finally{globalThis.__SOCCER_TEST_SQL=transport;}
 // Compare both history paths to the original exact-date selection on one
 // changing game identity, including same-time revisions and sparse dates.
 const rescheduled='soccer:epl:771221',dayA='2026-10-18',dayB='2026-10-19';
 for(const [i,date] of [dayA,dayA,dayB,dayA,dayB,dayB].entries()){
   const observedAt=new Date(now+Math.floor(i/2)*1000).toISOString();
   const payload={league:'epl',gameId:rescheduled,date,observedAt,sequence:i};
   await db.query(`INSERT INTO sports_soccer_analysis_v1(league,game_id,analysis_hash,observed_at,payload)
     VALUES($1,$2,$3,$4,$5)`,['epl',rescheduled,soccerForwardAnalysisRevision(payload),observedAt,JSON.stringify(payload)]);
 }
 for(const day of [dayA,dayB,'2026-10-20'])for(const limit of [1,2,3,5]){
   const old=await db.query(`SELECT analysis_hash,payload FROM sports_soccer_analysis_v1
     WHERE league=$1 AND game_id=$2 AND payload->>'date'=$3 ORDER BY observed_at DESC,analysis_hash DESC LIMIT $4`,
     ['epl',rescheduled,day,limit]);
   assert.deepEqual(await listSoccerAnalysis('epl',rescheduled,day,{limit}),
     old.rows.map(row=>({...row.payload,persisted:true,revision:row.analysis_hash})));
 }
 // The drawer must verify the same originals as full history even when one
 // revision alone is too large for a single HTTP body. Split UTF-8 safely.
 const summaryGame='soccer:epl:881233',originals=[];
 const addHistory=async(payload,revision=soccerForwardAnalysisRevision(payload))=>{
   await db.query('INSERT INTO sports_soccer_analysis_v1(league,game_id,analysis_hash,observed_at,payload) VALUES($1,$2,$3,$4,$5::jsonb)',
     [payload.league,payload.gameId,revision,payload.observedAt,JSON.stringify(payload)]);
 };
 for(let i=0;i<6;i++){
   const payload={league:'epl',gameId:summaryGame,date:i===3?dayB:dayA,executable:false,
     observedAt:new Date(now+Math.floor(i/2)*1000).toISOString(),status:i===0?'POSTSTART_AUDIT':'RESEARCH_ONLY',
     analysisStatus:'COMPLETED',readerEvidence:{observedAt:i%2?null:at},prediction:i%2?null:{outcomes:{home:.4,draw:.35,away:.25}},
     unrendered:i===5?'賽😀'.repeat(670000):'input-'+i};
   await addHistory(payload);originals.push(payload);
 }
 const pendingIndex=await listSoccerHistoryIndex('epl',summaryGame,dayA);
 assert.ok(pendingIndex.length===5&&pendingIndex.every(row=>row.version===null),'uncertified originals stay pending on the lightweight index');
 const rawHistoryTransport=globalThis.__SOCCER_TEST_SQL,chunkSizes=[];
 globalThis.__SOCCER_TEST_SQL=async(...args)=>{
   const result=await rawHistoryTransport(...args);
   for(const rows of result)for(const row of rows){
     assert.ok(row.payload==null,'drawer key lookup or chunk must never return the whole payload');
     if(row.part!==undefined)chunkSizes.push(Buffer.from(row.part,'base64').length);
   }
   return result;
 };
 let summaries;try{summaries=await listSoccerAnalysisHistorySummaries('epl',summaryGame,dayA);}
 finally{globalThis.__SOCCER_TEST_SQL=rawHistoryTransport;}
 const expected=originals.filter(p=>p.date===dayA).map(payload=>({...payload,revision:soccerForwardAnalysisRevision(payload)}))
   .sort((a,b)=>b.observedAt.localeCompare(a.observedAt)||b.revision.localeCompare(a.revision));
 assert.deepEqual(summaries,expected.map(({league,gameId,date,revision,status,executable,analysisStatus,observedAt,readerEvidence,prediction})=>
   ({league,gameId,date,revision,persisted:true,executable,status,analysisStatus,observedAt,readerEvidence,prediction})));
 assert.ok(chunkSizes.length>summaries.length&&Math.max(...chunkSizes)<=2*1024*1024);
 assert.ok(Buffer.byteLength(JSON.stringify(summaries))<4096);
 globalThis.__SOCCER_TEST_SQL=async(queries,transaction)=>{
   assert.ok(queries.every(item=>!item.query.includes('encode(substring(bytes')),'certified revisions never download original chunks');
   return rawHistoryTransport(queries,transaction);
 };
 try{
   assert.deepEqual(await listSoccerHistoryIndex('epl',summaryGame,dayA),summaries.map(version=>({revision:version.revision,version})));
   assert.deepEqual(await listSoccerAnalysisHistorySummaries('epl',summaryGame,dayA),summaries);
   assert.deepEqual(await readSoccerHistoryVersion('epl',summaryGame,dayA,summaries[0].revision),summaries[0]);
 }finally{globalThis.__SOCCER_TEST_SQL=rawHistoryTransport;}
 const signingSecret=process.env.SESSION_SECRET;
 try{
   process.env.SESSION_SECRET='rotated-fixture-only';
   assert.ok((await listSoccerHistoryIndex('epl',summaryGame,dayA)).every(row=>row.version===null));
   assert.deepEqual(await readSoccerHistoryVersion('epl',summaryGame,dayA,summaries[0].revision),summaries[0]);
   assert.deepEqual((await listSoccerHistoryIndex('epl',summaryGame,dayA))[0].version,summaries[0]);
   delete process.env.SESSION_SECRET;
   assert.deepEqual(await readSoccerHistoryVersion('epl',summaryGame,dayA,summaries[0].revision),summaries[0]);
 }finally{process.env.SESSION_SECRET=signingSecret;}
 assert.equal(await readSoccerHistoryVersion('epl',summaryGame,dayB,summaries[0].revision),null,'a pinned revision cannot cross the board date');
 assert.equal(await readSoccerHistoryVersion('epl',summaryGame,dayA,'0'.repeat(64)),null);
 assert.deepEqual(await listSoccerAnalysisHistorySummaries('epl',summaryGame,'2030-01-01'),[]);
 await assert.rejects(()=>listSoccerAnalysisHistorySummaries('ucl',summaryGame,dayA),/SCOPE_INVALID/);
 const legacy={...originals[0],date:dayB,observedAt:new Date(now+3900).toISOString(),prediction:{outcomes:{home:0,draw:null}}};
 await addHistory(legacy);
 assert.deepEqual((await listSoccerAnalysisHistorySummaries('epl',summaryGame,dayB,{limit:1}))[0].prediction,
   {outcomes:{home:0,draw:null,away:null}});
 const outOfRange={...legacy,observedAt:new Date(now+3950).toISOString(),prediction:{outcomes:{home:1.3}}};
 await addHistory(outOfRange);
 await assert.rejects(()=>listSoccerAnalysisHistorySummaries('epl',summaryGame,dayB,{limit:1}),/HISTORY_CORRUPTED/);
 const unsafe={...originals[0],date:dayB,observedAt:new Date(now+4000).toISOString(),executable:true};
 await addHistory(unsafe);await assert.rejects(()=>listSoccerAnalysisHistorySummaries('epl',summaryGame,dayB,{limit:1}),/HISTORY_CORRUPTED/);
 const original={...originals[5],observedAt:new Date(now+5000).toISOString()};
 await addHistory({...original,unrendered:original.unrendered+'X'},soccerForwardAnalysisRevision(original));
 await assert.rejects(()=>listSoccerAnalysisHistorySummaries('epl',summaryGame,dayA,{limit:1}),/HISTORY_CORRUPTED/);
 // Simulate damaged historical storage in the isolated DB. A new self-asserted
 // native digest must not authorize the surviving visible fields.
 const anchored=summaries[1].revision;
 await db.exec('ALTER TABLE sports_soccer_analysis_v1 DISABLE TRIGGER sports_soccer_immutable_v2');
 try{
   await db.query(`UPDATE sports_soccer_analysis_v1 SET payload=jsonb_set(payload,'{unrendered}','"damaged"'::jsonb) WHERE analysis_hash=$1`,[anchored]);
 }finally{await db.exec('ALTER TABLE sports_soccer_analysis_v1 ENABLE TRIGGER sports_soccer_immutable_v2');}
 await db.query(`INSERT INTO sports_soccer_history_proofs_v1(proof_id,league,game_id,analysis_hash,payload_digest)
   SELECT repeat('0',64),league,game_id,analysis_hash,encode(sha256(convert_to(payload::text,'UTF8')),'hex')
     FROM sports_soccer_analysis_v1 WHERE analysis_hash=$1`,[anchored]);
 assert.equal((await listSoccerHistoryIndex('epl',summaryGame,dayA)).find(r=>r.revision===anchored).version,null);
 await assert.rejects(()=>readSoccerHistoryVersion('epl',summaryGame,dayA,anchored),/HISTORY_CORRUPTED/);
 await assert.rejects(()=>db.query('UPDATE sports_soccer_history_proofs_v1 SET payload_digest=payload_digest WHERE analysis_hash=$1',[anchored]),/SOCCER_IMMUTABLE_HISTORY/);
 const corrupt={league:'epl',gameId:rescheduled,date:dayA,observedAt:new Date(now+5000).toISOString()};
 await db.query(`INSERT INTO sports_soccer_analysis_v1(league,game_id,analysis_hash,observed_at,payload)
   VALUES('epl',$1,$2,$3,$4)`,[rescheduled,'f'.repeat(64),corrupt.observedAt,JSON.stringify(corrupt)]);
 await assert.rejects(()=>listSoccerAnalysis('epl',rescheduled,dayA,{limit:1}),/SOCCER_ANALYSIS_HISTORY_CORRUPTED/);
 const alternate=await listSoccerAnalysis('epl',rescheduled,dayB,{limit:5});
 assert.ok(alternate.length===3&&alternate.every(row=>row.date===dayB),'a corrupt foreign-date row is never returned');
 console.log('PASS real soccer API + PostgreSQL: auth/origin/scope, six-layer research states, immutable snapshots/dedup, failed attempts, cohort retention and separate historical versions; no Production writes');
}finally{Date.now=originalNow;globalThis.fetch=originalFetch;for(const k of keys){if(env[k]===undefined)delete process.env[k];else process.env[k]=env[k];}await fixtureDb.close();}
