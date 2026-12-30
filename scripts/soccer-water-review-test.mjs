import assert from 'node:assert/strict';
import { soccerScoringResearch } from '../lib/soccer/scenario-research.js';
import { reviewSoccerPrediction } from '../lib/soccer/water-review.js';
import { soccerWaterRule, soccerReviewState } from '../lib/soccer/water-review-policy.js';
import { selectSoccerMarketEntries, soccerEntryDirectionKey } from '../lib/soccer/ranking.js';
import { summarizeSoccerHighScoreBets } from '../lib/soccer/league-bet-status.js';

const base = { kind:'HANDICAP', period:'HT', lineSide:'home', side:'home', line:'0-50', water:1.25 };
const rule = (league, changes) => soccerWaterRule(league, { ...base, ...changes });
for (const side of ['home','away']) {
  for (const line of ['0','0平','0.0']) {
    assert.equal(rule('ucl',{side,line}).delta,.08);
    assert.equal(rule('epl',{side,line}),null);
    assert.deepEqual(rule('epl',{side,line,period:'FT'}),{dual:true,delta:0});
  }
  assert.equal(rule('ucl',{side}).delta,.20);
  assert.equal(rule('ucl',{side,period:'FT'}),null);
  assert.equal(rule('epl',{side})?.delta,side==='home'?.12:undefined);
  assert.equal(rule('epl',{side,lineSide:'away',line:'1+50'})?.delta,side==='away'?.12:undefined);
  assert.equal(rule('epl',{side,line:'0+50'})?.delta,side==='away'?.12:undefined);
  assert.deepEqual(rule('epl',{period:'FT',side}),{delta:side==='home'?.06:0,dual:true});
}
const total = {period:'FT',kind:'TOTAL',lineSide:null,side:'over',line:'2.5'};
assert.deepEqual(rule('epl',total),{delta:.04,dual:false});
assert.equal(rule('epl',{...total,side:'under'}),null);
assert.equal(rule('epl',{...total,period:'HT'}),null);
assert.equal(rule('ucl',total),null);
assert.equal(rule('nba',{}),null);
const now=Date.parse('2026-12-08T10:00:00Z');
const createGame=league=>({id:'soccer:'+league+':900',league,sourceId:'900',date:'2026-12-09',status:'scheduled',
  startTime:'2026-12-08T20:00:00Z',home:{sourceId:'359'},away:{sourceId:'364'},neutralSite:false});
for (const league of ['epl','ucl']) {
  const game=createGame(league);
  const research=soccerScoringResearch({game,now});
  const check=(changes,study=research)=>{
    const quote={...base,...changes,key:'quote-' + changes.water,provenance:{gameId:game.id,observedAt:new Date(now).toISOString()}};
    const input=JSON.stringify(quote);
    const waterReview=reviewSoccerPrediction({game,quote,research:study,now});
    assert.equal(JSON.stringify(quote),input);
    assert.equal(waterReview.originalWater,quote.water);
    return {...quote,waterReview};
  };
  const price=league==='epl'?{...total,line:'0.5'}:{line:'0.5',side:'away'};
  const passing=check({...price,water:3});
  assert.equal(soccerReviewState(game,passing).passed,true);
  assert.equal(passing.waterReview.primary.scenarioCount,16);
  assert.equal(soccerReviewState(game,{...passing,water:3.1}).passed,false);
  assert.equal(soccerReviewState(game,{...passing,key:'other'}).passed,false);
  assert.equal(soccerReviewState(game,{...passing,waterReview:null}).passed,false);
  assert.equal(soccerReviewState(game,{...passing,waterReview:{...passing.waterReview,primary:{...passing.waterReview.primary,R_model:-1}}}).passed,false);
  const blocked=check({...price,water:.03});
  assert.equal(blocked.waterReview.reason,'NONPOSITIVE_TRIAL_WATER');
  assert.equal(check({...price,water:3},null).waterReview.reason,'REVIEW_SCENARIOS_UNAVAILABLE');
  const pool=[blocked,passing].map((quote,i)=>({game,quote,candidate:true,prediction:true,stableKey:quote.key,
    W:1-i*.1,R:.2,marketKey:quote.period+':'+quote.kind}));
  assert.equal(selectSoccerMarketEntries(pool).length,0,'never fill a rejected market from runner-up');
  assert.equal(selectSoccerMarketEntries(pool.toReversed()).length,0);
  assert.equal(selectSoccerMarketEntries([pool[1]]).length,1);
  assert.equal(summarizeSoccerHighScoreBets(pool,{league,date:game.date,ledgerReady:true}).unbet,0);
  const entry=(quote,W,prediction=true)=>({game,quote,W,R:.2,marketKey:quote.period+':'+quote.kind,
    stableKey:game.id+':'+quote.period+':'+quote.kind+':'+quote.side+':'+quote.water,candidate:true,prediction});
  // Choose the same team even when the giving team changes between periods.
  const full=entry(league==='epl'?check({period:'FT',water:4.9}):{...base,period:'FT',side:'away',lineSide:'away'},.2);
  const half=entry(league==='ucl'?passing:{...base,lineSide:'away'},.4);
  const pair=[half,full],before=structuredClone(pair);
  assert.deepEqual(selectSoccerMarketEntries(pair),[full]);
  const watched=selectSoccerMarketEntries(pair.toReversed(),[],{includeWatch:true});
  assert.equal(watched.length,2);
  const watch=watched.find(e=>e.watchOnly);
  assert.equal(watch?.quote,half.quote,'retain the original half-time quote for manual recording');
  assert.equal(watch.candidate,false);
  assert.equal(watch.executable,false);
  assert.deepEqual(pair,before,'changing the view cannot alter scores or quotes');
  const otherSide=full.quote.side==='home'?'away':'home';
  const opposite=entry({...base,side:otherSide},.1,false);
  assert.deepEqual(selectSoccerMarketEntries([full,opposite]),[full,opposite]);
  assert.deepEqual(selectSoccerMarketEntries([...pair,opposite]),[full],'do not promote a second half-time line');
  const rival=entry({...base,period:'FT',side:otherSide},.6,false);
  assert.deepEqual(selectSoccerMarketEntries([full,rival,half]),[rival,half],'only the winning full-time selection can displace the half');
  const otherLeague=createGame(league==='ucl'?'epl':'ucl');
  const other={...full,game:otherLeague,prediction:false};
  assert.deepEqual(selectSoccerMarketEntries([other,half]),[other,half]);
  const goals=['FT','HT'].map(period=>entry({...total,period,side:'under',water:.94},.1));
  assert.deepEqual(selectSoccerMarketEntries([...pair,...goals]),[full,...goals]);

  const receipt=e=>({...e.quote,id:e.stableKey,league,gameId:game.id,date:game.date,status:'OPEN'});
  const booked={...receipt(full),line:'1+50',water:.91,lineSide:'away',date:'2026-12-08'};
  const pending=new Set([soccerEntryDirectionKey(full)]);
  assert.deepEqual(selectSoccerMarketEntries([half]),[half]);
  assert.deepEqual(selectSoccerMarketEntries([half],[booked]),[],'same fixture after line and board date change');
  assert.equal(selectSoccerMarketEntries([half],[booked],{includeWatch:true})[0]?.watchOnly,true);
  assert.deepEqual(selectSoccerMarketEntries(pair,[],{pending}),[]);
  assert.equal(selectSoccerMarketEntries([half],[],{pending,includeWatch:true})[0]?.watchOnly,true);
  for(const change of [{status:'CANCELLED'},{league:otherLeague.league},{gameId:game.id+'1'},{side:otherSide}])
    assert.deepEqual(selectSoccerMarketEntries([half],[{...booked,...change}]),[half]);
  assert.deepEqual(selectSoccerMarketEntries(pair,[receipt(half)]),[full],'retain the full-time choice if half-time was recorded first');
  assert.deepEqual(selectSoccerMarketEntries(pair,[booked,receipt(half)]),[]);
  const reminder=(records,candidates=pair,inFlight)=>summarizeSoccerHighScoreBets(candidates,
    {league,date:game.date,ledgerReady:true,records,pending:inFlight});
  assert.equal(reminder([]).unbet,1);
  assert.equal(reminder([],[half],pending).state,'pending','wait for the full-time receipt even when its quote has disappeared');
  assert.equal(reminder([],[opposite],pending).unbet,1,'a pending receipt must not hold the opposite team');
  assert.equal(reminder([booked]).state,'all_bet','observations cannot trigger an unrecorded high score');
  assert.equal(reminder([booked,receipt(half)]).recorded,2,'both manually recorded directions remain visible');
  if (league==='epl') {
    const giving=check({period:'FT',line:'0-50',water:5});
    assert.equal(giving.waterReview.trialWater,4.94);
    assert.ok(giving.waterReview.secondaryTrial && giving.waterReview.secondary);
    assert.equal(soccerReviewState(game,giving).passed,true);
    const failOriginal=check({period:'FT',line:'3.5',water:.75});
    assert.equal(failOriginal.waterReview.basePassed,false);
    const entries=[failOriginal,giving].map((quote,i)=>({...pool[i],marketKey:'FT:HANDICAP',quote}));
    assert.deepEqual(selectSoccerMarketEntries(entries),[entries[1]],'original second-model gate occurs before W comparison');
    const badTrial={...giving,waterReview:{...giving.waterReview,secondaryTrial:null}};
    assert.equal(soccerReviewState(game,badTrial).passed,false);
    assert.deepEqual(selectSoccerMarketEntries([entry(badTrial,.7),full,half]),[half],
      'a failed full-time trial neither displaces the half nor promotes a runner-up');
    assert.deepEqual(selectSoccerMarketEntries([entry(failOriginal,.7),half]),[half]);
  }
}
console.log('PASS EPL/UCL water review, same-team full-time priority, receipts, reminders, no backfill, unchanged inputs');
