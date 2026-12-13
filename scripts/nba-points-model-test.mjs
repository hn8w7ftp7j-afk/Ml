import assert from 'node:assert/strict';
import { validOpeningResult } from '../lib/nba/analysis-job-display.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';
import { analyzeNbaOpeningTotalsV6Released } from '../lib/nba/opening-totals-v6-release.js';
import { mergeNbaOpeningTotals } from '../lib/nba/opening-totals-integration.js';
import { defaultTraining } from '../lib/nba/analysis-training.js';
import { quarterTraining } from '../lib/nba/quarter-training.js';
import { ESPN_NBA_TEAMS } from '../lib/nba/identity.js';

// Reader and game deliberately fall on different Taipei dates. No client
// timestamp or game-day snapshot may advance the training cutoff.
const date = '2026-12-14', observedAt = '2026-12-13T14:00:00.000Z';
const team = id => ({ id: 'nba:espn:team:' + id, sourceId: String(id), abbreviation: ESPN_NBA_TEAMS[id], league: 'NBA' });
const game = { league: 'NBA', id: 'nba:espn:game:401999001', sourceId: '401999001', gamePk: 401999001,
  taipeiDate: date, season: { year: 2027, type: 'regular' }, seasonType: 'regular', away: team(20), home: team(18),
  neutralSite: false, startTime: '2026-12-13T23:00:00Z', status: 'scheduled', completed: false, timeConfirmed: true };
const quotes = { fullTotal: { line: '216+50', overWater: .94, underWater: .94 },
  fullRunline: { line: '1.5', lineSide: 'away', awayWater: .95, homeWater: .95 },
  firstHalfTotal: { line: '103.5', overWater: .93, underWater: .93 },
  firstHalfRunline: { line: '2+50', lineSide: 'home', awayWater: .95, homeWater: .95 } };
const history = { regularHistory: defaultTraining.history, halfHistory: quarterTraining.history };
const base = mergeNbaOpeningTotals(analyzeNbaOpening(game, quotes, history),
  analyzeNbaOpeningTotalsV6Released(game, quotes, history), game);
assert.ok(validOpeningResult(base, date));
import { applyPointsModel, pointsParameters, projectPoints } from '../lib/nba/points-model.js';
import { evaluateWeightedContract, parseCreditLine } from '../lib/nba/analysis-core/credit-total.js';
const original=structuredClone(base);
const context={game,observedAt,history:{status:'ready',rows:[],anchors:{}}};
const output=applyPointsModel(base,context);
assert.deepEqual(base,original);
assert.equal(output.pointsVersion,'nba-points-v1');
assert(validOpeningResult(JSON.parse(JSON.stringify(output)),date));
assert.equal(applyPointsModel(output,context),output);
for(const patch of [{league:'MLB'},{seasonType:'postseason'},{neutralSite:true},{season:{year:2028}}])
  assert.equal(applyPointsModel(base,{...context,game:{...game,...patch}}),base);
for(const at of ['2026-12-12T15:59:59Z',game.startTime])
  assert.equal(applyPointsModel(base,{...context,observedAt:at}),base);
const offline=applyPointsModel(base,{game,observedAt,history:{status:'unavailable',reason:'TEST'}});
assert.equal(offline.pointsCalibration.history,'seedOnly');
assert(offline.issues.some(i=>i.code==='NBA_POINTS_SEED_ONLY'));
const q=output.marketAnalyses.fullTotal.pointsAdjustment;
const input={k:'FT',base:q.base,phase:q.phase,parameters:pointsParameters('FT',q.day,[]),
  observedAt,quote:{...quotes.fullTotal,underWater:.96}};
const anchor={quote:quotes.fullTotal,observedAt:'2026-12-13T13:59:00Z',base:q.base};
assert.equal(projectPoints({...input,anchor}).reference,'priorEqual');
for(const edit of [{observedAt},{base:q.base+.1},{observedAt:'2026-12-12T15:00:00Z'},{quote:input.quote}])
  assert.equal(projectPoints({...input,anchor:{...anchor,...edit}}).reference,'implied');
for(const [marketKey,k,actual] of [['fullRunline','FR',6],['firstHalfRunline','HR',0],['fullTotal','FT',228],['firstHalfTotal','HT',114]]){
  const market=output.marketAnalyses[marketKey];
  const row={date,observedAt,availableAt:'2026-12-14T05:01:00Z',gameId:game.id,actual,marketKey,market};
  const day='2026-12-15',params=pointsParameters(k,day,[row]);
  assert.equal(params.through,date);
  assert.equal(params.localCount,pointsParameters(k,day,[]).localCount+1);
  assert.throws(()=>pointsParameters(k,day,[row,row]),/CHRONOLOGY/);
  assert.throws(()=>pointsParameters(k,day,[{...row,availableAt:'2026-12-14T16:00:00Z'}]),/CHRONOLOGY/);
  const broken=structuredClone(output);
  broken.marketAnalyses[marketKey].pointsAdjustment.pooledCenter+=1;
  broken.marketAnalyses[marketKey].pointsAdjustment.localCenter+=1;
  assert(!validOpeningResult(broken,date));
}
function value(n,line,ot) {
  return evaluateWeightedContract(n,[{date:'2026-12-11',error:0}],parseCreditLine(line,'spread'),
    {positive:.95,negative:.95},date,365,.015,ot).positive;
}
assert.equal(value(.1,'PK',false).pushProbability,1);
assert.equal(value(.1,'PK',true).winProbability,1);
assert.equal(value(-.1,'PK',true).lossProbability,1);
assert.equal(value(0,'PK',true).winProbability,.5);
assert.equal(value(1,'1',true).pushProbability,1);
console.log('PASS points model scope, date, per-market rolling fit, evidence, anchors, unavailable history, NBA OT and spread push');
