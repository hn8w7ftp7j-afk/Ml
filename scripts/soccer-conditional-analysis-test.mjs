import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { soccerScoringReadiness } from '../lib/soccer/scoring-readiness.js';
import { analyzeSoccerConditionalQuote } from '../lib/soccer/conditional-analysis.js';
import { buildSoccerMarketDirections } from '../lib/soccer/market-directions.js';
import { scoreSoccerQuote } from '../lib/soccer/soccer-scoring.js';
import { buildSoccerAnalysis } from '../lib/soccer/analysis.js';
import { normalizeSoccerSchedule } from '../lib/soccer/data.js';
import { normalizeSoccerPrematch } from '../lib/soccer/prematch.js';
import { soccerDate } from '../lib/soccer/contracts.js';
const at='2026-10-18T13:35:00.000Z',now=Date.parse(at);
const payload=JSON.parse(fs.readFileSync('scripts/fixtures/soccer/epl-summary.json'));
const source={provider:'ESPN',url:'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=401878769',fetchedAt:at,contentHash:'retained-provider-fixture'};
const event=payload.header.competitions[0];
const game=normalizeSoccerSchedule({leagues:[payload.header.league],events:[{...payload.header,date:event.date,status:event.status}]},'epl',source).games[0];
const receipt={revision:'b'.repeat(64),observationId:'c'.repeat(64),observedAt:at,firstFetchedAt:at,receivedAt:at,persistedAt:at,sourceHost:'www.tai888.in',pageUrl:'https://www.tai888.in/newapp/'};
const markets=['FT','HT'].flatMap(period=>['HANDICAP','TOTAL'].map(kind=>({unit:'GOALS',kind,period,line:'1.5',lineSide:kind==='HANDICAP'?'home':null,homeWater:.9,awayWater:.9,overWater:.9,underWater:.9,rawRows:['1.5 0.9','0.9'],periodEvidence:{period,status:'EXPLICIT',sectionTitle:'英格蘭超級聯賽',tableHeaders:[period==='FT'?'全場':'上半場'],marketHeader:period==='FT'?'全場':'上半場'}})));
const matched={officialGameId:game.id,league:'EPL',boardDate:game.date,prestart:true,matchStatus:'MATCHED',markets};
const quotes=buildSoccerMarketDirections({game,reader:receipt,now,matchedGames:[matched]}).flatMap(d=>d.quotes);
assert.equal(quotes.length,8);
const grid=period=>({league:'epl',gameId:game.id,period:period==='FT'?'REGULATION_FT':'REGULATION_HT',modelVersion:'TEST_ONLY',trainingHash:'d'.repeat(64),trainedThrough:'2026-10-17T00:00:00Z',cells:[{home:2,away:0,probability:.6},{home:0,away:0,probability:.4}],retainedMass:1,tailMass:0});
for(const quote of quotes){
 const distribution=grid(quote.period),input={quote,distribution,game,now};
 const actual=analyzeSoccerConditionalQuote(input);
 assert.equal(actual.status,'CONDITIONAL_RESEARCH',JSON.stringify(actual));
 assert.equal(actual.ruleBinding.status,'UNBOUND','old quotes cannot inherit a later confirmation');
 const win=quote.side==='home'||quote.side==='over';
 const expected=(win?.6:.4)*.9-(win?.4:.6)+.01;
 assert.ok(Math.abs(actual.netReturnBounds.lower-expected)<1e-12);
 assert.ok(Math.abs(actual.netReturnBounds.upper-expected)<1e-12);
 assert.equal(actual.assumption.accountTermsVerified,false);
 assert.equal(actual.assumption.rebateConfirmation.status,'ASSUMPTION');
 assert.equal(actual.assumption.rebateConfirmation.confirmedAt,null);
 for(const field of ['W','R','S'])assert.equal(actual[field],null);
 assert.equal(actual.eligible,false);assert.equal(actual.executable,false);
 assert.equal(scoreSoccerQuote(input).score,null,'research cannot manufacture formal scoring inputs');
 assert.equal(analyzeSoccerConditionalQuote({...input,now:now+180001}).status,'UNAVAILABLE');
 assert.equal(analyzeSoccerConditionalQuote({...input,quote:{...quote,water:1.1}}).status,'UNAVAILABLE');
 assert.equal(analyzeSoccerConditionalQuote({...input,distribution:{...distribution,gameId:'soccer:epl:999'}}).status,'UNAVAILABLE');
 assert.equal(analyzeSoccerConditionalQuote({...input,distribution:{...distribution,trainedThrough:at}}).status,'UNAVAILABLE');
}
// Fresh synthetic quotes on each independent cutoff exercise policy receipt
// boundaries without rewriting any original saved quote or observation time.
const rebateCutoffs=[
 ['2026-10-18T20:53:41.999Z','ASSUMPTION','UNKNOWN','UNKNOWN','UNKNOWN'],
 ['2026-10-18T20:53:42Z','ASSUMPTION','USER_CONFIRMED','UNKNOWN','UNKNOWN'],
 ['2026-10-18T22:15:30.999Z','ASSUMPTION','USER_CONFIRMED','UNKNOWN','UNKNOWN'],
 ['2026-10-18T22:15:31Z','ASSUMPTION','USER_CONFIRMED','USER_CONFIRMED','UNKNOWN'],
 ['2026-10-20T09:11:47.999Z','ASSUMPTION','USER_CONFIRMED','USER_CONFIRMED','UNKNOWN'],
 ['2026-10-20T09:11:48Z','USER_CONFIRMED','USER_CONFIRMED','USER_CONFIRMED','USER_CONFIRMED'],
];
for(const [cutoff,status,rateStatus,basisStatus,applicabilityStatus] of rebateCutoffs){
 const clock=Date.parse(cutoff),iso=new Date(clock).toISOString(),startTime=new Date(clock+3600000).toISOString();
 const scopedGame={...game,startTime,date:soccerDate(startTime)};
 const scopedReceipt={...receipt,observedAt:iso,firstFetchedAt:iso,receivedAt:iso,persistedAt:iso};
 const scopedMatched={...matched,boardDate:scopedGame.date};
 const scopedQuotes=buildSoccerMarketDirections({game:scopedGame,reader:scopedReceipt,now:clock,matchedGames:[scopedMatched]}).flatMap(d=>d.quotes);
 assert.equal(scopedQuotes.length,8);
 for(const scopedQuote of scopedQuotes){
  const input={quote:scopedQuote,distribution:grid(scopedQuote.period),game:scopedGame,now:clock};
  const original=JSON.stringify(input),actual=analyzeSoccerConditionalQuote(input);
  assert.equal(actual.status,'CONDITIONAL_RESEARCH',JSON.stringify(actual));
  assert.deepEqual(actual.assumption.rebateConfirmation,{
   status,asOf:iso,policyVersion:'SOCCER-USER-REBATE-POLICY-v3',
   confirmedAt:status==='USER_CONFIRMED'?'2026-10-20T09:11:48Z':null,
   rateStatus,basisStatus,applicabilityStatus,
  });
  const win=scopedQuote.side==='home'||scopedQuote.side==='over';
  const expected=(win?.6:.4)*.9-(win?.4:.6)+.01;
  assert.ok(Math.abs(actual.netReturnBounds.lower-expected)<1e-12);
  assert.ok(Math.abs(actual.netReturnBounds.upper-expected)<1e-12);
  assert.equal(actual.quoteObservedAt,iso);assert.equal(actual.calculatedAt,iso);
  assert.equal(JSON.stringify(input),original,'confirmation metadata cannot alter source receipt or inputs');
  assert.equal(actual.formalScoringEnabled,false);assert.equal(actual.eligible,false);assert.equal(actual.executable,false);
  assert.equal(actual.W,null);assert.equal(actual.R,null);assert.equal(actual.S,null);
 }
}
console.log('PASS conditional rebate confirmation: exact rate/basis/fractional receipt cutoffs, explicit earlier assumptions, unchanged numeric returns and source observation times');
// Exercise the real retained provider fixture through the production analysis.
const reader={...receipt,league:'EPL',games:[{league:'EPL',boardDate:game.date,boardTime:'23:30',homeKey:globalThis.Tai888SoccerTeams.key(game.home.name),awayKey:globalThis.Tai888SoccerTeams.key(game.away.name),markets}]};
const evidence=normalizeSoccerPrematch(payload,game,source,now);
const schedule={ok:true,league:{id:game.league},date:game.date,until:game.date,games:[game],coverage:{complete:true,identityComplete:true}};
const liveResult=buildSoccerAnalysis({evidence,reader,schedule,now});
assert.equal(liveResult.directions.flatMap(d=>d.quotes).length,0,'a serializable coverage flag is not a completeness proof');
assert.equal(liveResult.provisionalReaderResearch.quotes.length,8);
assert.ok(liveResult.provisionalReaderResearch.quotes.every(q=>q.conditionalAnalysis.status==='CONDITIONAL_RESEARCH'));
// Old immutable snapshots can still contain the previously saved direction
// shape. Exercise its display only; this does not authorize or create one.
const legacyQuotes=liveResult.provisionalReaderResearch.quotes.map(q=>({...q,scoring:{provenance:{distributionHash:q.provisionalDistributionHash}}}));
const result={...liveResult,directions:['FT','HT'].map(period=>({period,quotes:legacyQuotes.filter(q=>q.period===period),score:null,W:null,R:null,eligible:false}))};
const code=fs.readFileSync('app/soccer/market-panel.js','utf8').replace(/^import .*?;\n/gm,'').replace(/export function/g,'function');
const built=await transform(code,{filename:'conditional.jsx',jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'classic'}}}});
const ctx=vm.createContext({React,Date,soccerScoringReadiness,
  SoccerRecordButtonGroup:({children})=>children,
  SoccerRecordButton:({provisional})=>React.createElement('button',{'data-provisional':String(provisional)},'自行核對後記錄已下注')});vm.runInContext(built.code,ctx);
const provisional=buildSoccerAnalysis({evidence,reader,schedule:{...schedule,coverage:{complete:true}},now});
assert.equal(provisional.directions.flatMap(d=>d.quotes).length,0);
assert.equal(provisional.provisionalReaderResearch.quotes.length,8);
const provisionalMarkup=renderToStaticMarkup(React.createElement(ctx.SoccerProvisionalMarketResearch,
  {value:provisional.provisionalReaderResearch,result:provisional,game,now}));
assert.match(provisionalMarkup,/來源清單完整性尚未驗證/);
assert.match(provisionalMarkup,/自行核對場次並實際下注/);
assert.match(provisionalMarkup,/假設期望淨收益/);
assert.equal((provisionalMarkup.match(/data-provisional="true"/g)||[]).length,8,'each provisional quote is explicitly sent through the manual self-confirmed record button');
assert.equal(renderToStaticMarkup(React.createElement(ctx.SoccerProvisionalMarketResearch,
  {value:{...provisional.provisionalReaderResearch,formalEligible:true},result:provisional,game,now})), '');
const quote=result.directions.flatMap(d=>d.quotes)[0];
const render=(q=quote,g=game,t=now)=>renderToStaticMarkup(React.createElement(ctx.SoccerConditionalAnalysis,{quote:q,result,game:g,now:t}));
assert.match(render(),/期望淨收益/);assert.match(render(),/尚未確認本帳號適用/);
// Presentation must distinguish a bound assumption from confirmed account terms.
const binding = { status:'ARITHMETIC_BOUND', sourceQuoteKey:quote.key, gameId:quote.conditionalAnalysis.gameId,
  league:quote.conditionalAnalysis.league, quote:{ period:quote.period, sourceLine:quote.line,
    direction:quote.side.toUpperCase(), water:quote.water, kind:quote.kind, lineSide:quote.lineSide??null },
  accountTermsVerified:false, formalScoringEnabled:false, bindingHash:'0'.repeat(64) };
const unconfirmed = { ...quote, conditionalAnalysis:{ ...quote.conditionalAnalysis, ruleBinding:binding } };
assert.match(render(unconfirmed),/試算規則已綁定本筆原盤（帳戶條款待核對）/);
assert.doesNotMatch(render(unconfirmed),/已確認算式已綁定本筆原盤/);
const confirmed = { ...quote, conditionalAnalysis:{ ...quote.conditionalAnalysis,
  assumption:{ ...quote.conditionalAnalysis.assumption, accountTermsVerified:true },
  ruleBinding:{ ...binding, accountTermsVerified:true, periodTermsVerified:true,
    authority:'ACCOUNT_OWNER_INSTRUCTION', accountRuleConfirmation:{ confirmedAt:quote.conditionalAnalysis.quoteObservedAt } } } };
assert.match(render(confirmed),/已確認算式已綁定本筆原盤/);
assert.match(render(confirmed),/並未取得正式評分資格/);
assert.match(render(),/正式 W／R／S 與排名資格仍待驗證/);
assert.match(render(quote,game,now+180001),/歷史條件式收益分析/);
assert.equal(render({...quote,conditionalAnalysis:{...quote.conditionalAnalysis,R:0}}),'');
assert.equal(render({...quote,conditionalAnalysis:{...quote.conditionalAnalysis,sourceQuoteKey:'other'}}),'');
assert.equal(render(quote,{...game,startTime:'2026-10-18T23:00:00Z'}),'');
console.log('PASS all eight scoped original quotes → conditional numeric returns → rendered assumptions; stale/forged/future/cross-game rejected; formal W/R/S untouched');

// Exercise the actual aggregate and per-quote UI against saved production data.
const status=(r=result,g=game,t=now)=>renderToStaticMarkup(React.createElement(ctx.SoccerAutomaticAnalysisStatus,{result:r,game:g,now:t}));
assert.match(status(),/可用試算 8 筆；歷史或過期 0 筆；未完成 0 筆/);
assert.match(status(),/無須再手動輸入/);
assert.match(status(),/條件試算綁定不代表派彩條款已完成正式評分登錄/);
assert.match(status(result,game,now+180001),/可用試算 0 筆；歷史或過期 8 筆/);
assert.match(status(result,{...game,startTime:'2026-10-18T23:00:00Z'}),/未完成 8 筆/);
const failedQuote={...quote,conditionalAnalysis:{...quote.conditionalAnalysis,status:'UNAVAILABLE',reason:'SOCCER_SCORE_READER_TIME_INVALID'}};
assert.match(render(failedQuote),/自動收益分析未完成：原盤已過期/);
const oldQuote={...quote};delete oldQuote.conditionalAnalysis;
assert.match(render(oldQuote),/此歷史版本尚未保存收益分析/);
assert.equal(render({...quote,conditionalAnalysis:{...quote.conditionalAnalysis,quoteObservedAt:'2026-10-18T13:34:00.000Z'}}),'');
assert.equal(render({...quote,conditionalAnalysis:{...quote.conditionalAnalysis,probabilities:{...quote.conditionalAnalysis.probabilities,FULL_WIN:NaN}}}), '');
assert.equal(render({...quote,conditionalAnalysis:{...quote.conditionalAnalysis,assumption:{...quote.conditionalAnalysis.assumption,period:'INVALID'}}}), '');
assert.equal(status({...result,directions:[]}), '');
assert.match(status({...result,qaFlag:'BLOCKED'}),/可用試算 0 筆/);
assert.equal(JSON.stringify(result).includes('SCORES_AVAILABLE'),false);
console.log('PASS shipped automatic analysis summary distinguishes current, expired, missing, changed and invalid results without inventing scores');

assert.match(render(failedQuote,{...game,status:'final'}),/無法用目前盤口重建賽前收益/);
assert.match(status({...result,qaFlag:'BLOCKED'},{...game,status:'final'}),/現在同步的盤口不能補成當時的賽前分析/);

// Every current original quote receives a separate server-created arithmetic
// binding. A saved pre-confirmation receipt cannot acquire one retroactively.
const bindingNow=Date.parse('2026-11-01T09:00:00Z');
const bindingTime=new Date(bindingNow).toISOString();
const bindingGame={...game,startTime:'2026-11-01T16:30:00Z',date:soccerDate('2026-11-01T16:30:00Z')};
const bindingReceipt={...receipt,observedAt:bindingTime,firstFetchedAt:bindingTime,receivedAt:bindingTime,persistedAt:bindingTime};
const bindingMatched={...matched,boardDate:bindingGame.date};
const bindings=new Set();
for(const league of ['epl','ucl']){
 const g={...bindingGame,league,id:`soccer:${league}:${bindingGame.sourceId}`};
 const m={...bindingMatched,league:league.toUpperCase(),officialGameId:g.id};
 const qs=buildSoccerMarketDirections({game:g,reader:bindingReceipt,now:bindingNow,matchedGames:[m]}).flatMap(d=>d.quotes);
 assert.equal(qs.length,8);
 for(const q of qs){
  const input={quote:q,game:g,distribution:{...grid(q.period),league,gameId:g.id},now:bindingNow};
  const a=analyzeSoccerConditionalQuote(input),b=a.ruleBinding;
  assert.equal(b.status,'ARITHMETIC_BOUND');
  assert.equal(b.sourceQuoteKey,q.key);assert.equal(b.gameId,g.id);
  assert.equal(b.quote.sourceLine,q.line);assert.equal(b.quote.direction,q.side.toUpperCase());
  assert.equal(b.quote.period,q.period);assert.equal(b.quote.water,q.water);
  assert.equal(b.contract.rebate.rate,.01);assert.equal(b.contract.rebate.basis,'SETTLED_PRINCIPAL');
  assert.equal(b.accountTermsVerified,false);assert.equal(b.historicalContractVerified,false);
  assert.equal(b.formalScoringEnabled,false);assert.equal(a.S,null);
  assert.deepEqual(analyzeSoccerConditionalQuote(input).ruleBinding,b,'deterministic receipt');
  bindings.add(b.bindingHash);
  assert.equal(analyzeSoccerConditionalQuote({...input,quote:{...q,water:1.2}}).status,'UNAVAILABLE');
  assert.equal(analyzeSoccerConditionalQuote({...input,now:bindingNow+180000}).status,'UNAVAILABLE');
 }
}
assert.equal(bindings.size,16,'league, period, direction and quote are not conflated');
console.log('PASS original-quote arithmetic bindings across both leagues and all eight directions; no account/source approval or formal S manufactured');
