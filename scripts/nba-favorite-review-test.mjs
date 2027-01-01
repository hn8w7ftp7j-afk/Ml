import assert from 'node:assert/strict';
import { favoriteSchedule, reviewNbaFavorite } from '../lib/nba/favorite-review.js';
import { loadNbaAnalysisBoard } from '../lib/nba/analysis-board.js';
import { loadNbaPreviousGames } from '../lib/nba/live-history-store.js';
import { loadNbaAnalysis } from '../lib/nba/analysis-service.js';
import { createLiveHistoryFixture } from './fixtures/nba-live-history-fixture.mjs';
const date = '2027-01-02', observedAt = '2027-01-02T00:00:00.000Z', now = Date.parse(observedAt);
const team = id => ({id:'nba:espn:team:'+id, sourceId:String(id), league:'NBA'});
const game = { id:'nba:espn:game:401999001', sourceId:'401999001', league:'NBA', seasonType:'regular',
  season:{year:2027}, taipeiDate:date, neutralSite:false, startTime:'2027-01-02T01:00:00.000Z',
  home:team(5), away:team(18), status:'scheduled', timeConfirmed:true, completed:false };
const past = (teamId, days, id) => ({gameId:'nba:espn:game:'+id, homeId:teamId, awayId:team(12).id,
  year:2027, seasonType:'regular', date:new Date(Date.parse(date)-days*86400000).toISOString().slice(0,10)});
const history = [past(game.home.id,2,100),past(game.away.id,1,101)];
const run = (s, side='home', line='4-25', key='fullRunline', target=game) =>
  reviewNbaFavorite(target, key, side, {lineSide:'home',line}, s);
const proof = favoriteSchedule(game,history);
const frozen = {
  home:[0.383753,0.460375,0.538917],
  away:[0.582730,0.516112,0.448918],
};
for (const side of ['home','away']) for (const diff of [-1,0,1]) {
  const basis = favoriteSchedule(game, [past(game[side].id,2+diff,100),past(game[side==='home'?'away':'home'].id,2,101)]);
  const quote={line:'0-25',lineSide:side};
  const a=reviewNbaFavorite(game,'fullRunline',side,quote,basis);
  assert.ok(Math.abs(a.probability-frozen[side][diff+1])<1e-6);
  assert.equal(a.observationOnly, frozen[side][diff+1]<.5);
  assert.equal(reviewNbaFavorite(game,'fullRunline',side==='home'?'away':'home',quote,basis), null);
}
assert.equal(run(proof).status,'retain');
assert.equal(run(proof,'away'),null);
for(const line of ['0平','PK','0','invalid'])assert.equal(run(proof,'home',line),null);
for(const key of ['fullTotal','firstHalfTotal','firstHalfRunline'])assert.equal(run(proof,'home','3平',key),null);
for(const change of [{league:'MLB'},{league:'NHL'},{seasonType:'preseason'},{seasonType:'postseason'},
  {neutralSite:true},{competitionType:'NBA_CUP_CHAMPIONSHIP'},{season:{year:2028}},{taipeiDate:'2027-01-01'}])
  assert.equal(run(proof,'home','4平','fullRunline',{...game,...change}),null);
const noise = [past(game.home.id,0,106),past(game.home.id,-1,107),past(game.home.id,5,108),
  ...[{league:'NPB'},{year:2026},{seasonType:'preseason'},{gameId:game.id},{competitionType:'NBA_CUP_CHAMPIONSHIP'}]
    .map(change=>({...past(game.home.id,1,109),...change}))];
assert.deepEqual(favoriteSchedule(game,[...noise,...history].reverse()),proof);
for(const evidence of [null, {...proof,version:'wrong'}, {...proof,gameId:'nba:espn:game:10'},
  {...proof,home:proof.away}, {...proof,home:{...proof.home,date}}, favoriteSchedule(game,history.slice(1)),
  favoriteSchedule(game,[...history,past(game.home.id,2,110)])]) {
  assert.equal(run(evidence).status,'unknown');assert.equal(run(evidence).observationOnly,true);
}
const {row} = createLiveHistoryFixture({date:'2027-01-01',year:2027});
const raw = {revision:row.recordHash,payload:row}, input={beforeDate:date,seasonYear:2027};
const [prev]=await loadNbaPreviousGames(input,{sql:async()=>[raw],now});
assert.equal(prev.gameId,row.gameId);
await assert.rejects(loadNbaPreviousGames(input,{sql:async()=>[{...raw,revision:'bad'}],now}));
await assert.rejects(loadNbaPreviousGames({...input,beforeDate:row.date},{sql:async()=>[raw],now}));
const quote = {league:'NBA', captureKey:'fixture',boardDate:date,boardTime:'09:00',away:game.away,home:game.home,
  marketStatus:'open', fullTotal:{line:'220+50',overWater:.94,underWater:.96},fullRunline:{line:'5平',lineSide:'home',homeWater:.95,awayWater:.95}};
const options={now,loadSchedule:async()=>({league:'NBA',status:'ready',qa:{status:'WARNING'},data:{games:[game]},sources:[]}),
  loadReader:async()=>({league:'NBA',boardDate:date, observedAt, pageActivityAt:observedAt, games:[quote],gameCount:1})};
const board=await loadNbaAnalysisBoard(date,{...options,loadPreviousGames:async query=>{assert.deepEqual(query,input);return history;}});
assert.deepEqual(board.rows[0].favoriteSchedule,proof);
const failed=await loadNbaAnalysisBoard(date,{...options,loadPreviousGames:async()=>{throw Error('unavailable');}});
assert.equal(failed.favoriteScheduleStatus,'unavailable');
assert.deepEqual(failed.tasks,board.tasks);assert.equal(board.tasks.length,1);
let reads=0;
const hanging={...options,previousGamesTimeoutMs:10,loadPreviousGames:()=>{reads++;return new Promise(()=>{});}};
const quick=await loadNbaAnalysisBoard(date,{...hanging,tasksOnly:true});
assert.equal(reads,0);assert.deepEqual(quick.tasks,board.tasks);
const timeout=await loadNbaAnalysisBoard(date,hanging);
assert.equal(reads,1);assert.equal(timeout.favoriteScheduleStatus,'unavailable');
assert.deepEqual(timeout.tasks,board.tasks);
const capture=await loadNbaAnalysis({date,id:game.sourceId,observedAt},{...options,trainingData:{history},
  analyzeModel:()=>({status:'ready'}),saveCapture:async a=>({persisted:!!a.favoriteSchedule})});
assert.equal(capture.status,'ready');assert.equal(capture.persistence.persisted,true);
assert.deepEqual(capture.favoriteSchedule,proof);
console.log('PASS NBA full-game favorite schedule: 6 frozen probabilities, isolation, prior dates, board, storage and analysis');
