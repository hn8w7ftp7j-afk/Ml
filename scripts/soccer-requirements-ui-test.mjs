import { OpenedSoccerDetails } from './helpers/soccer-opened-details-fixture.mjs';
import { buildSoccerRanking } from '../lib/soccer/ranking.js';
import { loadSoccerShotXgResearchUiForTest } from './helpers/soccer-shot-xg-ui-fixture.mjs';
import { soccerMatchContextObservations } from '../lib/soccer/match-context-observations.js';
import * as soccerReadiness from '../lib/soccer/scoring-readiness.js';
import * as soccerBackgroundClient from '../lib/soccer/background-client.js';
import { soccerQuoteScorePresentation, soccerMarketScorePresentations } from '../lib/soccer/score-presentation.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
const shotXgUi=await loadSoccerShotXgResearchUiForTest(React);
import { loadSoccerMinutesV2CoverageForTest } from './helpers/soccer-minutes-v2-ui-fixture.mjs';

const SoccerMinutesV2Coverage=await loadSoccerMinutesV2CoverageForTest(React);

// Compile the shipped child components in isolated lexical scopes. Rendering
// the parent must execute the real JSX, including legacy/missing-data paths.
const realComponentCode=(await Promise.all([
  ['app/soccer/market-panel.js',['SoccerMarketDirections','SoccerHalfTimeResearch','SoccerProvisionalMarketResearch']],
  ['app/soccer/workload-panel.js',['SoccerWorkloadPanel']],
  ['app/soccer/team-xg-panel.js',['SoccerTeamXgPanel']],
  ['app/soccer/model-development-panel.js',['SoccerModelDevelopmentPanel']],
  ['app/soccer/manual-simulation-panel.js',['SoccerManualSimulation']],
  ['app/soccer/prematch-inputs-panel.js',['SoccerPrematchInputsPanel']],
].map(async([file,exports])=>{
  const source=fs.readFileSync(file,'utf8').replace(/^import .*?;\n/gm,'').replace(/export function/g,'function');
  const compiled=await transform(source,{filename:file.replace(/\.js$/,'.jsx'),jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}}});
  return `Object.assign(globalThis,(()=>{const {useState,useEffect,useRef}=React;${compiled.code};return {${exports.join(',')}};})());`;
}))).join('\n');

const source=fs.readFileSync('app/soccer/analysis-panel.js','utf8');
const raw=source.replace(/^import .*?;\n/gm,'').replace(/export default function/g,'function').replace(/export function/g,'function');
const {code}=await transform(raw,{filename:'soccer-requirements-ui.jsx',jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}}});
const games=Array.from({length:8},(_,i)=>({id:`soccer:epl:${i+1}`,sourceId:String(i+1),league:'epl',date:'2026-10-20',startTime:'2099-10-20T13:00:00Z',status:'scheduled',home:{name:'Home'},away:{name:'Away'}}));
const receiptAt=Date.now();
const current={analysisStatus:'COMPLETED',selectionResult:'RESEARCH_SHADOW',publishedCurrent:true,qaFlag:'WARN',revision:'requirements-current',analysisRunId:'requirements-run',observedAt:new Date(receiptAt).toISOString(),
  currentResearch:{publishedCurrent:true,reason:'ACTIVE',revision:'requirements-current',analysisRunId:'requirements-run',checkedAt:new Date(receiptAt).toISOString(),validUntil:new Date(receiptAt+180000).toISOString(),formalScoringEnabled:false,executable:false}};
const currentState=data=>({status:'done',data,currentResearchRequestedAt:receiptAt,currentResearchReceivedAt:receiptAt});
const plain=v=>JSON.parse(JSON.stringify(v));
const context=vm.createContext({buildSoccerRanking,...shotXgUi,soccerMatchContextObservations,...soccerReadiness,...soccerBackgroundClient,soccerQuoteScorePresentation,soccerMarketScorePresentations,SoccerMinutesV2Coverage,React,createContext:()=>({Provider:'provider'})});
vm.runInContext(realComponentCode,context);
vm.runInContext(code,context);
const presentation=state=>plain(context.soccerAnalysisPresentation(state));
assert.equal(presentation().analysisStatus,'NOT_STARTED');
assert.equal(presentation({status:'loading',data:current}).selectionResult,null,'an old completed result cannot count while its replacement is running');
assert.equal(presentation({status:'error',analysisStatus:'FAILED',data:current}).analysisStatus,'FAILED');
assert.equal(presentation({status:'error',analysisStatus:'FAILED',data:current}).selectionResult,null);
assert.equal(presentation({status:'error',analysisStatus:'INSUFFICIENT_DATA',data:current}).analysisStatus,'INSUFFICIENT_DATA');
assert.equal(presentation(currentState(current)).selectionResult,'RESEARCH_SHADOW');
assert.equal(presentation(currentState({...current,observedAt:undefined})).current,false,'a current-status receipt cannot supply a missing snapshot observation time');
assert.equal(presentation(currentState({...current,observedAt:new Date(receiptAt-180000).toISOString()})).current,false,'an old snapshot stays historical even when its status receipt is fresh');
assert.equal(presentation(currentState({...current,currentResearch:{...current.currentResearch,publishedCurrent:false,reason:'QUOTE_CHANGED'}})).analysisStatus,'UNVERIFIED');
assert.equal(presentation(currentState({...current,currentResearch:undefined})).current,false,'a legacy snapshot is readable but cannot establish current completion');
assert.equal(presentation({status:'done',data:{...current,analysisStatus:'INSUFFICIENT_DATA',selectionResult:null}}).selectionResult,null);
assert.deepEqual(presentation({status:'done',data:{analysisStatus:'INSUFFICIENT_DATA',selectionResult:null,publishedCurrent:false}}),{analysisStatus:'INSUFFICIENT_DATA',analysisLabel:'資料不足',selectionResult:null,selectionLabel:'尚無結果',current:false},'a saved data-shortage response does not need a published research distribution');
const states={
  [games[1].id]:{status:'queued'},[games[2].id]:{status:'loading'},
  [games[3].id]:{status:'error',analysisStatus:'FAILED',data:current},
  [games[4].id]:{status:'done',data:{...current,analysisStatus:'INSUFFICIENT_DATA',selectionResult:null}},
  [games[5].id]:currentState(current),
  [games[6].id]:currentState({...current,currentResearch:{...current.currentResearch,publishedCurrent:false,reason:'QUOTE_CHANGED'}}),
  [games[7].id]:currentState({...current,currentResearch:undefined}),
  'soccer:ucl:foreign':{status:'done',data:current},
};
assert.deepEqual(plain(context.soccerAnalysisCounts(games,states)),{total:8,candidates:0,waiting:2,restoring:1,recoveryFailed:0,processing:2,completed:1,insufficient:1,failed:1,research:1,historical:0},'the current board, including unstarted and failed games, fixes the summary denominator');

const audit={layers:[{key:'personnel',title:'球員與分鐘',items:[
  {key:'lineup',label:'先發陣容',status:'AVAILABLE',reason:'資料源列出名單，公布時點尚未核對。',modelUsage:'OBSERVED_ONLY'},
  {key:'minutes',label:'預計分鐘',status:'UNKNOWN',reason:'分鐘模型未驗證。',modelUsage:'NOT_AVAILABLE'},
  {key:'history',label:'歷史比分',status:'PARTIAL',reason:'僅使用研究資料。',modelUsage:'USED_BASELINE'},
]}]};
const details=renderToStaticMarkup(context.SoccerRequirementDetails({audit}));
assert.match(details,/資料已取得/);assert.match(details,/資料待補/);assert.match(details,/資料部分取得/);
assert.match(details,/僅供觀測，未納入模型/);assert.match(details,/已用於研究基準/);
assert.match(details,/資料已取得不代表已納入模型/);assert.match(details,/\/soccer\/specification/);
assert.doesNotMatch(details,/undefined|NaN|正式模型已驗證/);
assert.match(renderToStaticMarkup(context.SoccerRequirementDetails({})),/歷史版本尚未保存六層核對結果/);

function harness(fetch){
  const state=[],refs=[];let si=0,ri=0;
  const ctx=vm.createContext({ SoccerDeferredDetails:OpenedSoccerDetails,buildSoccerRanking,...shotXgUi,soccerMatchContextObservations,...soccerReadiness,...soccerBackgroundClient,soccerQuoteScorePresentation,soccerMarketScorePresentations,SoccerMinutesV2Coverage,React,Date,URLSearchParams,AbortController,AbortSignal,setTimeout,clearTimeout,fetch,SoccerWorkspace:({children})=>children,SoccerRecordButtonGroup:({children})=>children,SoccerRecordButton:()=>null,
    createContext:()=>({Provider:'provider'}),useContext:()=>({states:state[0],run:ctx.provider().props.value.run}),
    useState:initial=>{const i=si++;if(!(i in state))state[i]=initial;return[state[i],v=>{state[i]=typeof v==='function'?v(state[i]):v;}];},
    useRef:initial=>refs[ri++]||(refs[ri-1]={current:initial}),useEffect:()=>{}});
  vm.runInContext(realComponentCode,ctx);
 vm.runInContext(code,ctx);
  let providerRefCount=0;
  ctx.provider=()=>{si=0;ri=0;const provider=ctx.SoccerAnalysisProvider({games,children:[]});providerRefCount=ri;return provider;};
  return{state,provider:ctx.provider,panel:(game,slot=0)=>{si=3+slot;ri=providerRefCount+slot;return ctx.SoccerAnalysisPanel({game});}};
}
for(const analysisStatus of ['FAILED','INSUFFICIENT_DATA']){
  const h=harness(async()=>Response.json({ok:false,error:'資料來源暫時無法核對',analysisStatus,selectionResult:null,qaFlag:'BLOCKED',analysisRunId:'failed-run'},{status:503}));
  await h.provider().props.value.run(games[0]);
  assert.equal(h.state[0][games[0].id].analysisStatus,analysisStatus);
  assert.equal(h.state[0][games[0].id].analysisRunId,'failed-run');
  const markup=renderToStaticMarkup(h.panel(games[0]));
  assert.match(markup,analysisStatus==='FAILED'?/分析：<strong>失敗/:/分析：<strong>資料不足/);
  assert.match(markup,/篩選：<strong>尚無結果/);
  assert.doesNotMatch(markup,/篩選：<strong>研究中|分析：<strong>比分研究完成/);
}
const superseded=harness(async()=>Response.json({ok:true,...current,publishedCurrent:false,currentResearch:{...current.currentResearch,publishedCurrent:false,reason:'QUOTE_CHANGED'},gameId:games[0].id,league:'epl',date:games[0].date,formalScoringEnabled:false,executable:false,directions:Array.from({length:8},()=>({executable:false,eligible:false}))}));
await superseded.provider().props.value.run(games[0]);
assert.equal(plain(context.soccerAnalysisCounts(games,superseded.state[0])).completed,0);
const invalid=harness(async()=>Response.json({ok:true,...current,selectionResult:'CANDIDATE',gameId:games[0].id,league:'epl',date:games[0].date,formalScoringEnabled:false,executable:false,directions:Array.from({length:8},()=>({executable:false,eligible:false}))}));
await invalid.provider().props.value.run(games[0]);assert.equal(invalid.state[0][games[0].id].status,'error','an unexpected formal selection cannot enter the research-only UI');

const {normalizeSoccerPrematch}=await import('../lib/soccer/prematch.js');
const {normalizeSoccerSchedule}=await import('../lib/soccer/data.js');
const {buildSoccerAnalysis}=await import('../lib/soccer/analysis.js');
const payload=JSON.parse(fs.readFileSync('scripts/fixtures/soccer/minutes-past.json'));
const competition=payload.header.competitions[0],at='2026-10-18T14:50:00Z';
const sourceInfo={provider:'ESPN',fetchedAt:at,url:'https://fixture.invalid',contentHash:'fixture'};
const realGame=normalizeSoccerSchedule({leagues:[payload.header.league],events:[{...payload.header,date:competition.date,status:competition.status}]},'epl',sourceInfo).games[0];
const evidence=normalizeSoccerPrematch(payload,realGame,sourceInfo,Date.parse(at));
const saved={...buildSoccerAnalysis({evidence,now:Date.parse(at)}),...current,persisted:true};
assert.notEqual(saved.providerPolicy.rebateRateStatus,'USER_CONFIRMED','a historical snapshot cannot learn the later football rate confirmation');
const rateAt='2026-10-19T00:00:00Z';
const rateSnapshot={...buildSoccerAnalysis({evidence:{...evidence,source:{...evidence.source,fetchedAt:rateAt}},now:Date.parse(rateAt)}),...current,persisted:true};
assert.equal(rateSnapshot.providerPolicy.rebateRate,.01,'a post-confirmation snapshot uses the football rate, not the NBA/baseball credit default');
const rateHarness=harness(async()=>Response.json(rateSnapshot));
await rateHarness.provider().props.value.run(realGame);
const rateMarkup=renderToStaticMarkup(rateHarness.panel(realGame));
assert.equal(rateSnapshot.providerPolicy.rebateBasis,'TOTAL_PRINCIPAL');
assert.match(rateMarkup,/按投注金額計算/);
assert.match(rateMarkup,/足球退水：1%（0.01）/);assert.doesNotMatch(rateMarkup,/足球退水：1\.5|足球退水：2%|undefined|NaN/);

const insufficientResult={...saved,analysisStatus:'INSUFFICIENT_DATA',selectionResult:null,qaFlag:'BLOCKED',prediction:null,publishedCurrent:false,analysisRunId:'insufficient-run'};
const insufficient=harness(async()=>Response.json(insufficientResult));
await insufficient.provider().props.value.run(realGame);
assert.equal(plain(context.soccerAnalysisCounts([realGame],insufficient.state[0])).insufficient,1);
assert.equal(plain(context.soccerAnalysisCounts([realGame],insufficient.state[0])).waiting,0);
const insufficientMarkup=renderToStaticMarkup(insufficient.panel(realGame));
assert.match(insufficientMarkup,/分析：<strong>資料不足/);assert.match(insufficientMarkup,/本次資料不足/);
assert.match(insufficientMarkup,/篩選：<strong>尚無結果/);
assert.doesNotMatch(insufficientMarkup,/版本已失效|上次資料.*歷史查閱|分析：<strong>待重新核對/);
let attempt=0;
const refreshed=harness(async()=>attempt++===0?Response.json(saved):Response.json({ok:false,error:'重新核對失敗',analysisStatus:'FAILED',selectionResult:null,qaFlag:'BLOCKED'},{status:503}));
await refreshed.provider().props.value.run(realGame);
await new Promise(resolve=>setImmediate(resolve));
await refreshed.provider().props.value.run(realGame);
assert.ok(refreshed.state[0][realGame.id].data,'a failed refresh keeps the previous immutable evidence available');
const historicalMarkup=renderToStaticMarkup(refreshed.panel(realGame));
assert.match(historicalMarkup,/分析：<strong>失敗/);assert.match(historicalMarkup,/篩選：<strong>尚無結果/);
assert.match(historicalMarkup,/上次資料.*僅供歷史查閱/);assert.match(historicalMarkup,/不代表本次完成/);
assert.doesNotMatch(historicalMarkup,/分析：<strong>比分研究完成|篩選：<strong>研究中/);

const runs=[
  {analysisRunId:'processing',startedAt:at,analysisStatus:'PROCESSING',selectionResult:null,reasons:[]},
  {analysisRunId:'failed',startedAt:at,analysisStatus:'FAILED',qaFlag:'BLOCKED',selectionResult:null,reasons:['SOCCER_SOURCE_TIMEOUT']},
  {analysisRunId:'insufficient',startedAt:at,analysisStatus:'INSUFFICIENT_DATA',qaFlag:'BLOCKED',selectionResult:null,reasons:['SCORE_MODEL_UNAVAILABLE']},
];
const children=v=>Array.isArray(v)?v.flatMap(children):v&&typeof v==='object'?[v,...children(v.props?.children)]:[];
const readHistory=(h,row,slot=0)=>{
  const button=children(h.panel(row,slot)).find(node=>node.type==='button'&&['讀取最近紀錄','重試未載入版本'].includes(node.props.children));
  return button.props.onClick();
};
const sameGame=games[0],versionSummary={gameId:sameGame.id,league:sameGame.league,date:sameGame.date,revision:'b'.repeat(64),
  persisted:true,executable:false,observedAt:at,status:'RESEARCH_ONLY',analysisStatus:'COMPLETED',
  readerEvidence:{observedAt:at},prediction:{outcomes:{home:.4,draw:.35,away:.25}}};
const indexBody=(row,entries)=>({ok:true,view:'history-index',gameId:row.id,league:row.league,date:row.date,entries});
const itemBody=(row,version)=>({ok:true,view:'history-version',gameId:row.id,league:row.league,date:row.date,version});
const inline=version=>({revision:version.revision,version});
const flushHistory=()=>new Promise(resolve=>setImmediate(resolve));
const indexed=inline(versionSummary);
for(const includeRuns of [true,false]){
  const historyBody={...indexBody(sameGame,[indexed]),...(includeRuns?{runs}:{})},calls=[];
  const history=harness(async(url,options)=>{
    const query=new URL(url,'https://fixture.invalid').searchParams;
    calls.push(query.get('view'));
    assert.deepEqual(Object.fromEntries(query),{league:sameGame.league,date:sameGame.date,eventId:sameGame.sourceId,view:'history-index'});
    assert.equal(options.cache,'no-store');
    return Response.json(historyBody);
  });
  history.provider();await readHistory(history,sameGame);
  assert.deepEqual(calls,['history-index'],'verified native entries need no revision requests');
  assert.equal(history.state[3].error,'');assert.equal(history.state[3].runs.length,includeRuns?3:0);
  const markup=renderToStaticMarkup(history.panel(sameGame));
  assert.match(markup,/主 40.0%／和 35.0%／客 25.0%/);assert.match(markup,/賽前研究/);
  if(includeRuns){assert.match(markup,/最近分析嘗試/);assert.match(markup,/分析：處理中/);assert.match(markup,/分析：失敗/);assert.match(markup,/分析：資料不足/);assert.match(markup,/資料來源讀取逾時/);assert.doesNotMatch(markup,/篩選：研究中/);}
}
for(const body of [
  {...indexBody(sameGame,[]),view:'head'}, {...indexBody(sameGame,[]),league:'ucl'},
  {...indexBody(sameGame,[]),date:'2000-01-01'}, {...indexBody(sameGame,[]),runs:[{}]},indexBody(sameGame,[indexed,indexed]),
  ...[{gameId:'soccer:epl:9'}, {league:'ucl'}, {date:'2000-01-01'}, {persisted:false}, {executable:true},
    {revision:'invalid'}, {observedAt:'bad'}, {prediction:{outcomes:{home:'0',draw:.35,away:.25}}}, {prediction:{outcomes:{home:.4,draw:.35,away:2}}}].map(
    patch=>indexBody(sameGame,[{revision:indexed.revision,version:{...versionSummary,...patch}}])),
]){
  const history=harness(async()=>Response.json(body));history.provider();await readHistory(history,sameGame);
  assert.equal(history.state[3].loaded,false);assert.match(history.state[3].error,/暫時無法讀取/);
}
{
  const versions=['a','b','c','d'].map((letter,i)=>({...versionSummary,revision:letter.repeat(64),
    prediction:{outcomes:{home:i/10,draw:null,away:.25}}}));
  const calls=[];
  const h=harness((url,options)=>new Promise(resolve=>calls.push({
    query:Object.fromEntries(new URL(url,'https://fixture.invalid').searchParams),options,respond:body=>resolve(Response.json(body))})));
  const markup=()=>renderToStaticMarkup(h.panel(sameGame));
  h.provider();const first=readHistory(h,sameGame);
  calls[0].respond({...indexBody(sameGame,versions.map((v,i)=>({revision:v.revision,version:i===1?v:null}))),runs});
  await flushHistory();
  assert.match(markup(),/最近分析嘗試/);assert.match(markup(),/分析：失敗/);assert.match(markup(),/已載入 1\/4 個版本/);
  assert.match(markup(),/主 10.0%／和 —／客 25.0%/);
  const revisions=()=>calls.map(call=>call.query.revision).filter(Boolean);
  assert.deepEqual(revisions(),[versions[0].revision]);
  calls[1].respond(itemBody(sameGame,versions[2]));await flushHistory();
  assert.deepEqual(revisions(),[versions[0].revision,versions[2].revision],'wrong pinned revision is rejected without blocking later rows');
  calls[2].respond(itemBody(sameGame,versions[2]));await flushHistory();
  assert.match(markup(),/已載入 2\/4 個版本/);
  calls[3].respond(itemBody(sameGame,versions[3]));await first;
  assert.match(markup(),/部分版本讀取失敗/);assert.match(markup(),/重試未載入版本/);assert.match(markup(),/已載入 3\/4 個版本/);
  const retry=readHistory(h,sameGame);await flushHistory();
  assert.equal(calls.length,5);assert.equal(calls[4].query.revision,versions[0].revision);
  assert.equal(calls.filter(call=>call.query.view==='history-index').length,1,'retry keeps the original immutable index');
  calls[4].respond(itemBody(sameGame,versions[0]));await retry;
  const final=markup();
  assert.doesNotMatch(final,/部分版本讀取失敗|重試未載入版本/);
  const positions=versions.map((_,i)=>final.indexOf(`主 ${(i*10).toFixed(1)}%／和 —／客 25.0%`));
  assert.ok(positions.every((position,i)=>position>=0&&(!i||position>positions[i-1])),'rendered revisions keep original index order after retry');
  for(const call of calls.slice(1)){
    assert.deepEqual(call.query,{league:sameGame.league,date:sameGame.date,eventId:sameGame.sourceId,view:'history-version',revision:call.query.revision});
    assert.equal(call.options.cache,'no-store');
  }
}
{
  const later={...sameGame,date:'2026-10-26'},calls=[];
  const h=harness((url,opts)=>new Promise(resolve=>calls.push({url,signal:opts.signal,respond:body=>resolve(Response.json(body))})));h.provider();
  const first=readHistory(h,sameGame);
  calls[0].respond({...indexBody(sameGame,[{revision:versionSummary.revision,version:null}]),runs});await flushHistory();
  const second=readHistory(h,later);
  const next={...versionSummary,date:later.date,readerEvidence:null,prediction:null};
  calls[2].respond(indexBody(later,[inline(next)]));await second;
  assert.equal(calls[1].signal.aborted,true,'superseded revision fetch is cancelled');
  calls[1].respond(itemBody(sameGame,versionSummary));await first;
  assert.equal(h.state[3].entries[0].version.date,later.date);assert.equal(h.state[3].runs.length,0);
  assert.match(renderToStaticMarkup(h.panel(later)),/無已配對原盤/);
  assert.doesNotMatch(renderToStaticMarkup(h.panel(sameGame)),/賽前研究/);
}
{
  const rows=games.slice(0,3),pending=[];
  const h=harness(async url=>{
    const p=new URL(url,'https://fixture.invalid').searchParams;
    const row=rows.find(value=>value.sourceId===p.get('eventId')),version={...versionSummary,gameId:row.id};
    return p.get('view')==='history-index'?Response.json(indexBody(row,[{revision:version.revision,version:null}])):
      new Promise(resolve=>pending.push(()=>resolve(Response.json(itemBody(row,version)))));
  });h.provider();
  const reads=rows.map((row,i)=>readHistory(h,row,i));await flushHistory();
  assert.equal(pending.length,2,'three independent drawers share two revision read slots');
  pending[1]();await flushHistory();assert.equal(pending.length,3);
  pending[0]();pending[2]();await Promise.all(reads);
  for(const [i,row] of rows.entries())assert.deepEqual(plain(h.state[3+i].entries.map(e=>e.version.gameId)),[row.id]);
}
console.log('PASS progressive history drawer: immediate runs and native summaries, scoped pinned revisions, globally bounded reads, isolated retries, stable order and zero/missing probabilities');

const {SOCCER_REQUIREMENTS_VERSION,SOCCER_REQUIREMENT_LAYERS,SOCCER_REQUIREMENTS_GATES}=await import('../lib/soccer/requirements.js');
const specification=fs.readFileSync('app/soccer/specification/page.js','utf8').replace(/^import .*?;\n/gm,'').replace('export const metadata','const metadata').replace('export default function','function');
const compiled=await transform(specification,{filename:'soccer-specification.jsx',jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}}});
const {soccerProviderPolicy}=await import('../lib/soccer/provider-policy.js');
const specificationContext=vm.createContext({buildSoccerRanking,...shotXgUi,soccerMatchContextObservations,...soccerReadiness,...soccerBackgroundClient,React,SOCCER_REQUIREMENTS_VERSION,SOCCER_REQUIREMENT_LAYERS,SOCCER_REQUIREMENTS_GATES,soccerProviderPolicy});
vm.runInContext(compiled.code,specificationContext);
const specificationMarkup=renderToStaticMarkup(specificationContext.SoccerSpecificationPage());
assert.equal(SOCCER_REQUIREMENT_LAYERS.length,6);for(const layer of SOCCER_REQUIREMENT_LAYERS)assert.ok(specificationMarkup.includes(layer.title));
assert.match(specificationMarkup,/SOCCER_ANALYSIS_2_2\.md/);assert.match(specificationMarkup,/依現有資料提供預測 S/);assert.match(specificationMarkup,/完整誤差保持未知/);assert.match(specificationMarkup,/不會送出下注/);
assert.doesNotMatch(specificationMarkup,/undefined|NaN|\/workspace\/|DATABASE_URL/);
console.log('PASS soccer requirement UI: current-version boundary, separate analysis/selection, full board counts, preserved API failure states, research-only response guard and observed-vs-modeled evidence');
