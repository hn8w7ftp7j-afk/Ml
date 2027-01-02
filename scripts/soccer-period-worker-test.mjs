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
async function execute(captures,{failPeriod=null,withDiagnostics=false,enableRecovery=false,withDocuments=false,
  background=false,extraFrames=null,invalidAck=false,withNavigation=false,initialIdle={},sections=[]}={}){
  let clock=now;
  class Clock extends Date{constructor(...args){super(...(args.length?args:[clock]));}static now(){return clock;}}
  const state={readerToken:'synthetic-period-worker-token',deviceId:'synthetic-period-worker-device',autoEnabled:true,...(withDiagnostics?{pairedAt:at}:{})},uploads=[],diagnosticReports=[],reloadCalls=[];
  let shouldFail=failPeriod;
  const tabs=captures.map((capture,index)=>({id:index+1,active:!background&&index===0,lastAccessed:index+1,...(enableRecovery?{url:'https://www.tai888.in/newapp/#/BS'}:{}),...(withDocuments?{status:'complete',discarded:false}:{})}));
  const idle={ok:true,readerVersion:version,unattended:true,canRenewBackground:true,...initialIdle};
  const pings=[],respondToPing=new Set(),captureReplies=new Map(),observerChecks=[];
  const onCommitted=workerEvent(),onActivated=workerEvent(),onHistoryStateUpdated=workerEvent();
  function workerEvent(){
    const listeners=[];
    return {addListener:fn=>listeners.push(fn),fire:async data=>{
      for(const listener of listeners)await listener(data);
    }};
  }
  if(withNavigation)for(const tab of tabs)tab.windowId=3;
  const idleChecks=[],reloadOptions=[];
  // Missing a reply is not the same as the user closing the source tab.
  const silent=new Set(),partial=new Set(),session={};
  const generations=new Map();
  const replaceDocument=tabId=>generations.set(tabId,(generations.get(tabId) || 0)+1);
  const framesFor=tabId=>{
    if(!withDocuments)return partial.has(tabId)?[{frameId:0},{frameId:2,url:'https://www.tai888.in/newapp/'}]:[{frameId:0}];
    const top={frameId:0,parentFrameId:-1,documentId:'fixture-top-'+tabId+(generations.has(tabId)?'-new'+generations.get(tabId):''),documentLifecycle:'active',url:tabs.find(tab=>tab.id===tabId).url};
    const frames=[top,...(extraFrames?.(tabId)||[])];
    if(tabId===2&&!extraFrames)frames.push({frameId:1,parentFrameId:0,documentId:'fixture-blank',documentLifecycle:'active',url:'about:blank'});
    if(partial.has(tabId))frames.push({frameId:2,parentFrameId:0,documentId:'fixture-child-'+tabId,documentLifecycle:'active',url:'https://www.tai888.in/newapp/'});
    return frames;
  };
  const alarms=[],handlers=[];
  const chrome={runtime:{onInstalled:event,onStartup:event,onMessage:event},alarms:{
    onAlarm:{addListener:listener=>handlers.push(listener)},
    get:async name=>alarms.find(item=>item.name===name),
    create:async(name,options)=>alarms.push({name,scheduledTime:options.when}),
  },tabs:{
    onUpdated:event,query:async query=>structuredClone(tabs.filter(tab=>!query?.active||tab.active)),
    get:async id=>{const tab=tabs.find(item=>item.id===id);if(!tab)throw Error('No tab with id: '+id);return structuredClone(tab);},
    reload:async (id,options)=>{reloadCalls.push(id);reloadOptions.push(structuredClone(options));},
    sendMessage:async (tabId,message,target)=>{
      const frame=framesFor(tabId).find(item=>target.documentId?item.documentId===target.documentId:item.frameId===target.frameId);
      if(message.type==='TAI888_READER_PING'){
        pings.push({tabId,target:structuredClone(target)});
        return respondToPing.has(tabId)?{ok:true,readerVersion:version}:undefined;
      }
      if(silent.has(tabId)||frame?.frameId!==0)return undefined;
      if(message.type==='TAI888_SOCCER_IDLE_CHECK'){
        idleChecks.push({tabId,target:structuredClone(target)});
        idle.onCheck?.();
        const {onCheck,...reply}=idle;
        return reply;
      }
      if(message.type==='TAI888_READER_RECOVER')observerChecks.push({tabId,target:structuredClone(target)});
      if(captureReplies.has(tabId))return captureReplies.get(tabId)(message.type);
      const pages=[captures[tabId-1]].flat().filter(Boolean);
      // A new scan updates only the observation time. Quote timestamps stay
      // fixed until the test injects a genuine load or per-period render.
      return {ok:true,capture:{readerVersion:version,sectionDiagnostics:sections,
        captures:pages.map(page=>({...page,observedAt:new Clock().toISOString()}))}};
    },
  },webNavigation:{getAllFrames:async({tabId})=>framesFor(tabId)},storage:{local:{get:async()=>structuredClone(state),set:async value=>Object.assign(state,value),remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete state[key];}}}};
  if(withNavigation){
    Object.assign(chrome.webNavigation,{onCommitted,onHistoryStateUpdated,onReferenceFragmentUpdated:workerEvent()});
    Object.assign(chrome.tabs,{onActivated,onRemoved:workerEvent()});
  }
  if(enableRecovery)chrome.storage.session={
    getKeys:async()=>Object.keys(session),
    get:async keys=>structuredClone(keys==null?session:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(key=>Object.hasOwn(session,key)).map(key=>[key,session[key]]))),
    set:async value=>Object.assign(session,structuredClone(value)),
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete session[key];},
  };
  const worker=vm.createContext({chrome,Date:Clock,URL,setTimeout,clearTimeout,queueMicrotask,TextEncoder,AbortController,crypto:webcrypto,
    // Imported helpers execute outside the VM: give their outbox the same
    // fixture clock so real calendar rollover cannot age out its reports.
    createDiagnosticOutbox:options=>createDiagnosticOutbox({...options,now:()=>clock}),DIAGNOSTIC_ALARM,DIAGNOSTIC_SCHEMA,parseTai888Capture,canonicalReaderPayload,readerMarketProperties,nhlReaderEvidencePayload,assessBoardCandidate,selectAuthoritativeBoard,selectAuthoritativeSoccerBoards,shouldSkipSuccessfulPayload,readerPayloadsByDate,
    fetch:async(url,options)=>{
      if(url.endsWith('/api/reader/diagnostics')){const report=JSON.parse(options.body);diagnosticReports.push(report);return{ok:true,status:200,text:async()=>JSON.stringify({ok:true,durable:true,reportId:report.reportId,receivedAt:new Clock().toISOString()})};}
      assert.equal(url,'https://mlb-positive-ev.vercel.app/api/soccer/reader');
      const body=JSON.parse(options.body);uploads.push(body);
      const checked=validateSoccerCapture(body,{now:clock,headerVersion:version});assert.equal(checked.ok,true,JSON.stringify(checked));
      const original=captures.flat().find(capture=>capture&&JSON.stringify(capture.tables)===JSON.stringify(body.sourceCapture.tables));
      assert.ok(original,'uploaded sourceCapture must be an entire actual source, never an authority projection or recombined frames');
      if(shouldFail&&body.periodsCovered?.includes(shouldFail))return{ok:false,status:503,text:async()=>JSON.stringify({ok:false,error:'synthetic scope failure'})};
      return{ok:true,status:200,text:async()=>JSON.stringify(readerSaveReceiptFixture(body,{observedAt:checked.payload.observedAt,marketCount:body.games.reduce((sum,game)=>sum+game.markets.length,0),executable:false,...(invalidAck?{persisted:false}:{})}))};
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
  return{state,session,uploads,archived,diagnosticReports,reloadCalls,run,first,silent,partial,replaceDocument,
    tabs,idle,idleChecks,reloadOptions,alarms,pings,respondToPing,captureReplies,observerChecks,
    async commit(tabId,overrides={}){
      replaceDocument(tabId);
      const top=framesFor(tabId)[0];
      await onCommitted.fire({frameId:0,tabId,documentId:top.documentId,url:top.url,timeStamp:clock,
        transitionType:'reload',transitionQualifiers:[],...overrides});
    },
    activate:tabId=>onActivated.fire({tabId,windowId:3}),
    history:tabId=>onHistoryStateUpdated.fire({tabId,frameId:0,timeStamp:clock}),
    async wake(){
      const alarm=alarms.shift();
      for(const handler of handlers)handler(alarm);
      await vm.runInContext('running',worker);
    },
    advance(ms){clock+=ms;return new Clock().toISOString();},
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
navigatedWorker.replaceDocument(1);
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

// The content script supplies an independent timestamp per dated period.
// Scanning the same DOM or requesting a reload cannot advance these clocks.
function renderedBoard(league, ftTime=now, htTime=ftTime) {
  const page=league==='UCL'?uclBoard(combined):combined;
  const sourceTime=Math.min(ftTime,htTime);
  return {...page,soccerSourceUpdatedAt:new Date(sourceTime).toISOString(),
    soccerScopeTimes:[{day:'10-19',period:'FT',at:ftTime,kind:'DOCUMENT_LOAD'},
      {day:'10-19',period:'HT',at:htTime,kind:htTime===ftTime?'DOCUMENT_LOAD':'SOCCER_QUOTE_RENDER'}]};
}
const renewalOptions={...peerOptions,background:true};
for (const league of ['EPL','UCL']) {
  // A same-price replacement can appear just after a heartbeat of the
  // previous document. Its receipt must arrive before the next missed poll.
  const pages=[renderedBoard(league)];
  const flow=await execute(pages,renewalOptions);
  flow.advance(59000);
  await flow.run('alarm');
  flow.advance(46000);
  await flow.wake();
  assert.deepEqual(flow.reloadCalls,[1]);
  assert.ok(flow.uploads.every(payload=>payload.pageActivityAt===at));
  flow.replaceDocument(1);
  const loaded=flow.advance(4000);
  pages[0]=renderedBoard(league,Date.parse(loaded));
  await flow.run('tab-loaded');
  assert.equal(flow.state.readerStatuses[league].dateStatuses[0].saveReceipt.observedAt,loaded,
    'a genuine same-price document in the renewal window must get a new ACK');
  assert.equal(flow.alarms[0].scheduledTime,now+214000);
  const count=flow.uploads.length;
  flow.advance(10000);
  await flow.run('alarm');
  assert.equal(flow.uploads.length,count,'rereading that same DOM does not add an extra post');
  flow.silent.add(1);
  flow.advance(60000);
  await flow.run('alarm');
  flow.advance(35000);
  await flow.wake();
  flow.advance(25000);
  await flow.run('alarm');
  flow.silent.clear();
  flow.advance(60000);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[1,1],'a verified replacement can safely recover after missed polls');
  assert.equal(flow.diagnosticReports.at(-1).leagues[league].sourceRecovery,'REQUESTED');
  assert.equal(flow.uploads.length,count,'recovery alone may not refresh the receipt');
}
{
  // Synthetic topology matching the affected scan's aggregate counts. The
  // report has no frame URLs, so only their source classes are reproduced.
  const pages=[renderedBoard('EPL'),null,null,null,null,null,null];
  const extraFrames=tabId=>Array.from({length:tabId<=5?6:5},(_,index)=>({
    frameId:index+1,parentFrameId:0,documentId:'fixture-child-'+tabId+'-'+index,
    documentLifecycle:'active',url:index===5?'about:blank':'https://example.invalid/widget',
  }));
  const flow=await execute(pages,{...renewalOptions,extraFrames});
  assert.equal(flow.state.readerStatuses.EPL.ok,true);
  assert.equal(flow.uploads.length,1);
  const scan=flow.diagnosticReports[0].frameScan;
  assert.deepEqual([scan.attempted,scan.replied,scan.noReply],[47,7,40]);
  assert.deepEqual(scan.noReplyBySource,{tai888:0,inherited:5,other:35,unknown:0});
  assert.equal(flow.alarms.length,1);
  assert.equal(flow.alarms[0].scheduledTime,now+105000,'wake from the actual source timestamp');
  flow.advance(104999);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[],'do not renew a young background quote');
  assert.equal(flow.alarms.length,1,'no second alarm for the same deadline');
  flow.advance(1);
  await flow.wake();
  assert.deepEqual(flow.reloadCalls,[1],'renew before the next heartbeat could miss expiry');
  assert.equal(flow.reloadOptions[0].bypassCache,true);
  assert.ok(flow.idleChecks.some(call=>call.target.documentId==='fixture-top-1'),'probe the exact document before reload');
  assert.ok(flow.uploads.every(payload=>payload.pageActivityAt===at),'the reload request cannot redate the old prices');
  const count=flow.uploads.length;
  flow.advance(180000);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[1],'an unanswered reload cannot loop even after a cooldown');
  assert.equal(flow.uploads.length,count,'a document awaiting replacement cannot circulate stale prices');
  assert.equal(flow.state.readerStatuses.EPL.diagnosticCode,'stale-soccer-source-update');
  assert.equal(flow.diagnosticReports.at(-1).leagues.EPL.sourceRecovery,'ATTEMPTED');
  flow.replaceDocument(1);
  const renewed=flow.advance(1000);
  pages[0]=renderedBoard('EPL',Date.parse(renewed));
  await flow.run('tab-loaded');
  assert.equal(flow.uploads.length,count+1);
  assert.equal(flow.uploads.at(-1).pageActivityAt,renewed);
  assert.equal(flow.state.readerStatuses.EPL.dateStatuses[0].saveReceipt.observedAt,renewed);
  assert.equal(flow.state.readerStatuses.EPL.ok,true);
  assert.doesNotMatch(JSON.stringify(flow.session),/example\.invalid|tai888\.in/,'only opaque identifiers may be kept in session');
  assert.doesNotMatch(JSON.stringify(flow.diagnosticReports),/fixture-top-|fixture-child-|example\.invalid|tai888\.in/);
  flow.advance(105000);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[1,1],'only a confirmed replacement document receives a new budget');
}
// Chrome marks the selected tab of each window active, including unattended
// display windows. Recreate repeated unchanged quotes on such a document.
for(const league of ['EPL','UCL']){
  const pages=[renderedBoard(league),null,null,null,null,null,null];
  const extraFrames=tabId=>Array.from({length:tabId<=5?6:5},(_,index)=>({
    frameId:index+1,parentFrameId:0,documentId:'widget-'+tabId+'-'+index,
    documentLifecycle:'active',url:index===5?'about:blank':'https://example.invalid/widget',
  }));
  const flow=await execute(pages,{...peerOptions,extraFrames});
  const receipt=()=>flow.state.readerStatuses[league].dateStatuses[0].saveReceipt.observedAt;
  assert.equal(flow.tabs[0].active,true);
  assert.equal(flow.diagnosticReports.at(-1).frameScan.attempted,47);
  flow.idle.canRenewBackground=false;
  let source=now,elapsed=0;
  const step=ms=>{flow.advance(ms-elapsed);elapsed=ms};
  for(const [index,lag] of [24000,19000,34000,15000].entries()){
    assert.equal(flow.alarms.length,1);
    assert.equal(flow.alarms[0].scheduledTime,source+105000);
    step(source-now+104999);
    await flow.run('alarm');
    assert.equal(flow.reloadCalls.length,index);
    step(elapsed+1);
    await flow.wake();
    assert.equal(flow.reloadCalls.length,index+1);
    assert.equal(receipt(),new Date(source).toISOString(),'a reload request is not price evidence');
    const oldSource=source;
    source=now+elapsed;
    step(elapsed+lag);
    flow.replaceDocument(1);
    pages[0]=renderedBoard(league,source);
    await flow.run('tab-loaded');
    assert.ok(now+elapsed<oldSource+180000);
    assert.equal(receipt(),new Date(source).toISOString(),'same prices need their own fresh document receipt');
    assert.equal(flow.state.readerStatuses[league].ok,true);
    assert.equal(flow.reloadCalls.length,index+1);
  }
}
for(const [name,configure] of [
  ['recent interaction',flow=>{flow.idle.unattended=false;}],
  ['selected to hidden',flow=>{flow.idle.onCheck=()=>{flow.tabs[0].active=false;};}],
  ['hidden to selected',flow=>{flow.tabs[0].active=false;flow.idle.onCheck=()=>{flow.tabs[0].active=true;};}],
  ['switched away and back',flow=>{flow.idle.onCheck=()=>{flow.tabs[0].lastAccessed++;};}],
  ['navigated',flow=>{flow.idle.onCheck=()=>flow.replaceDocument(1);}],
  ['navigation after first probe',flow=>{flow.idle.onCheck=()=>{
    if(flow.idleChecks.length===2)flow.replaceDocument(1);
  };}],
  ['input after first probe',flow=>{flow.idle.onCheck=()=>{
    if(flow.idleChecks.length===2)flow.idle.unattended=false;
  };}],
]){
  const flow=await execute([renderedBoard('EPL')],peerOptions);
  configure(flow);
  flow.advance(105000);
  await flow.wake();
  assert.equal(flow.idleChecks.length,name.endsWith('after first probe')?2:1,name);
  assert.deepEqual(flow.reloadCalls,[],name);
  assert.equal(flow.state.readerStatuses.EPL.dateStatuses[0].saveReceipt.observedAt,at,name);
  if(name==='input after first probe'){
    flow.idle.unattended=true;
    flow.advance(180000);
    await flow.run('alarm');
    assert.deepEqual(flow.reloadCalls,[1],'vetoing a reload must not exhaust document recovery');
  }
}
{
  const flow=await execute([renderedBoard('UCL')],peerOptions);
  Object.assign(flow.idle,{unattended:false,canRenewBackground:false,protectedReason:'RECENT'});
  flow.advance(105000);
  await flow.wake();
  flow.advance(74999);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[],'a selected tab with recent input must not renew early');
  const count=flow.uploads.length;
  Object.assign(flow.idle,{unattended:true,protectedReason:undefined});
  flow.advance(1);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[1],'a selected, verified idle UCL tab can renew on expiry');
  assert.equal(flow.reloadOptions[0].bypassCache,true);
  assert.equal(flow.uploads.length,count);
  assert.equal(flow.state.readerStatuses.UCL.diagnosticCode,'stale-soccer-source-update');
  assert.equal(flow.diagnosticReports.at(-1).leagues.UCL.sourceRecovery,'REQUESTED');
}
{
  const pages=[renderedBoard('EPL')];
  const flow=await execute(pages,renewalOptions);
  flow.advance(181000);
  pages[0]=renderedBoard('EPL',now,now+175000);
  await flow.run('alarm');
  assert.deepEqual(flow.uploads.map(payload=>payload.periodsCovered),[['FT','HT'],['HT']]);
  assert.equal(flow.uploads.at(-1).pageActivityAt,new Date(now+175000).toISOString());
  assert.equal(flow.state.readerStatuses.EPL.diagnosticCode,'stale-soccer-source-update');
  assert.deepEqual(flow.reloadCalls,[1],'a recent HT render must not strand an expired FT');
}
for(const [name,configure] of [
  ['background in use',flow=>{flow.idle.canRenewBackground=false;flow.idle.unattended=false;}],
  ['selected in use',flow=>{flow.tabs[0].active=true;flow.idle.unattended=false;flow.idle.canRenewBackground=false;}],
  ['obsolete content',flow=>{flow.idle.readerVersion='2.1.87';}],
  ['navigation',flow=>flow.replaceDocument(1)],
  ['new missing source',flow=>flow.partial.add(1)],
  ['user switched tabs',flow=>{flow.idle.onCheck=()=>{flow.tabs[0].active=true;};}],
  ['URL changed',flow=>{flow.idle.onCheck=()=>{flow.tabs[0].url+='?page=changed';};}],
  ['document changed',flow=>{flow.idle.onCheck=()=>flow.replaceDocument(1);}],
  ['disabled',flow=>{flow.state.autoEnabled=false;}],
  ['old receipt',flow=>{flow.advance(30*60000);}],
  ['lost receipt',flow=>{for(const key of Object.keys(flow.session))delete flow.session[key];}],
]){
  const flow=await execute([renderedBoard('EPL')],renewalOptions);
  assert.equal(flow.state.readerStatuses.EPL.ok,true,name);
  configure(flow);
  flow.advance(180000);
  await flow.run('alarm');
  if(flow.idle.onCheck)assert.ok(flow.idleChecks.length,name+' race was exercised');
  if(name.endsWith('in use'))assert.equal(flow.diagnosticReports.at(-1).leagues.EPL.sourceRecovery,'PROTECTED');
  assert.deepEqual(flow.reloadCalls,[],name+' must veto automatic reload');
  assert.equal(flow.uploads.length,1,name+' must not cause a stale upload');
}
for (const reason of ['RECENT','FIELD','EDITED','FRAME','DIALOG','BUSY','private-value']) {
  const flow=await execute([renderedBoard('EPL')],renewalOptions);
  Object.assign(flow.idle,{unattended:false,canRenewBackground:false,protectedReason:reason});
  flow.advance(180000);
  await flow.run('alarm');
  assert.equal(flow.diagnosticReports.at(-1).leagues.EPL.sourceRecovery,reason==='private-value'?'PROTECTED':'PROTECTED_'+reason);
  assert.doesNotMatch(JSON.stringify(flow.diagnosticReports),/private-value/);
  assert.deepEqual(flow.reloadCalls,[]);
  assert.equal(flow.uploads.length,1);
}
for(const failure of [{failPeriod:'FT'},{invalidAck:true}]){
  const flow=await execute([renderedBoard('EPL')],{...renewalOptions,...failure});
  assert.equal(flow.state.readerStatuses.EPL.ok,false);
  flow.advance(180000);
  await flow.run('alarm');
  assert.deepEqual(flow.reloadCalls,[],'a failed or unconfirmed POST cannot authorize reload');
}
{
  const pages=[ft,null];
  const flow=await execute(pages,renewalOptions);
  assert.equal(flow.state.readerStatuses.EPL.ok,true);
  flow.advance(120000);
  pages[1]=changed;
  await flow.run('alarm');
  assert.equal(flow.state.readerStatuses.EPL.diagnosticCode,'conflicting-duplicate-tabs');
  assert.deepEqual(flow.reloadCalls,[],'an earlier receipt cannot authorize a disputed price');
  assert.equal(flow.uploads.length,1);
}
console.log('PASS soccer worker automatic source renewal: session receipts, idle/identity checks, original expiry, partial FT/HT and genuine reload');

// A silent page contributes no candidate rows. Exercise the worker through
// normal scans and Chrome events, including the case where the first reload
// never starts its new content listener. Never invent a quote for a retry.
const watchOptions={...renewalOptions,withNavigation:true};
async function poll(flow,ms){
  flow.advance(ms);
  await flow.run('alarm');
}
function checkSilentReport(flow,leagues,expected){
  const report=flow.diagnosticReports.at(-1);
  for(const rows of [report.leagues,sanitizeDiagnosticReport(report).leagues]){
    assert.equal(rows.NBA.recoveryLeague,undefined,'a soccer watch cannot attribute the missing board to NBA');
    for(const league of ['EPL','UCL']){
      const row=rows[league];
      if(!leagues.includes(league)){
        assert.equal(row.recoveryLeague,undefined,'a missing league without a verified source is not a recovery');
        assert.equal(row.sourceRecovery,undefined);
        continue;
      }
      assert.deepEqual([row.state,row.recoveryLeague,row.sourceRecovery,row.rawGameCount,row.marketCount],
        ['disconnected',league,expected,0,0]);
      assert.deepEqual(row.boards,[]);
    }
  }
}
for(const leagues of [['EPL'],['UCL'],['EPL','UCL']]){
  const boards=source=>leagues.map(league=>renderedBoard(league,source));
  for(const path of ['original','replacement']){
    const label=leagues.join('+')+' '+path;
    const pages=[boards(now)];
    const flow=await execute(pages,watchOptions);
    assert.deepEqual(flow.uploads.map(body=>body.league).sort(),leagues,label);
    if(path==='replacement'){
      flow.advance(105000);
      await flow.wake();
      assert.deepEqual(flow.reloadCalls,[1],label+' verified first renewal');
      flow.advance(2000);
      await flow.commit(1);
    }
    const initial=flow.reloadCalls.length;
    const posts=flow.uploads.length;
    const receipts=plain(flow.state.lastSuccessfulSyncAts);
    flow.silent.add(1);
    await poll(flow,initial?30000:106000);
    checkSilentReport(flow,leagues,'WAITING');
    await poll(flow,89999);
    assert.equal(flow.reloadCalls.length,initial,label+' must wait for a second separated miss');
    await poll(flow,1001);
    assert.equal(flow.reloadCalls.length,initial+1,label+' one document-scoped reload');
    checkSilentReport(flow,leagues,initial?'RETRY_REQUESTED':'REQUESTED');
    assert.equal(flow.reloadOptions.at(-1).bypassCache,true);
    assert.deepEqual(flow.pings.at(-1),{tabId:1,target:{documentId:'fixture-top-1'+(initial?'-new1':'')}},label+' final ping');
    assert.equal(flow.pings.length,1,label+' no double ping or per-league duplication');
    assert.equal(flow.uploads.length,posts,label+' silence must not upload a price');
    assert.deepEqual(plain(flow.state.lastSuccessfulSyncAts),receipts,label+' no ACK clock renewal');
    assert.doesNotMatch(JSON.stringify(flow.session),/fixture-top-|tai888\.in/);
    assert.doesNotMatch(JSON.stringify(flow.diagnosticReports),/fixture-top-|tai888\.in/);
    if(initial){
      // The retry really navigated, but there is still no fresh receipt.
      // Neither the new document ID nor elapsed cooldown re-arms it.
      flow.advance(2000);
      await flow.commit(1);
      for(const delay of [30000,91000,91000])await poll(flow,delay);
      assert.deepEqual(flow.reloadCalls,[1,1],label+' must not enter a reload loop');
      assert.equal(flow.uploads.length,posts);
      assert.deepEqual(plain(flow.state.lastSuccessfulSyncAts),receipts);
    }else{
      flow.advance(2000);
      await flow.commit(1);
    }
    flow.silent.clear();
    const refreshed=flow.advance(1000);
    pages[0]=boards(Date.parse(refreshed));
    await flow.run('tab-loaded');
    assert.equal(flow.uploads.length,posts+leagues.length,label+' fresh upload for every covered league');
    for(const league of leagues){
      const status=flow.state.readerStatuses[league];
      assert.equal(status.ok,true,label);
      assert.equal(status.dateStatuses[0].saveReceipt.observedAt,refreshed,label);
      const row=flow.diagnosticReports.at(-1).leagues[league];
      assert.deepEqual([row.state,row.rawGameCount,row.marketCount],['synced',1,4]);
      assert.equal(row.recoveryLeague,undefined);
      assert.equal(row.sourceRecovery,undefined);
    }
    await poll(flow,105000);
    assert.equal(flow.reloadCalls.length,initial+2,label+' only the verified new document can renew again');
  }
}

// Two different football tabs can share the same hashed URL. Recovery must
// follow the precise tab, and a UCL save cannot clear the EPL watch.
{
  const pages=[renderedBoard('EPL'),renderedBoard('UCL')];
  const flow=await execute(pages,{...watchOptions,extraFrames:()=>[]});
  flow.advance(105000);
  await flow.wake();
  assert.deepEqual(flow.reloadCalls,[1,2]);
  flow.advance(2000);
  await flow.commit(1);
  await flow.commit(2);
  flow.silent.add(1);
  flow.silent.add(2);
  await poll(flow,30000);
  flow.silent.delete(2);
  const fresh=flow.advance(60000);
  pages[1]=renderedBoard('UCL',Date.parse(fresh));
  await flow.run('tab-loaded');
  assert.equal(flow.state.readerStatuses.UCL.ok,true);
  assert.equal(flow.state.readerStatuses.EPL.ok,false);
  await poll(flow,31000);
  assert.deepEqual(flow.reloadCalls,[1,2,1]);
  assert.deepEqual(flow.pings,[{tabId:1,target:{documentId:'fixture-top-1-new1'}}]);
  assert.equal(flow.state.readerStatuses.UCL.dateStatuses[0].saveReceipt.observedAt,fresh);
}

for(const [name,override,intervene] of [
  ['redirect',{transitionQualifiers:['server_redirect']}],
  ['different URL',{url:'https://www.tai888.in/newapp/#/different'}],
  ['new navigation',{transitionType:'link'}],
  ['other tab',{tabId:22}],
  ['subframe',{frameId:2}],
  ['no commit',null],
  ['activation',{},flow=>flow.activate(1)],
  ['same-document navigation',{},flow=>flow.history(1)],
  ['changed document',{},flow=>flow.replaceDocument(1)],
  ['switch away and back',{},flow=>{flow.tabs[0].lastAccessed++;}],
  ['window changed',{},flow=>{flow.tabs[0].windowId++;}],
  ['selected tab',{},flow=>{flow.tabs[0].active=true;}],
  ['new source child',{},flow=>{flow.partial.add(1);}],
  ['frozen',{},flow=>{flow.tabs[0].frozen=true;}],
  ['pending navigation',{},flow=>{flow.tabs[0].pendingUrl='https://www.tai888.in/newapp/#/moved';}],
  ['late response',{},flow=>{flow.respondToPing.add(1);}],
  ['auto disabled',{},flow=>{flow.state.autoEnabled=false;}],
  ['expired watch',{},flow=>{flow.advance(240000);}],
]){
  const flow=await execute([renderedBoard('EPL')],watchOptions);
  flow.advance(105000);
  await flow.wake();
  assert.deepEqual(flow.reloadCalls,[1],name);
  const posts=flow.uploads.length;
  flow.advance(2000);
  if(override)await flow.commit(1,override);
  else flow.replaceDocument(1);
  flow.silent.add(1);
  await poll(flow,30000);
  await intervene?.(flow);
  await poll(flow,91000);
  assert.deepEqual(flow.reloadCalls,[1],name+' must veto the retry');
  assert.equal(flow.uploads.length,posts,name);
  if(name==='late response')assert.equal(flow.pings.length,1,'a revived content listener cancels the retry');
}

for(const [name,options,intervene] of [
  ['invalid receipt',{invalidAck:true}],
  ['failed POST',{failPeriod:'FT'}],
  ['no positive idle consent',{initialIdle:{canRenewBackground:false,unattended:false}}],
  ['mixed sport',{sections:[{league:'NBA',label:'聯盟：NBA',accepted:true}]}],
  ['initially selected',{background:false}],
  ['missing receipt',{},flow=>{for(const k of Object.keys(flow.session))delete flow.session[k];}],
  ['another document',{},flow=>flow.replaceDocument(1)],
  ['regained contact',{},flow=>{flow.respondToPing.add(1);}],
  ['activation after ACK',{},flow=>flow.activate(1)],
  ['UCL peer now owns the live board',{},(flow,pages)=>{pages[1]=renderedBoard('UCL',now+106000);}],
]){
  const pages=[renderedBoard('UCL'),null];
  const flow=await execute(pages,{...watchOptions,...options});
  flow.silent.add(1);
  await poll(flow,106000);
  await intervene?.(flow,pages);
  await poll(flow,91000);
  assert.deepEqual(flow.reloadCalls,[],name+' must veto recovery of a silent original');
}
console.log('PASS EPL / UCL / joint soccer document: bounded no-reply recovery, navigation and idle guards, no receipt replay');

// Exact shape returned by tai888-content.js when the displayed football
// rows disappear. The Chromium fixture checks the same content contract.
function emptyReply(type) {
  return {ok:true,...(type==='TAI888_READER_RECOVER'?{reattached:false}:{}),capture:{
    version:'TAI888-MULTI-LEAGUE-CAPTURE-v2.2.0',readerVersion:version,seenCaptureVersion:'READER-SEEN-CAPTURE-v1',
    captures:[],sectionDiagnostics:[],soccerLayouts:[],
    frameEvidence:{rowModule:true,tableModule:true,cardModule:true,recordCount:0,physicalGroups:0,geometryGroups:0},
  }};
}
for(const leagues of [['EPL'],['UCL'],['EPL','UCL']]) {
  const pages=[leagues.map(l=>renderedBoard(l)),null,null,null,null,null,null];
  const flow=await execute(pages,{...watchOptions,extraFrames:()=>[]});
  const savedTimes=plain(flow.state.lastSuccessfulSyncAts);
  const posts=flow.uploads.length;
  for(const tab of flow.tabs)flow.captureReplies.set(tab.id,emptyReply);
  for(const [delay,code] of [[30000,'WAITING'],[30000,'WAITING'],[59999,'WAITING'],[1,'REQUESTED']]) {
    await poll(flow,delay);
    const report=flow.diagnosticReports.at(-1);
    assert.deepEqual([report.tabCount,report.frameScan.replied,report.silentTabCount],[7,7,0]);
    for(const result of [report,sanitizeDiagnosticReport(report)])for(const league of ['EPL','UCL']){
      const row=result.leagues[league];
      assert.equal(row.state,'missing');
      assert.equal(row.sourceRecovery,leagues.includes(league)?code:undefined);
      assert.equal(row.recoveryLeague,leagues.includes(league)?league:undefined);
      assert.equal(row.rawGameCount+row.marketCount,0);
    }
    assert.deepEqual(flow.reloadCalls,code==='REQUESTED'?[1]:[]);
    assert.deepEqual(flow.observerChecks,[{tabId:1,target:{documentId:'fixture-top-1'}}]);
    assert.deepEqual(flow.pings,[],'an empty but responsive listener is not a silent source');
    assert.equal(flow.uploads.length,posts);
    assert.deepEqual(plain(flow.state.lastSuccessfulSyncAts),savedTimes);
    assert.match(flow.state.readerStatuses[leagues[0]].message,/盤面空白/);
  }
  assert.equal(flow.reloadOptions.at(-1).bypassCache,true);
  flow.advance(2000);
  await flow.commit(1);
  for(const delay of [30000,91000,91000])await poll(flow,delay);
  assert.deepEqual(flow.reloadCalls,[1],'an empty replacement cannot reload without its own receipt');
  assert.equal(flow.uploads.length,posts);
  assert.deepEqual(plain(flow.state.lastSuccessfulSyncAts),savedTimes);
  assert.doesNotMatch(JSON.stringify(flow.session)+JSON.stringify(flow.diagnosticReports),/fixture-top-|tai888\.in/);
  const fresh=flow.advance(1000);
  flow.captureReplies.delete(1);
  pages[0]=leagues.map(l=>renderedBoard(l,Date.parse(fresh)));
  await flow.run('tab-loaded');
  for(const league of leagues){
    const status=flow.state.readerStatuses[league];
    assert.equal(status.ok,true);
    assert.equal(status.dateStatuses[0].saveReceipt.observedAt,fresh);
    assert.equal(status.sourceRecovery,undefined);
  }
}

// A normal scheduled renewal that lands on an empty document cannot renew
// the new document again based on the old receipt.
{
  const flow=await execute([renderedBoard('UCL')],watchOptions);
  flow.advance(105000);
  await flow.wake();
  flow.advance(2000);
  await flow.commit(1);
  flow.captureReplies.set(1,emptyReply);
  for(const delay of [30000,91000,91000])await poll(flow,delay);
  assert.deepEqual(flow.reloadCalls,[1]);
  assert.deepEqual(flow.observerChecks,[]);
}

// A one-scan gap needs no reload. Only a new, verified upload can end it.
{
  const pages=[renderedBoard('EPL')];
  const flow=await execute(pages,watchOptions);
  flow.captureReplies.set(1,emptyReply);
  await poll(flow,30000);
  flow.captureReplies.delete(1);
  pages[0]=renderedBoard('EPL',now+60000);
  await poll(flow,30000);
  assert.equal(flow.state.readerStatuses.EPL.dateStatuses[0].saveReceipt.observedAt,new Date(now+60000).toISOString());
  assert.deepEqual(flow.reloadCalls,[]);
  assert.equal(flow.observerChecks.length,1);
}
for(const [name,change] of [
  ['selector module missing',data=>{data.frameEvidence.rowModule=false;}],
  ['incomplete scan',data=>{delete data.soccerLayouts;}],
  ['heading only',data=>data.sectionDiagnostics.push({league:'EPL',label:'聯盟：英格蘭超級聯賽',accepted:true})],
  ['unrecognised row',data=>{data.frameEvidence.recordCount=1;}],
  ['table',data=>{data.frameEvidence.physicalGroups=1;}],
  ['geometry',data=>{data.frameEvidence.geometryGroups=1;}],
  ['partial source',data=>data.captures.push({...ft,tables:[]})],
  ['unknown layout',data=>data.soccerLayouts.push({})],
]) {
  const flow=await execute([renderedBoard('EPL')],watchOptions);
  flow.captureReplies.set(1,type=>{const response=emptyReply(type);change(response.capture);return response;});
  await poll(flow,30000);
  await poll(flow,91000);
  assert.deepEqual(flow.observerChecks,[],name);
  assert.deepEqual(flow.reloadCalls,[],name);
}
for(const [name,options,intervene] of [
  ['unknown receipt',{invalidAck:true}],
  ['selected document',{background:false}],
  ['activated',{},flow=>flow.activate(1)],
  ['foreground',{},flow=>{flow.tabs[0].active=true;}],
  ['document changed',{},flow=>flow.replaceDocument(1)],
  ['history changed',{},flow=>flow.history(1)],
  ['different url',{},flow=>{flow.tabs[0].url+='-different';}],
  ['missing child',{},flow=>{flow.partial.add(1);}],
  ['peer elected',{},(_,pages)=>{pages[1]=renderedBoard('EPL',now+120000);}],
  ['user editing',{},flow=>{flow.idle.canRenewBackground=false;}],
  ['auto disabled',{},flow=>{flow.state.autoEnabled=false;}],
  ['expired',{},flow=>flow.advance(240000)],
  ['late activity',{},flow=>{let n=0;flow.idle.onCheck=()=>{if(++n===2)flow.idle.canRenewBackground=false;};}],
  ['late data',{},flow=>{
    let n=0;
    flow.captureReplies.set(1,type=>{
      const reply=emptyReply(type);
      if(++n===2)reply.capture.captures.push(renderedBoard('UCL',now+120000));
      return reply;
    });
  }],
  ['observer could not confirm',{}],
]) {
  const pages=[renderedBoard('EPL'),null];
  const flow=await execute(pages,{...watchOptions,extraFrames:()=>[],...options});
  flow.captureReplies.set(1,type=>type==='TAI888_READER_RECOVER'&&name==='observer could not confirm'?null:emptyReply(type));
  await poll(flow,30000);
  await intervene?.(flow,pages);
  await poll(flow,91000);
  assert.deepEqual(flow.reloadCalls,[],name+' must block a blank-page reload');
  if(options.invalidAck||options.background===false)assert.deepEqual(flow.observerChecks,[],name);
  if(name==='late activity')assert.equal(flow.session['soccerDocumentRecoveryV1:1'].attempted,false);
}
console.log('PASS seven responsive tabs: verified empty football document, observer recovery, guards, receipts and no reload loop');
// A fresh, independent date must never overwrite a stale page's recovery
// reason. Both tab orders must describe the same single stale document.
for (const league of ['EPL','UCL']) for (const staleFirst of [true,false]) {
  const otherDay=stamp=>{
    const page=renderedBoard(league,stamp);
    return {...page,tables:page.tables.map(t=>({...t,rows:t.rows.map(r=>({...r,
      cells:[cell(['10-20','22:00']),...r.cells.slice(1)]}))})),
      soccerScopeTimes:page.soccerScopeTimes.map(s=>({...s,day:'10-20'}))};
  };
  const pages=[renderedBoard(league),otherDay(now)];
  if(!staleFirst)pages.reverse();
  const flow=await execute(pages,{...watchOptions,extraFrames:()=>[]});
  pages[staleFirst?1:0]=otherDay(now+170000);
  await poll(flow,180000);
  assert.deepEqual(flow.reloadCalls,[staleFirst?1:2]);
  const report=flow.diagnosticReports.at(-1);
  for(const result of [report,sanitizeDiagnosticReport(report)]){
    const row=result.leagues[league];
    assert.equal(row.errorCode,'stale-soccer-source-update');
    assert.equal(row.sourceRecovery,'REQUESTED',league+' never let fresh tab override stale recovery');
  }
  assert.equal(flow.state.readerStatuses[league].sourceRecovery,'REQUESTED');
  assert.equal(flow.uploads.at(-1).boardDate,'2026-10-20');
}
console.log('PASS one expired soccer date and one fresh date in both tab orders report the same recovery');
