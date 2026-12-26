import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ACTIVE_ANALYSIS_LEAGUE_IDS as ids } from '../lib/analysis-leagues.js';
import { LEAGUE_IDS } from '../lib/leagues.js';
import { openBoardScopes, selectOpenTasks, packOpenJobs, slateDay } from '../lib/open-board-plan.js';
import { launchOpenBoards, readOpenJob } from '../lib/open-board-run.js';
import { loadNbaOpenBoards } from '../lib/nba/analysis-ui-policy.js';

const day = i => slateDay(Date.now() + i * 86400000);
const a = day(2), b = day(6);
assert.equal(slateDay('2026-12-31T16:00:00.000Z'),'2027-01-01');
assert.equal(slateDay('2026-12-31T15:59:59.999Z'),'2026-12-31');
const inventory = {dates:Object.fromEntries(ids.map(id=>[id,[b,day(-1),a,a,'not-a-date','2099-02-30']]))};
assert.equal(openBoardScopes(inventory,ids).length,14);
assert.equal(openBoardScopes({dates:{NBA:Array.from({length:80},(_,i)=>day(i+2))}},['NBA']).length,80);
function make(league,date,pk=date===a ? 41 : 42) {
  const game={leagueId:league,league,gamePk:pk,sourceId:String(pk),gameDate:date+'T13:30:00+08:00'};
  if (league==='NBA') return {game,nbaQuery:{date,id:game.sourceId,quoteFingerprint:'x',observedAt:new Date().toISOString()}};
  if (!LEAGUE_IDS.includes(league)) return {game,soccerQuery:{league:league.toLowerCase(),date,eventId:game.sourceId}};
  return {game,readerProvenance:{boardDate:date,payloadHash:'same'},readerPayloadHash:'same',actualMarkets:[{market:'全場大小'}]};
}
const board=(league,date)=>({league,date,readerStatus:'fresh',tasks:[make(league,date)]});
const starts=[],notes=[],restored=[],remembered=[];
const deps={notify(){},issue:x=>notes.push(x),remember:j=>remembered.push(j),
  request:async url=>{
    const q=new URL(url,'https://local.test').searchParams;
    if(q.has('league'))assert.equal(q.get('openOnly'),'1');
    return board(q.get('league')||'NBA',q.get('date'));
  },
  prepareBaseball:async(id,date)=>board(id,date),
  startJob:async body=>{starts.push(body);return {runId:'job'+starts.length}}
};
const jobs = await launchOpenBoards(inventory,ids,null,deps);
assert.equal(jobs.length,2);
assert.equal(remembered.length,2);
for (const job of jobs) {
  assert.equal(job.scopes.length,7);
  const batches=job.scopes.map(s=>({...s,total:1,results:[{ok:true,saved:true}]}));
  const read = await readOpenJob(job,{...deps,
    request:async url=>({status:'completed',runId:job.runId,result:url.includes('&summary') ? {batches} : batches.find(x=>url.endsWith('='+x.league))}),
    onBaseball:(id,full)=>restored.push([full.league,full.date])});
  assert.equal(read.filter(x=>x.done===1).length,7);
}
assert.equal(new Set(restored.map(x=>x.join('-'))).size,8);
assert.deepEqual(notes,[]);
// A daily partition stays discoverable after its final tip. It must not
// obscure tomorrow's valid contracts or request a refresh of a closed day.
{
  const today = day(0), at = Date.now();
  const fixture = (date, startTime) => ({ league:'NBA', id:'nba:espn:game:41', sourceId:'41',
    taipeiDate:date, status:'scheduled', completed:false, timeConfirmed:true, startTime,
    away:{id:'A'}, home:{id:'B'} });
  const past = {...fixture(today, today + 'T00:00:00+08:00'), id:'nba:espn:game:40', sourceId:'40'};
  const future = fixture(a, a + 'T13:30:00+08:00');
  const old = {league:'NBA',date:today,readerStatus:'stale',tasks:[],rows:[{game:past}],
    observedAt:new Date(at-3600000).toISOString()};
  const fresh = {...board('NBA',a),rows:[{game:future,canAnalyze:true,observedAt:new Date(at).toISOString(),
    quote:{league:'NBA',boardDate:a,away:future.away,home:future.home,marketStatus:'open',
      fullTotal:{line:'220平'},fullRunline:{line:'2平'},firstHalfTotal:{line:'110平'},firstHalfRunline:{line:'1平'}}}]};
  const read = first => loadNbaOpenBoards({dates:[today,a],now:()=>at,
    loadBoard:async date=>date===today?first:fresh});
  for (const first of [old,{...old,readerStatus:'fresh'}, {...old,readerUpdateRequired:true},
    {...old,rows:[{game:{...past,completed:true,status:'final'}}]}]) {
    const view=await read(first);
    assert.equal(view.readerStatus,'fresh');
    assert.deepEqual(view.readerCoverage.staleDays,[]);
    assert.deepEqual(view.readerCoverage.errors,[]);
    assert.equal(view.readerCoverage.status,'COMPLETE');
    assert.equal(view.readerUpdateRequired,false);
    assert.deepEqual(view.rows,fresh.rows);
    const issues=[];
    const launched=await launchOpenBoards({dates:{NBA:[today,a]}},['NBA'],null,{
      ...deps,issue:x=>issues.push(x),request:async url=>url.endsWith(today)?first:fresh});
    assert.deepEqual(issues,[]);
    assert.deepEqual(launched.map(job=>job.scopes),[[{league:'NBA',date:a,count:1}]]);
  }
  for(const rows of [[],[{game:past},{game:{...past,timeConfirmed:false}}],[{game:{...past,status:'postponed'}}],
    [{game:{...past,startTime:'unknown'}}],[{game:past,scheduleVerified:false}],[{game:future}]]) {
    assert.equal((await read({...old,rows})).readerCoverage.staleDays.length,1);
  }
  const beforeTip=await loadNbaOpenBoards({dates:[a],now:()=>at,
    loadBoard:async()=>({...old,date:a,rows:[{game:future}]})});
  assert.equal(beforeTip.readerStatus,'stale');
  assert.deepEqual(beforeTip.readerCoverage.staleDays,[{date:a,observedAt:old.observedAt}]);
}
await launchOpenBoards(inventory,['CPBL'],{league:'CPBL',date:b,gamePk:42},deps);
assert.deepEqual(starts.at(-1),{league:'CPBL',date:b,tasks:[make('CPBL',b)]});
assert.equal((await launchOpenBoards(inventory,['CPBL'],{league:'CPBL',date:b,gamePk:41},deps)).length,0);
assert.equal((await launchOpenBoards(inventory,['MLB'],null,{...deps,prepareBaseball:(id,date)=>({league:id,date,tasks:[make(id,date,44)]})})).length,0);
assert.equal(packOpenJobs([{league:'NBA',date:b,tasks:Array(43).fill(0)}]).length,3);
for (const league of ids) {
  const source = board(league,a), scope={league,date:a};
  assert.equal(selectOpenTasks({...source,tasks:[...source.tasks,...source.tasks]},scope).length,0);
  assert.equal(selectOpenTasks({...source,tasks:[make(league,b)]},scope).length,0);
  assert.equal(selectOpenTasks(source,scope,Date.parse(source.tasks[0].game.gameDate)).length,0);
  assert.equal(selectOpenTasks({...source,readOnly:true},scope).length,0);
}
assert.equal(selectOpenTasks({...board('NBA',b),readerStatus:'stale'},{league:'NBA',date:b}).length,0);
{
  const issues=[], job={runId:'partial-nba',scopes:[{league:'NBA',date:a,count:4}]};
  const result={league:'NBA',date:a,total:4,results:[
    {ok:true,saved:true}, {ok:true,saved:false}, {ok:true,saved:false,analysisStatus:'reference'},
    {ok:false,blocked:true,code:'NBA_ANALYSIS_QUOTE_EXPIRED'}]};
  const summary=await readOpenJob(job,{issue:x=>issues.push(x),
    request:async()=>({runId:job.runId,status:'completed',result})});
  assert.equal(summary[0].done,1);
  assert.match(issues.join(' '),/1 場原盤過期/);
  assert.match(issues.join(' '),/1 場僅供參考/);
  assert.match(issues.join(' '),/尚未確認保存/);
}
const isolated = await launchOpenBoards(inventory,ids,null,{...deps,prepareBaseball:async (id,date)=>{
  if (id==='MLB' && date===a) throw Error('test outage'); return board(id,date);
}});
assert.equal(isolated.flatMap(j=>j.scopes).length,13);
assert.ok(notes.some(x=>x.includes('test outage')));
const page=readFileSync('app/page.js','utf8');
assert.doesNotMatch(page.slice(page.indexOf('賽前分析｜台灣時間'),page.indexOf('!analysisEnabled && <LeagueSetupPanel')), /type="date"|selectAnalysisDate/);
assert.match(page,/onAnalyzeAll=\{analyzeAllOpen\}/);
assert.match(page,/readerCaptureForBet\(item, row, itemDate\)/);
console.log('PASS open boards: 7 leagues x 2 dates, Taiwan rollover, exact single game, receipts, duplicate/moved fixtures, failures and no future date cutoff');
