import { installArchiveWorkerFixture } from './reader-archive-receipt-fixture.mjs';
import assert from 'node:assert/strict';
import { readerSaveReceiptFixture } from './reader-save-receipt-fixture.mjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { parseTai888Capture, canonicalReaderPayload, readerMarketProperties, nhlReaderEvidencePayload } from '../reader/parser.js';
import { selectAuthoritativeBoard, selectAuthoritativeSoccerBoards, assessBoardCandidate, readerPayloadsByDate, shouldSkipSuccessfulPayload } from '../reader/board-selector.js';
import { createDiagnosticOutbox, DIAGNOSTIC_ALARM } from '../reader/diagnostic-outbox.js';
import { DIAGNOSTIC_SCHEMA, sanitizeDiagnosticReport } from '../reader/diagnostic-schema.js';
import { validateSoccerCapture } from '../lib/soccer/reader.js';

const now=Date.parse('2026-10-19T00:00:00Z'),at=new Date(now).toISOString();
const version=JSON.parse(fs.readFileSync('reader/manifest.json')).version;
const backgroundSource=fs.readFileSync('reader/background.js','utf8');
assert.equal(backgroundSource.match(/const VERSION = '([^']+)'/)?.[1],version,'packaged worker and manifest versions must agree');
const plain=value=>JSON.parse(JSON.stringify(value));
const cell=pair=>({pair});
function board(period,{line='1平',water='0.90',date='10-19',locked=false}={}){
  const prefix=period==='FT'?'全場':period==='HT'?'上半場':'';
  return {version:'TAI888-DOM-CAPTURE-v2.2.0',league:'EPL',pageLeagueLabel:'英格蘭超級聯賽',sourceHost:'www.tai888.in',pageUrl:'https://www.tai888.in/newapp/',observedAt:at,soccerSourceUpdatedAt:at,soccerSourceUpdateKind:'DOCUMENT_LOAD',
    tables:[{...(period==='UNKNOWN'?{}:{sectionTitle:'英格蘭超級聯賽',headers:['時間','主客隊伍',`${prefix}讓球`,`${prefix}大小`,`${prefix}獨贏`]}),rows:[{cells:[cell([date,'22:00']),cell(['水晶宮','白禮頓[主]']),cell(locked?['-','-']:[`${line} ${water}`,'0.95']),cell(locked?['-','-']:['大3+50 0.88','小 0.92']),cell(['主勝 -','和 -','客勝 -'])]}]}],diagnostics:{gameCount:1,expectedGameCount:1,lastMutationAt:at}};
}
const candidate=(capture,tabId=1,frameId=0)=>({capture,parsed:parseTai888Capture(capture,new Date(now)),tabId,frameId,active:tabId===1,lastAccessed:tabId});
const ft=board('FT'),ht=board('HT',{line:'0.5',water:'0.85'});
const ftCandidate=candidate(ft,1),htCandidate=candidate(ht,2);
const separate=selectAuthoritativeSoccerBoards([ftCandidate,htCandidate],{league:'EPL',now});
assert.equal(separate.ok,true,JSON.stringify(separate));assert.equal(separate.selections.length,2);
assert.deepEqual(separate.selections.map(item=>item.periodsCovered),[['FT'],['HT']]);
assert.equal(separate.selections[0].selected.candidate,ftCandidate,'authority projection maps back to the exact original source');
assert.equal(separate.selections[1].selected.candidate,htCandidate);
const changed=board('FT',{water:'0.91'});
const conflict=selectAuthoritativeSoccerBoards([ftCandidate,candidate(changed,3),htCandidate],{league:'EPL',now});
assert.equal(conflict.ok,false,'disagreement in a shared period cannot be rescued by a valid different-period source');
assert.equal(conflict.selections.length,0);
const combined={...ft,tables:[...ft.tables,...ht.tables]};
const combinedCandidate=candidate(combined);
const combinedSelected=selectAuthoritativeSoccerBoards([combinedCandidate],{league:'EPL',now});
assert.equal(combinedSelected.ok,true,JSON.stringify(combinedSelected));assert.equal(combinedSelected.selections.length,1,'one source selected for FT and HT is uploaded only once');
assert.equal(combinedSelected.selections[0].selected.candidate,combinedCandidate);
assert.deepEqual(combinedSelected.selections[0].periodsCovered,['FT','HT']);
const multi={...ft,tables:[...ft.tables,...board('HT',{date:'10-20'}).tables],diagnostics:{gameCount:2,expectedGameCount:2,lastMutationAt:at}};
const days=readerPayloadsByDate(parseTai888Capture(multi,new Date(now)));
assert.deepEqual(days.map(day=>[day.boardDate,day.periodsCovered]),[['2026-10-19',['FT']],['2026-10-20',['HT']]],'a period from another date cannot clear this date');
assert.equal(days[0].sourceCapture.tables,multi.tables,'the entire captured source remains available for server reparse');
assert.deepEqual(readerPayloadsByDate({league:'EPL',games:[],periodsCovered:['FT'],boardDate:'2026-10-19'}),[],'scope metadata with no dated identity rows cannot create a tombstone upload');

const event={addListener(){}};
class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
async function execute(captures,{failPeriod=null,withDiagnostics=false,enableRecovery=false,withDocuments=false}={}){
  const state={readerToken:'synthetic-period-worker-token',deviceId:'synthetic-period-worker-device',autoEnabled:true,...(withDiagnostics?{pairedAt:at}:{})},uploads=[],diagnosticReports=[],reloadCalls=[];
  let shouldFail=failPeriod;
  const tabs=captures.map((capture,index)=>({id:index+1,active:index===0,lastAccessed:index+1,...(enableRecovery?{url:'https://www.tai888.in/newapp/#/BS'}:{}),...(withDocuments?{status:'complete',discarded:false}:{})}));
  // Missing a reply is not the same as the user closing the source tab.
  const silent=new Set(),partial=new Set(),session={};
  const replaced=new Set();
  const framesFor=tabId=>{
    if(!withDocuments)return partial.has(tabId)?[{frameId:0},{frameId:2,url:'https://www.tai888.in/newapp/'}]:[{frameId:0}];
    const top={frameId:0,parentFrameId:-1,documentId:'fixture-top-'+tabId+(replaced.has(tabId)?'-new':''),documentLifecycle:'active',url:tabs.find(tab=>tab.id===tabId).url};
    const frames=[top];
    if(tabId===2)frames.push({frameId:1,parentFrameId:0,documentId:'fixture-blank',documentLifecycle:'active',url:'about:blank'});
    if(partial.has(tabId))frames.push({frameId:2,parentFrameId:0,documentId:'fixture-child-'+tabId,documentLifecycle:'active',url:'https://www.tai888.in/newapp/'});
    return frames;
  };
  const chrome={runtime:{onInstalled:event,onStartup:event,onMessage:event},alarms:{onAlarm:event},tabs:{
    onUpdated:event,query:async query=>tabs.filter(tab=>!query?.active||tab.active),
    get:async id=>{const tab=tabs.find(item=>item.id===id);if(!tab)throw Error('No tab with id: '+id);return tab;},
    reload:async id=>reloadCalls.push(id),
    sendMessage:async (tabId,_,target)=>{
      const frame=framesFor(tabId).find(item=>target.documentId?item.documentId===target.documentId:item.frameId===target.frameId);
      if(silent.has(tabId)||frame?.frameId!==0)return undefined;
      return {ok:true,capture:{readerVersion:version,captures:captures[tabId-1]?[captures[tabId-1]]:[]}};
    },
  },webNavigation:{getAllFrames:async({tabId})=>framesFor(tabId)},storage:{local:{get:async()=>structuredClone(state),set:async value=>Object.assign(state,value),remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete state[key];}}}};
  if(enableRecovery)chrome.storage.session={
    getKeys:async()=>Object.keys(session),
    get:async keys=>structuredClone(Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(key=>Object.hasOwn(session,key)).map(key=>[key,session[key]]))),
    set:async value=>Object.assign(session,structuredClone(value)),
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete session[key];},
  };
  const worker=vm.createContext({chrome,Date:Clock,URL,setTimeout,clearTimeout,queueMicrotask,TextEncoder,AbortController,crypto:webcrypto,
    // Imported helpers execute outside the VM: give their outbox the same
    // fixture clock so real calendar rollover cannot age out its reports.
    createDiagnosticOutbox:options=>createDiagnosticOutbox({...options,now:()=>now}),DIAGNOSTIC_ALARM,DIAGNOSTIC_SCHEMA,parseTai888Capture,canonicalReaderPayload,readerMarketProperties,nhlReaderEvidencePayload,assessBoardCandidate,selectAuthoritativeBoard,selectAuthoritativeSoccerBoards,shouldSkipSuccessfulPayload,readerPayloadsByDate,
    fetch:async(url,options)=>{
      if(url.endsWith('/api/reader/diagnostics')){const report=JSON.parse(options.body);diagnosticReports.push(report);return{ok:true,status:200,text:async()=>JSON.stringify({ok:true,durable:true,reportId:report.reportId,receivedAt:at})};}
      assert.equal(url,'https://mlb-positive-ev.vercel.app/api/soccer/reader');
      const body=JSON.parse(options.body);uploads.push(body);
      const checked=validateSoccerCapture(body,{now,headerVersion:version});assert.equal(checked.ok,true,JSON.stringify(checked));
      const original=captures.find(capture=>capture&&JSON.stringify(capture.tables)===JSON.stringify(body.sourceCapture.tables));
      assert.ok(original,'uploaded sourceCapture must be an entire actual source, never an authority projection or recombined frames');
      if(shouldFail&&body.periodsCovered?.includes(shouldFail))return{ok:false,status:503,text:async()=>JSON.stringify({ok:false,error:'synthetic scope failure'})};
      return{ok:true,status:200,text:async()=>JSON.stringify(readerSaveReceiptFixture(body,{observedAt:checked.payload.observedAt,marketCount:body.games.reduce((sum,game)=>sum+game.markets.length,0),executable:false}))};
    }});
  installArchiveWorkerFixture(worker);
  const archived=[],send=worker.fetch;
  worker.fetch=async (url,options)=>{
    if(url.endsWith('/api/reader/archive'))archived.push(JSON.parse(options.body).payload);
    return send(url,options);
  };
  vm.runInContext(backgroundSource.replace(/^import .*?;\n/gm,''),worker);
  const run=reason=>vm.runInContext(`performSync('${reason}')`,worker);
  const first=await run('manual');
  return{state,session,uploads,archived,diagnosticReports,reloadCalls,run,first,silent,partial,replaced,
    repair:()=>vm.runInContext('repairReader()',worker),
    closeTab(id){const index=tabs.findIndex(tab=>tab.id===id);assert.ok(index>=0);tabs.splice(index,1);},
    clearFailure(){shouldFail=null;}};
}
const separateWorker=await execute([ft,ht]);
assert.equal(separateWorker.first.ok,true,JSON.stringify(separateWorker.state.readerStatuses.EPL));assert.equal(separateWorker.uploads.length,2);
assert.deepEqual(separateWorker.uploads.map(body=>body.periodsCovered),[['FT'],['HT']]);
assert.deepEqual(Object.keys(separateWorker.state.lastSuccessfulSyncAts).sort(),['EPL:2026-10-19:FT','EPL:2026-10-19:HT']);
assert.deepEqual(plain(separateWorker.state.readerStatuses.EPL.dateStatuses.map(receipt=>receipt.periodsCovered)),[['FT'],['HT']]);
assert.equal(separateWorker.state.readerStatuses.EPL.executable,false);
assert.equal(separateWorker.state.readerStatuses.EPL.uniqueGameCount,1);
assert.equal(separateWorker.state.readerStatuses.EPL.rawGameCount,2);
assert.match(separateWorker.state.readerStatuses.EPL.message,/2 筆盤面紀錄/,'the same match observed in two periods is not described as two independent matches');
separateWorker.uploads.length=0;await separateWorker.run('alarm');assert.equal(separateWorker.uploads.length,0,'heartbeat receipts are scoped independently');
const conflictWorker=await execute([ft,changed,ht]);
assert.equal(conflictWorker.first.ok,false);assert.equal(conflictWorker.uploads.length,0);assert.equal(conflictWorker.state.readerStatuses.EPL.state,'error');
const combinedWorker=await execute([combined]);
assert.equal(combinedWorker.first.ok,true);assert.equal(combinedWorker.uploads.length,1);assert.equal(combinedWorker.uploads[0].sourceCapture.tables.length,2);assert.deepEqual(combinedWorker.uploads[0].periodsCovered,['FT','HT']);
{
  const stale = new Date(now - 6 * 3600000).toISOString();
  const oldPage = { ...ft, soccerSourceUpdatedAt: stale, diagnostics: { ...ft.diagnostics, lastMutationAt: at } };
  const stopped = await execute([oldPage], { withDiagnostics: true, withDocuments: true, enableRecovery: true });
  assert.equal(stopped.state.readerStatuses.EPL.diagnosticCode, 'stale-soccer-source-update');
  assert.equal(stopped.diagnosticReports[0].leagues.EPL.errorCode, 'stale-soccer-source-update');
  assert.equal(stopped.uploads.length + stopped.archived.length, 0);
  assert.deepEqual(stopped.reloadCalls, [], 'a heartbeat must preserve the user’s tab');
  await stopped.repair();
  await stopped.repair();
  assert.deepEqual(stopped.reloadCalls, [1], 'explicit repair rechecks the same expired document, with a cooldown');
  for (const overrides of [{ soccerSourceUpdatedAt: null }, { soccerSourceUpdateKind: 'SCAN' },
    { soccerSourceUpdatedAt: new Date(now + 1).toISOString() }]) {
    const invalid = await execute([{ ...ft, ...overrides }]);
    assert.equal(invalid.uploads.length, 0);
  }
  const mixed = { ...combined, soccerSourceUpdatedAt: stale, soccerScopeTimes: [
    { day: '10-19', period: 'FT', at: Date.parse(stale), kind: 'DOCUMENT_LOAD' },
    { day: '10-19', period: 'HT', at: now - 12000, kind: 'SOCCER_QUOTE_RENDER' },
  ] };
  const half = await execute([mixed]);
  assert.deepEqual(half.uploads.map(p => p.periodsCovered), [['HT']]);
  assert.equal(half.uploads[0].observedAt, at);
  assert.equal(half.uploads[0].pageActivityAt, new Date(now - 12000).toISOString());
  assert.equal(half.archived[0].soccerSourceUpdateKind, 'SOCCER_QUOTE_RENDER');
  assert.equal(half.state.readerStatuses.EPL.dateStatuses[0].saveReceipt.observedAt, half.uploads[0].pageActivityAt);
  assert.equal(half.state.readerStatuses.EPL.diagnosticCode, 'stale-soccer-source-update');
  const newest = await execute([{ ...ft, soccerSourceUpdatedAt: new Date(now - 120000).toISOString() }, ft]);
  assert.equal(newest.uploads[0].pageActivityAt, at, 'equivalent fresh tab wins over older active one');
}
const dateWorker=await execute([multi]);assert.equal(dateWorker.uploads.length,2);assert.deepEqual(dateWorker.uploads.map(body=>[body.boardDate,body.periodsCovered]),[['2026-10-19',['FT']],['2026-10-20',['HT']]]);
const partialWorker=await execute([ft,ht],{failPeriod:'HT'});
assert.equal(partialWorker.state.readerStatuses.EPL.ok,false);assert.equal(partialWorker.state.readerStatuses.EPL.dateStatuses.length,1);assert.deepEqual(plain(partialWorker.state.readerStatuses.EPL.dateErrors[0].periodsCovered),['HT']);
partialWorker.clearFailure();partialWorker.uploads.length=0;await partialWorker.run('alarm');assert.equal(partialWorker.uploads.length,1);assert.deepEqual(partialWorker.uploads[0].periodsCovered,['HT'],'a failed HT upload does not force a successful FT re-upload');
const legacyWorker=await execute([board('UNKNOWN')]);
assert.equal(legacyWorker.first.ok,true);assert.deepEqual(legacyWorker.uploads[0].periodsCovered,['UNKNOWN']);assert.deepEqual(Object.keys(legacyWorker.state.lastSuccessfulSyncAts),['EPL:2026-10-19'],'legacy unknown-period heartbeat key is unchanged');
legacyWorker.uploads.length=0;await legacyWorker.run('alarm');assert.equal(legacyWorker.uploads.length,0);
const lockedCapture=board('FT',{locked:true}),locked=candidate(lockedCapture);
assert.equal(locked.parsed.games.length,1,'an all-locked board retains an explicit dated game identity');
assert.equal(locked.parsed.games[0].marketStatus,'locked');assert.deepEqual(locked.parsed.games[0].markets,[]);assert.deepEqual(locked.parsed.games[0].periodsCovered,['FT']);
assert.equal(assessBoardCandidate(locked,now).ok,true,'an empty market array is not a live locked-game quote');
const lockedWorker=await execute([lockedCapture]);assert.equal(lockedWorker.first.ok,true);assert.equal(lockedWorker.uploads.length,1);assert.deepEqual(lockedWorker.uploads[0].periodsCovered,['FT']);assert.equal(lockedWorker.state.readerStatuses.EPL.marketCount,0);
const mixedCapture={...ft,tables:[...ft.tables,...board('HT',{locked:true}).tables]};
const mixed=candidate(mixedCapture);assert.equal(mixed.parsed.games[0].marketStatus,'open');assert.deepEqual(mixed.parsed.games[0].periodStates,{FT:'open',HT:'locked'});
assert.equal(selectAuthoritativeSoccerBoards([mixed,htCandidate],{league:'EPL',now}).ok,false,'an HT scoped tombstone conflicts with another HT frame exposing a live price, even while FT remains open');
const mixedWorker=await execute([mixedCapture]);assert.equal(mixedWorker.first.ok,true);assert.equal(mixedWorker.uploads.length,1);assert.deepEqual(mixedWorker.uploads[0].periodsCovered,['FT','HT']);assert.equal(mixedWorker.uploads[0].games[0].periodStates.HT,'locked');
const noIdentity={...ft,tables:[{...ft.tables[0],rows:[]}],diagnostics:{gameCount:0,expectedGameCount:0,lastMutationAt:at}};
const emptyWorker=await execute([noIdentity]);assert.equal(emptyWorker.first.ok,false);assert.equal(emptyWorker.uploads.length,0,'a bare FT header is not evidence that all matches are locked');
console.log('PASS real Reader worker: separate FT/HT authority and uploads, original-capture reparse, same-scope conflicts, source dedup, date-scoped receipts/retries, legacy UNKNOWN heartbeat and identity-backed locked tombstones');

const diagnosticWorker=await execute([ft,changed,ht],{withDiagnostics:true});
assert.equal(diagnosticWorker.first.ok,false);
assert.equal(diagnosticWorker.uploads.length,0,'automatic diagnostic evidence cannot authorize conflicting markets');
assert.equal(diagnosticWorker.diagnosticReports.length,1,'a rejected football scan automatically sends evidence');
const wireDiagnostic=diagnosticWorker.diagnosticReports[0];
const authority=wireDiagnostic.leagues.EPL.authority;
assert.equal(wireDiagnostic.leagues.EPL.errorCode,'conflicting-duplicate-tabs');
assert.equal(authority.sourceCount,3);
assert.deepEqual(authority.sources[0].dates,['2026-10-19']);
assert.equal(authority.differences[0].type,'PRICE');
assert.equal(authority.differences[0].period,'FT');
assert.equal(authority.differences[0].line,'1平');
assert.deepEqual(authority.differences[0].fields,[{field:'awayWater',left:0.9,right:0.91}]);
assert.deepEqual(sanitizeDiagnosticReport(wireDiagnostic).leagues.EPL.authority,authority,'API sanitization preserves the exact typed evidence');
assert.equal(diagnosticWorker.state.diagnosticDelivery.state,'sent');
assert.doesNotMatch(JSON.stringify(authority),/tai888\.in|synthetic-period-worker|rawRows|水晶宮|白禮頓|tabId|frameId/);
console.log('PASS actual rejected soccer worker → automatic diagnostic outbox → API allow-list: exact date/period/line/price evidence, durable ACK and zero market uploads');

const mutableSources=[ft,changed,ht];
const recoveryWorker=await execute(mutableSources,{withDiagnostics:true,enableRecovery:true});
const eplIncident='soccerConflictRecoveryV1:EPL:2026-10-19:FT';
assert.deepEqual(recoveryWorker.reloadCalls,[],'manual sync must preserve both responsive soccer tabs and the unrelated HT source');
assert.equal(recoveryWorker.uploads.length,0,'waiting for agreement does not authorize an upload');
const waiting=recoveryWorker.diagnosticReports[0].leagues.EPL.conflictRecovery;
assert.equal(waiting.state,'WAITING_FOR_MATCH');
assert.equal(waiting.refreshedTabCount,0);
assert.deepEqual(waiting,plain(recoveryWorker.state.readerStatuses.EPL.conflictRecovery));
assert.deepEqual(waiting,sanitizeDiagnosticReport(recoveryWorker.diagnosticReports[0]).leagues.EPL.conflictRecovery,
  'the waiting state survives both worker and API sanitization');
assert.doesNotMatch(JSON.stringify(waiting),/peers|tabId|documentId|tai888\.in|synthetic-period-worker/i);
assert.deepEqual(recoveryWorker.session[eplIncident].peers,[1,2],'only the two conflicting FT sources are tracked');
assert.equal(recoveryWorker.state[eplIncident].peers,undefined,'tab IDs never enter persistent local storage');
await recoveryWorker.run('alarm');
assert.deepEqual(recoveryWorker.reloadCalls,[]);
assert.equal(recoveryWorker.uploads.length,0,'persistent price differences remain rejected on automatic scans');
assert.equal(recoveryWorker.state.readerStatuses.EPL.conflictRecovery.state,'WAITING_FOR_MATCH');
recoveryWorker.silent.add(2);
await recoveryWorker.run('alarm');
assert.equal(recoveryWorker.diagnosticReports.at(-1).frameScan.noReply,1);
assert.equal(recoveryWorker.uploads.length,0,'losing the conflicting listener cannot authorize the remaining FT quote or HT sibling');
assert.equal(recoveryWorker.state.readerStatuses.EPL.ok,false);
assert.deepEqual(recoveryWorker.reloadCalls,[]);
assert.ok(recoveryWorker.state[eplIncident]);
assert.equal(recoveryWorker.state.readerStatuses.EPL.conflictRecovery.state,'WAITING_FOR_MATCH');
recoveryWorker.silent.delete(2);
mutableSources[1]=ft;
recoveryWorker.partial.add(2);
await recoveryWorker.run('alarm');
assert.equal(recoveryWorker.uploads.length,0,'a mixed frame tab cannot certify that a silent child is consistent');
recoveryWorker.partial.clear();
recoveryWorker.state['soccerConflictRecoveryV1:UCL:2026-10-19:FT']={at:now,attemptedTabCount:2,refreshedTabCount:2};
recoveryWorker.state['soccerConflictRecoveryV1:EPL:2026-10-20:FT']={at:now,attemptedTabCount:2,refreshedTabCount:2};
await recoveryWorker.run('alarm');
assert.equal(recoveryWorker.uploads.length,2,'only fresh mutually consistent sources can pass existing live-ingest gates');
assert.equal(recoveryWorker.state.readerStatuses.EPL.ok,true);
assert.equal(recoveryWorker.state[eplIncident],undefined,'successful live save closes only the resolved dated period incident');
assert.equal(recoveryWorker.session[eplIncident],undefined);
assert.ok(recoveryWorker.state['soccerConflictRecoveryV1:UCL:2026-10-19:FT'],'EPL live success cannot rearm a UCL incident');
assert.ok(recoveryWorker.state['soccerConflictRecoveryV1:EPL:2026-10-20:FT'],'one board date cannot rearm another date');
mutableSources[1]=changed;
await recoveryWorker.run('alarm');
assert.deepEqual(recoveryWorker.reloadCalls,[],'a new conflict also preserves responsive sources');
assert.equal(recoveryWorker.state.readerStatuses.EPL.conflictRecovery.state,'WAITING_FOR_MATCH');
assert.equal(recoveryWorker.uploads.length,2,'new conflicting captures cannot reuse prior live success to upload');
const uclBoard=capture=>({...capture,league:'UCL',pageLeagueLabel:'歐洲冠軍聯賽',
  tables:capture.tables.map(table=>({...table,sectionTitle:'歐洲冠軍聯賽'}))});
// Two conflicting top documents remain open. A silent, unrelated about:blank
// child is present throughout, including the original disagreement.
const peerOptions={enableRecovery:true,withDiagnostics:true,withDocuments:true};
const peers=[ft,changed];
const documentsWorker=await execute(peers,peerOptions);
assert.equal(documentsWorker.state.readerStatuses.EPL.diagnosticCode,'conflicting-duplicate-tabs');
assert.deepEqual(documentsWorker.session[eplIncident].peers,[1,2]);
assert.equal(documentsWorker.diagnosticReports[0].frameScan.noReplyBySource.inherited,1);
await documentsWorker.run('alarm');
assert.equal(documentsWorker.uploads.length,0,'a silent blank frame must not bypass an actual top-to-top disagreement');
peers[1]=null;
await documentsWorker.run('manual');
assert.equal(documentsWorker.state.readerStatuses.EPL.diagnosticCode,'soccer-conflict-peer-pending');
assert.equal(documentsWorker.uploads.length,0,'the original top replying without any board does not establish agreement');
peers[1]=ft;
documentsWorker.partial.add(2);
await documentsWorker.run('alarm');
assert.equal(documentsWorker.uploads.length,0,'a silent Tai888 child still blocks even when the two top prices agree');
assert.ok(documentsWorker.session[eplIncident]);
documentsWorker.partial.clear();
await documentsWorker.run('alarm');
assert.equal(documentsWorker.uploads.length,1,'two agreeing original top quotes can recover despite an unrelated blank child');
assert.equal(documentsWorker.state.readerStatuses.EPL.ok,true);
assert.equal(documentsWorker.session[eplIncident],undefined);
assert.deepEqual(documentsWorker.reloadCalls,[]);
assert.doesNotMatch(JSON.stringify(documentsWorker.diagnosticReports),/fixture-top-|fixture-blank|fixture-child-/);
const switchedPeers=[ft,changed];
const switchedWorker=await execute(switchedPeers,peerOptions);
assert.ok(switchedWorker.session[eplIncident]);
switchedPeers[1]=uclBoard(changed);
await switchedWorker.run('manual');
assert.deepEqual(switchedWorker.uploads.map(body=>body.league),['EPL','UCL'],'a verified switch to another league retires the old peer without mixing contracts');
assert.equal(switchedWorker.state.readerStatuses.EPL.ok,true);
assert.equal(switchedWorker.state.readerStatuses.UCL.ok,true);
assert.equal(switchedWorker.session[eplIncident],undefined);
assert.deepEqual(switchedWorker.reloadCalls,[]);
const navigatedPeers=[ft,changed];
const navigatedWorker=await execute(navigatedPeers,peerOptions);
navigatedPeers[0]=null;
navigatedWorker.replaced.add(1);
navigatedWorker.silent.add(1);
await navigatedWorker.run('alarm');
assert.equal(navigatedWorker.uploads.length,0,'a new but silent document is not a resolved source');
navigatedWorker.silent.clear();
navigatedPeers[0]={...ft,tables:[]};
await navigatedWorker.run('alarm');
assert.equal(navigatedWorker.uploads.length,0,'an empty EPL board still blocks even when the document changed');
navigatedPeers[0]=null;
await navigatedWorker.run('alarm');
assert.equal(navigatedWorker.uploads.length,1,'a completely scanned replacement document no longer carries the old EPL incident');
assert.equal(navigatedWorker.session[eplIncident],undefined);
assert.deepEqual(navigatedWorker.reloadCalls,[]);
const closedWorker=await execute([uclBoard(ft),uclBoard(changed)],{enableRecovery:true,withDiagnostics:true,failPeriod:'FT'});
const uclIncident='soccerConflictRecoveryV1:UCL:2026-10-19:FT';
assert.equal(closedWorker.diagnosticReports[0].leagues.UCL.conflictRecovery.state,'WAITING_FOR_MATCH');
closedWorker.silent.add(1);
await closedWorker.run('alarm');
assert.equal(closedWorker.uploads.length,0,'remaining UCL tab is not proof of consensus while its peer is silent');
closedWorker.closeTab(1);
await closedWorker.run('alarm');
assert.equal(closedWorker.uploads.length,1,'after closure the remaining fresh source can go through normal live validation');
assert.deepEqual(closedWorker.uploads[0].sourceCapture.tables,uclBoard(changed).tables);
assert.equal(closedWorker.state.readerStatuses.UCL.ok,false);
assert.ok(closedWorker.state[uclIncident],'a failed live upload cannot clear the incident even after the duplicate is closed');
assert.ok(closedWorker.session[uclIncident]);
closedWorker.clearFailure();
await closedWorker.run('alarm');
assert.equal(closedWorker.uploads.length,2);
assert.equal(closedWorker.state.readerStatuses.UCL.ok,true);
assert.equal(closedWorker.state[uclIncident],undefined,'only the subsequent live ACK clears the UCL incident');
assert.equal(closedWorker.session[uclIncident],undefined);
assert.deepEqual(closedWorker.reloadCalls,[]);
const partialRecoverySources=[ft,changed,ht];
const partialRecovery=await execute(partialRecoverySources,{enableRecovery:true,failPeriod:'HT'});
partialRecoverySources[1]=ft;
await partialRecovery.run('alarm');
assert.equal(partialRecovery.state.readerStatuses.EPL.ok,false);
assert.ok(partialRecovery.state[eplIncident],'a partially saved scan cannot close the recovery incident');
assert.ok(partialRecovery.session[eplIncident]);
partialRecovery.clearFailure();
await partialRecovery.run('manual');
assert.equal(partialRecovery.state.readerStatuses.EPL.ok,true);
assert.equal(partialRecovery.state[eplIncident],undefined);
assert.equal(partialRecovery.session[eplIncident],undefined);
console.log('PASS real soccer worker: preserve responsive sources, reject silent duplicates, resume on agreement or closure, clear scoped incidents only on live ACK');

// Duplicate EPL tabs can show the same three matches on one day while just
// one tab also carries seven unrelated matches on another day. Exercise the
// real parser, authority, worker, archive and server reparse on full tables.
const early='2026-10-19',late='2026-10-20';
const fixtures={
  [early]:[['水晶宮','白禮頓'],['曼城','熱刺'],['曼聯','兵工廠']],
  [late]:[['利物浦','切爾西'],['富勒姆','艾佛頓'],['阿斯頓維拉','伯恩茅斯'],
    ['里茲聯','桑德蘭'],['紐卡索聯','諾丁漢森林'],['西漢姆聯','狼隊'],['布倫特福德','伯恩利']],
};
const periods=['FT','HT'];
function fixturePage(dates,changes={}){
  const tables=periods.map(period=>{
    const rows=dates.flatMap(date=>fixtures[date].map(([away,home],index)=>{
      const line=date===early?(period==='FT'?'1平':'0.5'):(period==='FT'?'2平':'1.5');
      const water=index===0&&changes[date]===period?'0.91':'0.90';
      const row=board(period,{date:date.slice(5),line,water}).tables[0].rows[0];
      row.cells[1]=cell([away,home+'[主]']);
      return row;
    }));
    return {...board(period).tables[0],rows};
  });
  const count=tables[0].rows.length;
  return {...ft,tables,diagnostics:{gameCount:count,expectedGameCount:count,lastMutationAt:at}};
}
const fullPage=fixturePage([early,late]);
async function checkPartial(pages,allowed,blocked,period){
  const worker=await execute(pages,peerOptions);
  const status=plain(worker.state.readerStatuses.EPL);
  assert.deepEqual(worker.uploads.map(body=>body.boardDate),[allowed],
    'a conflict in either period blocks that whole day and only that day');
  const [body]=worker.uploads,count=fixtures[allowed].length;
  assert.deepEqual(body.sourceScope,{version:'SOCCER-DATE-PERIOD-SCOPE-v1',boardDate:allowed,periodsCovered:periods});
  assert.deepEqual(body.periodsCovered,periods);
  assert.deepEqual([body.expectedGameCount,body.detectedGameCount,body.games.length],[count,count,count]);
  assert.ok(body.games.every(game=>game.boardDate===allowed&&game.markets.length===4));
  assert.deepEqual(body.sourceCapture.tables.map(table=>table.rows.length),[10,10],
    'the original mixed-date page must remain intact for the server');
  for(const payload of [body,...worker.archived]){
    assert.equal(payload.boardDate,allowed);
    assert.deepEqual(payload.games,body.games);
    assert.deepEqual(payload.sourceCapture,body.sourceCapture);
    const checked=validateSoccerCapture(payload,{now,headerVersion:version});
    assert.equal(checked.ok,true,JSON.stringify(checked.errors));
    assert.equal(checked.payload.contentHash,body.payloadHash);
  }
  assert.equal(worker.archived.length,1,'only selected dates can reach the market archive');
  const wrongScope={...body,sourceScope:{...body.sourceScope,boardDate:blocked}};
  assert.ok(validateSoccerCapture(wrongScope,{now,headerVersion:version}).errors
    .includes('SOCCER_READER_SOURCE_SCOPE_INVALID'),'a complete raw page cannot justify relabelling a scoped upload');
  assert.equal(status.ok,false);
  assert.equal(status.diagnosticCode,'conflicting-duplicate-tabs');
  assert.deepEqual(status.boardDates,[allowed]);
  assert.equal(status.boardDate,allowed);
  assert.deepEqual(status.dateStatuses.map(item=>[item.boardDate,item.periodsCovered]),[[allowed,periods]]);
  assert.deepEqual(Object.keys(worker.state.lastSuccessfulSyncAts),['EPL:'+allowed+':FT+HT']);
  assert.deepEqual([status.uniqueGameCount,status.rawGameCount,status.marketCount],[count,count,count*4]);
  assert.equal(status.localDiagnostic.openCount,count);
  assert.equal(status.localDiagnostic.marketCount,count*4);
  assert.doesNotMatch(status.localDiagnostic.sample,blocked===early?/1平 0\.90|0\.5 0\.90/:/2平 0\.90|1\.5 0\.90/);
  const report=sanitizeDiagnosticReport(worker.diagnosticReports.at(-1)).leagues.EPL;
  assert.equal(report.errorCode,'conflicting-duplicate-tabs');
  assert.ok(report.authority.differences.some(row=>row.date===blocked&&row.period===period&&row.type==='PRICE'));
  assert.deepEqual(worker.session['soccerConflictRecoveryV1:EPL:'+blocked+':'+period].peers,[1,2],
    'an ACK for an unrelated board date cannot retire the unresolved incident');
  return worker;
}
const datedPeers=[fullPage,fixturePage([early],{[early]:'HT'})];
const datedWorker=await checkPartial(datedPeers,late,early,'HT');
const earlyIncident='soccerConflictRecoveryV1:EPL:'+early+':HT';
await datedWorker.run('alarm');
assert.equal(datedWorker.uploads.length,1,'the same uncontested day must reuse its existing receipt on a heartbeat');
assert.equal(datedWorker.state.readerStatuses.EPL.ok,false);
assert.deepEqual(plain(datedWorker.state.readerStatuses.EPL.boardDates),[late]);
datedWorker.silent.add(2);
await datedWorker.run('alarm');
assert.ok(datedWorker.uploads.every(body=>body.boardDate===late),'a silent peer cannot authorize the disputed day');
assert.ok(datedWorker.session[earlyIncident]);
assert.deepEqual(plain(datedWorker.state.readerStatuses.EPL.boardDates),[late]);
datedPeers[0]=fixturePage([early,late]);
datedPeers[0].tables.pop();
datedWorker.uploads.length=0;
await datedWorker.run('manual');
assert.deepEqual(datedWorker.uploads.map(body=>body.boardDate),[late],
  'a missing HT period and a silent peer must not release the same day FT or block a different day');
datedPeers[0]=fullPage;
datedWorker.silent.clear();
for (const incomplete of [fixturePage([late]),fixturePage([early])]) {
  if (incomplete.tables[0].rows.length===3) incomplete.tables.pop();
  datedPeers[1]=incomplete;
  datedWorker.uploads.length=0;
  await datedWorker.run('manual');
  assert.deepEqual(datedWorker.uploads.map(body=>body.boardDate),[late],
    'an EPL response from an unrelated day or period does not establish agreement');
  assert.ok(datedWorker.session[earlyIncident]);
}
datedPeers[1]=fixturePage([early]);
datedWorker.uploads.length=0;
await datedWorker.run('manual');
assert.deepEqual(datedWorker.uploads.map(body=>body.boardDate).sort(),[early,late]);
assert.equal(datedWorker.state.readerStatuses.EPL.ok,true);
assert.equal(datedWorker.session[earlyIncident],undefined);
assert.equal(datedWorker.state[earlyIncident],undefined);
await checkPartial([fixturePage([late],{[late]:'FT'}),fullPage],early,late,'FT');
await checkPartial([fullPage,fixturePage([early,late],{[early]:'HT'})],late,early,'HT');
const shifted=structuredClone(combined);
for(const table of shifted.tables)table.rows[0].cells[0].pair[0]='10-20';
const movedPeers=[combined,changed];
const movedWorker=await execute(movedPeers,peerOptions);
movedPeers[0]=shifted;
movedWorker.silent.add(2);
await movedWorker.run('manual');
assert.equal(movedWorker.uploads.length,0,'a silent peer cannot authorize a date shift of the disputed fixture');
assert.equal(movedWorker.state.readerStatuses.EPL.diagnosticCode,'soccer-conflict-peer-pending');
for(const pages of [
  [fullPage,fixturePage([early,late],{[early]:'HT',[late]:'FT'})],
  [fixturePage([early]),fixturePage([early],{[early]:'HT'})],
  [fixturePage([late]),fixturePage([late],{[late]:'FT'})],
  [combined,changed,shifted],
]){
  const blocked=await execute(pages,peerOptions);
  assert.equal(blocked.state.readerStatuses.EPL.ok,false);
  assert.equal(blocked.uploads.length,0,'no fallback to a sibling period or a different date for the same matchup');
  assert.equal(blocked.archived.length,0);
}
console.log('PASS real EPL worker: isolate 3+7 match dates in either order, preserve conflict evidence and full raw source, enforce scoped archive/live receipts, reject shifted fixtures, recover on agreement');
