import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { soccerTeamLabel } from '../lib/soccer/team-labels.js';
import { soccerRecoveryMessage } from '../lib/soccer/reader-recovery-message.js';
import { readerArtifactNames } from '../lib/reader-artifact-names.js';

const manifest=JSON.parse(fs.readFileSync(new URL('../reader/manifest.json',import.meta.url),'utf8'));
const downloadHref=`/downloads/${readerArtifactNames(manifest).archiveName}`;
const escapePattern=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

const now=Date.parse('2026-10-19T00:00:00Z'),date='2026-10-19',league='EPL';
class Clock extends Date{constructor(...args){super(...(args.length?args:[now]));}static now(){return now;}}
const source=fs.readFileSync('app/soccer/reader-panel.js','utf8').replace(/^import .*?;\n/gm,'').replace(/export default function/g,'function').replace(/export function/g,'function');
const {code}=await transform(source,{filename:'soccer-reader-period-ui.jsx',jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}}});
const plain=value=>JSON.parse(JSON.stringify(value));
const inspect=vm.createContext({React,soccerRecoveryMessage,Date:Clock});vm.runInContext(code,inspect);
const freshAt=offset=>new Date(now+offset).toISOString();
const sources=[{period:'FT',observedAt:freshAt(-180001)},{period:'HT',observedAt:freshAt(-60000)},{period:'UNKNOWN',sourceObservedAt:freshAt(-1000)}];
const original=structuredClone(sources),periods=plain(inspect.soccerReaderPeriods({sourceObservations:sources},now));
assert.deepEqual(periods.map(item=>[item.period,item.label,item.fresh]),[['FT','全場',false],['HT','上半場',true],['UNKNOWN','期間待確認',true]]);
assert.deepEqual(sources,original,'freshness presentation cannot mutate stored receipt evidence');
for(const [offset,expected]of[[-179999,true],[-180000,false],[-180001,false],[0,true],[1,false],[5000,false],[5001,false],[3600000,false]])assert.equal(inspect.soccerReaderPeriods({sourceObservations:[{period:'FT',observedAt:freshAt(offset)}]},now)[0].fresh,expected);
assert.equal(inspect.soccerReaderPeriods({sourceObservations:[{period:'FT',observedAt:'unparseable'}]},now)[0].fresh,false);
assert.deepEqual(plain(inspect.soccerReaderPeriods({sourceObservations:[null,undefined,0,'bad',{period:'HT',observedAt:freshAt(-1)}]},now)).map(item=>item.period),['HT'],'malformed optional observations cannot crash the page or pose as valid receipts');
for(const value of [null,undefined,{},'bad'])assert.deepEqual(plain(inspect.soccerReaderPeriods({sourceObservations:value},now)),[]);

const market=(period,overWater)=>({period,kind:'TOTAL',unit:'GOALS',line:'3+25',overWater,underWater:.9});
const game={league,boardDate:date,boardTime:'22:00',homeRaw:'白禮頓[主]',awayRaw:'水晶宮',homeCode:'BHA',awayCode:'CRY',officialGameId:'soccer:epl:1',matchStatus:'MATCHED',prestart:true,marketStatus:'open',markets:[market('FT',.84),market('HT',.92)]};
const body={ok:true,league:'epl',date,contentHash:'a'.repeat(64),isPeriodAggregate:true,observedAt:freshAt(-180001),sourceObservations:sources.slice(0,2),periodsCovered:['FT','HT'],games:[game],executable:false};
function harness(){
  const state=[],effects=[],refs=[],events=[];let index=0,refIndex=0,response=body;
  const ctx=vm.createContext({React,soccerTeamLabel,soccerRecoveryMessage,Date:Clock,URLSearchParams,AbortController,setTimeout,clearTimeout,
    window:{dispatchEvent:event=>events.push(event)},CustomEvent:class{constructor(type,options){this.type=type;this.detail=options.detail;}},
    useState:initial=>{const slot=index++;if(!(slot in state))state[slot]=initial;return[state[slot],value=>{state[slot]=typeof value==='function'?value(state[slot]):value;}];},
    useRef:value=>refs[refIndex++]||(refs[refIndex-1]={current:value}),useEffect:fn=>effects.push(fn),fetch:async()=>{if(response instanceof Error)throw response;return Response.json(response);}});
  vm.runInContext(code,ctx);
  function render(props={league,date}){index=0;refIndex=0;effects.length=0;return ctx.SoccerReaderPanel(props);}
  return{state,events,render,async load(value,props={league,date}){response=value;render(props);const cleanup=effects.at(-1)();await new Promise(resolve=>setImmediate(resolve));return cleanup;}};
}
const ui=harness();
let markup=renderToStaticMarkup(ui.render());assert.match(markup,/正在核對.*原盤保存狀態/);assert.doesNotMatch(markup,/白禮頓|0\.84/);
const cleanup=await ui.load(body);markup=renderToStaticMarkup(ui.render());cleanup();
assert.equal(ui.events.length,0,'an initial unknown fingerprint does not invent a previous price');
await ui.load({...body,revision:'new-heartbeat',observedAt:freshAt(-1)});assert.equal(ui.events.length,0,'same-price verification heartbeats do not invalidate research');
await ui.load({...body,contentHash:'b'.repeat(64)});assert.equal(ui.events.length,1);
assert.equal(ui.events[0].type,'soccer:reader-content-changed');assert.deepEqual(JSON.parse(JSON.stringify(ui.events[0].detail)),{league:'epl',date,contentHash:'b'.repeat(64)});
await ui.load({...body,league:'ucl',contentHash:'c'.repeat(64)});assert.equal(ui.events.length,1,'unvalidated wrong-scope responses cannot dispatch invalidation');
await ui.load({...body,date:'2026-10-20',games:[]},{league,date:'2026-10-20'});assert.equal(ui.events.length,1,'changing scopes does not compare another date fingerprint');
await ui.load({...body,contentHash:'b'.repeat(64)});await ui.load(body);
assert.equal(ui.events.length,2,'a later real content change emits exactly one scoped notification');
markup=renderToStaticMarkup(ui.render());
const readerDetails=markup.indexOf('<details class="soccerDetails soccerReaderDetails">');
assert.ok(readerDetails>0,'raw board and maintenance tools start collapsed');
assert.ok(markup.indexOf('按期間分開保存')<readerDetails,'source status stays visible without opening raw prices');
assert.ok(markup.indexOf('class="soccerQuoteGame"')>readerDetails,'raw quotes remain available inside the disclosure');
assert.match(markup,/全場 2026-10-19 07:56:59（3 分 0 秒前）｜待更新/);
assert.match(markup,/上半場 2026-10-19 07:59:00（1 分 0 秒前）<\/p>/,'a fresh HT source is not called stale because the FT aggregate timestamp is older');
assert.match(markup,/按期間分開保存/);assert.match(markup,/白禮頓（主）對 水晶宮（客）/);assert.match(markup,/大 0\.84/);assert.match(markup,/大 0\.92/);assert.match(markup,/來源賽程初步配對，完整性待核對/);
const scheduled={id:game.officialGameId,league:'epl',date,home:{name:'Brighton'},away:{name:'Arsenal'}};
const derbyBody={...body,games:[{...game,awayRaw:'阿仙奴'}]};
await ui.load(derbyBody);
assert.match(renderToStaticMarkup(ui.render({league,date,scheduleGames:[scheduled]})),/白禮頓（主）對 阿仙奴（兵工廠）（客）/);
assert.match(renderToStaticMarkup(ui.render({league,date,scheduleGames:[{...scheduled,date:'2026-10-18'}]})),/白禮頓（主）對 阿仙奴（客）/);
await ui.load(body);
assert.doesNotMatch(markup,/原盤已逾期，請重新同步|undefined|NaN|已通過正式驗收|可直接下注/);
assert.match(markup,new RegExp(`下載 Reader ${escapePattern(manifest.version)} 足球版`));assert.match(markup,new RegExp(`href="${escapePattern(downloadHref)}"`));
const closed={...body,games:[{...game,marketStatus:'locked',markets:[],periodStates:{FT:'locked',HT:'locked'}}]};
await ui.load(closed);markup=renderToStaticMarkup(ui.render());
assert.match(markup,/沒有開放盤口|目前無開放原盤|目前無開放盤口/,'a saved identity-backed all-locked board is distinguishable from waiting for Reader');
assert.match(markup,/白禮頓/,'all-locked evidence keeps its dated match identity');assert.doesNotMatch(markup,/等待 Reader|大 0\.84|大 0\.92/);
const empty={...body,games:[]};await ui.load(empty);markup=renderToStaticMarkup(ui.render());assert.match(markup,/沒有開放盤口|目前無開放原盤|目前無開放盤口/);assert.doesNotMatch(markup,/等待 Reader/);
const waiting={ok:true,league:'epl',date,status:'WAITING_READER',games:[],executable:false};await ui.load(waiting);markup=renderToStaticMarkup(ui.render());assert.match(markup,/等待 Reader/);assert.doesNotMatch(markup,/沒有開放盤口/,'missing Reader evidence must not become a no-market claim');
const firstArrival=harness();await firstArrival.load(waiting);assert.equal(firstArrival.events.length,0);
await firstArrival.load(body);assert.equal(firstArrival.events.length,1,'a first original price arriving after a known missing board revokes the no-quote analysis immediately');
assert.deepEqual(plain(firstArrival.events[0].detail),{league:'epl',date,contentHash:body.contentHash});
await firstArrival.load({...body,observedAt:freshAt(-1)});assert.equal(firstArrival.events.length,1,'unchanged heartbeats do not repeatedly revoke current research');
const legacy={...body,isPeriodAggregate:false,sourceObservations:[],observedAt:freshAt(3600000),games:[game]};await ui.load(legacy);markup=renderToStaticMarkup(ui.render());assert.match(markup,/原盤已逾期|待更新/,'a far-future legacy timestamp cannot be called fresh');
await ui.load({...body,periodBindingDiagnostics:{blockerCounts:{SOURCE_DEVICE_MISMATCH:6,GAME_NOT_MATCHED:2,UNTRUSTED_REASON:1}}});markup=renderToStaticMarkup(ui.render());
assert.match(markup,/6 筆：來源裝置與既有期間設定不符/);assert.match(markup,/2 筆：場次尚未與官方賽程配對/);assert.doesNotMatch(markup,/UNTRUSTED_REASON/);
assert.deepEqual(plain(inspect.soccerReaderPeriodBindingMessages({blockerCounts:{SOURCE_PAGE_MISMATCH:6}})),['6 筆：盤口來源頁面與已確認的讀盤入口不符。'],'a rejected source page must not be reported as a receipt timestamp failure');
assert.deepEqual(plain(inspect.soccerReaderPeriodBindingMessages({blockerCounts:JSON.parse('{"toString":1,"__proto__":1,"SOURCE_DEVICE_MISMATCH":-1}')})),[],'only own reason codes with positive integer counts are displayed');
await ui.load({...body,sourceObservations:[null,...sources]});assert.doesNotThrow(()=>renderToStaticMarkup(ui.render()));
await ui.load({...body,league:'ucl'});markup=renderToStaticMarkup(ui.render());assert.match(markup,/原盤更新失敗.*身分核對未通過/,'wrong-league API results cannot silently replace the current board');
assert.ok(markup.indexOf('原盤更新失敗')<markup.indexOf('<details'),'a collapsed raw board must not conceal a failed synchronization');
const otherDate={league,date:'2026-10-20'};markup=renderToStaticMarkup(ui.render(otherDate));assert.doesNotMatch(markup,/白禮頓|大 0\.84/,'changing date cannot display the previous date as its current board');
await ui.load({...body,date:'2026-10-19'},otherDate);markup=renderToStaticMarkup(ui.render(otherDate));assert.match(markup,/原盤更新失敗/);assert.doesNotMatch(markup,/白禮頓|大 0\.84/);
console.log('PASS shipped soccer Reader UI: independent FT/HT freshness, clock bounds, safe optional receipts, identity-backed locked boards vs missing capture, raw prices, actual download link and league/date isolation');

const futureGame = { ...scheduled, status: 'scheduled' };
const withSchedule = game => renderToStaticMarkup(ui.render({league,date,scheduleGames:[game]}));
await ui.load({...body, sourceObservations:sources.slice(0,1)});
assert.match(withSchedule(futureGame),/尚未收到新水位.*立即同步.*修復讀取/);
assert.doesNotMatch(withSchedule({...futureGame, status:'final'}),/尚未收到新水位/);
await ui.load(body);
assert.doesNotMatch(withSchedule(futureGame),/尚未收到新水位/);

// Two different source heads may contain FT, but only one is current. A
// server resolution applies to the specific goal quote, never its moneyline.
const receipt=(period,offset,id)=>({period,observationId:id.repeat(64),observedAt:freshAt(offset),
  firstFetchedAt:freshAt(-86400000),receivedAt:freshAt(offset+10),persistedAt:freshAt(offset+20)});
const full=receipt('FT',-70000,'a'),half=receipt('HT',-180000,'b'),bound=receipt('UNKNOWN',-5000,'c');
const priced=(source,water)=>({...market(source.period,water),serverObservation:source,periodEvidence:{period:source.period,status:'EXPLICIT'}});
const confirmed={...priced(bound,.97),period:'FT',periodEvidence:{period:'UNKNOWN',status:'UNKNOWN'},
  periodResolution:{originalPeriod:'UNKNOWN',resolvedPeriod:'FT',gameId:game.officialGameId,league:'epl',date,time:game.boardTime,observation:bound}};
const moneyline={period:'UNKNOWN',kind:'MONEYLINE',unit:'GOALS',homeWater:1.6,awayWater:3.2,drawWater:2.1,serverObservation:bound};
const mixed={...body,sourceObservations:[full,half,bound],games:[{...game,markets:[priced(full,.84),priced(half,.92),confirmed,
  {...confirmed,line:'2.5',overWater:.98},moneyline]}]};
const archived='歷史與待核對盤口（非現盤）',active=html=>html.split(archived)[0];
await ui.load(mixed);markup=withSchedule(futureGame);
assert.match(active(markup),/賽前讓球與大小 2 筆.*另存 3 筆/);
assert.match(active(markup),/全場（已核對） 2026-10-19 07:59:55（5 秒前）/);
assert.match(active(markup),/大 0\.97.*大 0\.98/,'keep every goal line in one newer bound FT batch');
assert.doesNotMatch(active(markup),/大 0\.84|大 0\.92|主 1\.6/);
assert.match(markup,/已有更新批次.*大 0\.84.*上半場｜待更新.*大 0\.92/);
assert.match(markup,/獨贏原始紀錄.*期間待確認.*主 1\.6/);
const liveRows=(raw,board,at)=>inspect.readerRows(raw,inspect.soccerReaderPeriods(board,at),at,false).current;
assert.equal(liveRows(mixed.games[0],mixed,now+5000).length,2);
const wrongScope={...confirmed,periodResolution:{...confirmed.periodResolution,league:'ucl'}};
assert.equal(liveRows({...game,markets:[wrongScope]},mixed,now).length,0,'a foreign resolution cannot turn an unknown source into FT');
const sameBatch={...bound,period:'FT'};
assert.equal(liveRows({...game,markets:[confirmed,priced(sameBatch,.89)]},{...mixed,sourceObservations:[sameBatch,bound]},now).length,2,
  'one immutable observation can contain both explicit and confirmed FT lines');
assert.equal(liveRows(mixed.games[0],mixed,now+175000).length,0,'a quiet board expires exactly three minutes from the latest period capture');
assert.equal(liveRows({...mixed.games[0],boardTime:'08:00'},mixed,now).length,0,'a cached prestart flag cannot bypass kickoff');
const newFull=receipt('FT',-1000,'f');
assert.equal(liveRows({...mixed.games[0],markets:[confirmed,priced(newFull,.89)]},{...mixed,sourceObservations:[newFull,half,bound]},now)[0].market.overWater,.89);
const newHalf=receipt('HT',-2000,'d'),oldFull=receipt('FT',-86401000,'e');
const dated={...body,sourceObservations:[oldFull,newHalf],games:[{...game,markets:[priced(oldFull,.88),priced(newHalf,.96)]}]};
await ui.load(dated);markup=withSchedule(futureGame);
assert.match(active(markup),/全場 2026-10-18 07:59:59（1 天前）｜待更新/);
assert.match(active(markup),/上半場 2026-10-19 07:59:58（2 秒前）/);
assert.doesNotMatch(active(markup),/大 0\.88/);assert.match(active(markup),/大 0\.96/);
await ui.load(Error('offline'));markup=withSchedule(futureGame);
assert.match(markup,/原盤更新失敗.*offline/);assert.doesNotMatch(active(markup),/大 0\.96/);assert.match(markup,/更新失敗.*大 0\.96/);
for(const invalid of [{serverObservation:null},{serverObservation:full},{periodEvidence:{period:'UNKNOWN'}}]){
  await ui.load({...dated,games:[{...game,markets:[{...priced(newHalf,.96),...invalid}]}]});
  assert.doesNotMatch(active(withSchedule(futureGame)),/大 0\.96/,'missing or mismatched period receipts do not borrow sibling freshness');
}
console.log('PASS Reader quote isolation: Taiwan capture dates, strict expiry, newest bound FT, separate unknown moneyline, stale sibling, failed update and missing receipts');

const sourceClock=(source,kind,scannedAt=freshAt(-500))=>({period:source.period,observationId:source.observationId,
  observedAt:source.observedAt,readerVersion:kind?manifest.version:'2.1.87',scannedAt,sourceUpdateKind:kind});
const scanOnly={...body,sourceObservations:[newFull,newHalf],sourceClocks:[sourceClock(newFull,null),sourceClock(newHalf,undefined)],
  games:[{...game,markets:[priced(newFull,.84),priced(newHalf,.96)]}]};
await ui.load(scanOnly);markup=withSchedule(futureGame);
assert.match(active(markup),/賽前讓球與大小 0 筆.*另存 2 筆/);
assert.match(active(markup),/全場 僅掃描 2026-10-19 07:59:59（0 秒前）｜來源時間未驗證/);
assert.match(active(markup),/舊版 Reader 只記錄掃描時間.*僅供歷史查閱/);
assert.ok(markup.indexOf('舊版 Reader')<markup.indexOf('<details'),'show upgrade help before opening the saved archive');
assert.equal(markup.split(downloadHref).length,2,'one link to the current packaged Reader for legacy boards');
assert.doesNotMatch(active(markup),/大 0\.84|大 0\.96/);
assert.match(markup,/歷史與待核對盤口.*大 0\.84.*大 0\.96/);
await ui.load({...legacy,sourceClocks:[],timeEvidence:'LEGACY_ACQUISITION_UNKNOWN',observedAt:freshAt(-1000)});
assert.match(active(withSchedule(futureGame)),/賽前讓球與大小 0 筆.*僅掃描.*來源時間未驗證.*舊版 Reader/);
const checked={...scanOnly,sourceClocks:[sourceClock(newFull,'DOCUMENT_LOAD'),sourceClock(newHalf,'SOCCER_QUOTE_RENDER')]};
await ui.load(checked);markup=withSchedule(futureGame);
assert.doesNotMatch(markup,/舊版 Reader|來源時間未驗證/);
assert.match(active(markup),/全場 頁面載入 2026-10-19 07:59:59（1 秒前）｜掃描/);
assert.match(active(markup),/上半場 盤口重繪 2026-10-19 07:59:58（2 秒前）｜掃描/);
assert.match(active(markup),/大 0\.84.*大 0\.96/);
for(const readerVersion of ['2.1.88',manifest.version]){
  await ui.load({...dated,sourceObservations:[oldFull],
    sourceClocks:[{...sourceClock(oldFull,'DOCUMENT_LOAD'),readerVersion}],
    games:[{...game,markets:[priced(oldFull,.88)]}]});
  const expired=withSchedule(futureGame);
  assert.ok(active(expired).includes('存檔版本為 Reader '+readerVersion));
  assert.equal(expired.split(downloadHref).length,2);
  assert.equal(active(expired).includes('請升級至'),readerVersion==='2.1.88');
  assert.doesNotMatch(active(expired),/大 0\.88/);
  assert.doesNotMatch(withSchedule({...futureGame,status:'final'}),/尚未收到新水位/);
}
const recentScan={...dated,sourceClocks:[sourceClock(oldFull,'DOCUMENT_LOAD'),sourceClock(newHalf,'SOCCER_QUOTE_RENDER')]};
await ui.load(recentScan);markup=withSchedule(futureGame);
assert.match(active(markup),/全場 頁面載入 2026-10-18.*掃描 2026-10-19.*待更新/);
assert.doesNotMatch(active(markup),/大 0\.88/,'a fresh scan cannot renew an expired source');
assert.match(active(markup),/大 0\.96/);
for(const invalid of [[],[{...checked.sourceClocks[0],period:'HT'}],[{...checked.sourceClocks[0],observationId:newHalf.observationId}],
  [{...checked.sourceClocks[0],observedAt:freshAt(-1001)}],[sourceClock(newFull,'UNKNOWN')],[sourceClock(newFull,'DOCUMENT_LOAD',freshAt(1))],
  [sourceClock(newFull,'DOCUMENT_LOAD',freshAt(-3000))],[checked.sourceClocks[0],checked.sourceClocks[0]]]){
  const uncertain={...checked,sourceClocks:[...invalid,checked.sourceClocks[1]]};
  const rows=liveRows(uncertain.games[0],uncertain,now);
  assert.equal(rows.length,1,'an invalid clock cannot verify a sibling or suppress a separately verified period');
  assert.equal(rows[0].market.period,'HT');
}
console.log('PASS Reader source clocks: scan-only archives and upgrade, explicit source times, separate periods, clock proof scope and rescan expiry');

const recovery=harness(),signals=[];
const onResume=(...scope)=>signals.push(scope),props={league,date,onResume,scheduleGames:[futureGame]};
const expiredReport={readerVersion:manifest.version,receivedAt:freshAt(-500),state:'error',errorCode:'stale-soccer-source-update',
  sourceRecovery:'PROTECTED_FIELD',autoEnabled:true,parsedGameCount:8};
const prior={...dated,sourceObservations:[oldFull],sourceClocks:[{...sourceClock(oldFull,'DOCUMENT_LOAD'),readerVersion:'2.1.89'}],
  games:[{...game,fresh:false,markets:[priced(oldFull,.84)]}],readerReport:expiredReport};
const visible=()=>active(renderToStaticMarkup(recovery.render(props)));
await recovery.load(prior,props);
assert.match(visible(),/英超最近回報 07:59:59.*辨識 8 場.*輸入欄位.*修復讀取/);
assert.doesNotMatch(visible(),/大 0\.84|請升級至|存檔版本為/);
for(const [change,warning] of [[{sourceRecovery:'PROTECTED_RECENT'},/保持閒置/],
  [{sourceRecovery:'REQUESTED'},/已要求重整/],[{sourceRecovery:'PROTECTED_FRAME'},/子畫面/],
  [{sourceRecovery:'PROTECTED',readerVersion:'2.1.89'},/分頁受保護.*請升級至/],
  [{state:'disconnected',errorCode:null},/有分頁未回應/],[{autoEnabled:false},/自動同步已關閉/]]){
  await recovery.load({...prior,readerReport:{...expiredReport,...change}},props);
  assert.match(visible(),warning);
}
for(const receivedAt of [freshAt(-300000),freshAt(1000),'bad']){
  await recovery.load({...prior,readerReport:{...expiredReport,receivedAt}},props);
  assert.doesNotMatch(visible(),/最近回報/);
}
for(const recoveryLeague of ['EPL','UCL']) for(const state of ['missing','disconnected']){
  const report={...expiredReport,state,errorCode:null,recoveryLeague,sourceRecovery:'RETRY_REQUESTED',parsedGameCount:null};
  const text=inspect.reportMessage(report,recoveryLeague,now);
  assert.ok(text.startsWith(recoveryLeague==='EPL'?'英超':'歐冠'));
  assert.match(text,/已要求再次重整，等待新盤/);
  assert.doesNotMatch(text,/已恢復|修復讀取|已同步/);
  assert.doesNotMatch(inspect.reportMessage(report,recoveryLeague==='EPL'?'UCL':'EPL',now),/再次重整/);
  assert.match(inspect.reportMessage({...report,sourceRecovery:'RETRY_EXHAUSTED'},recoveryLeague,now),/自動重試上限.*修復讀取/);
  assert.equal(inspect.reportMessage({...report,receivedAt:freshAt(-300001)},recoveryLeague,now),'');
}
const currentReceipt={...checked,games:[{...checked.games[0],fresh:true,markets:[priced(newFull,.84)]}]};
await recovery.load({...currentReceipt,sourceClocks:scanOnly.sourceClocks},props);
await recovery.load({...currentReceipt,games:[{...currentReceipt.games[0],fresh:false}]},props);
assert.deepEqual(signals,[]);
await recovery.load(currentReceipt,props);
await recovery.load(currentReceipt,props);
assert.deepEqual(signals,[[league,date]],'same-price recovery refreshes the board once');
assert.equal(recovery.events.length,0,'a revalidated unchanged price must not reset analysis');
assert.doesNotMatch(visible(),/最近回報/);
assert.match(visible(),/大 0\.84/);
console.log('PASS scoped Reader repair messages, expiry and one same-price verified board recovery');
