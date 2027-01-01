import assert from 'node:assert/strict';
import {analyzeNbaRegularMarkets,regularMarket,marginInnovations} from '../lib/nba/regular-markets.js';
import {defaultTraining} from '../lib/nba/analysis-training.js';
import {quarterTraining} from '../lib/nba/quarter-training.js';
import {analyzeNbaModel} from '../lib/nba/analysis-model.js';
import {nbaMarketScore} from '../lib/nba/market-score.js';
import {staleNbaSpreadKey,validRegularResult,nbaResultQuoteCurrent,mergeNbaAnalysisResults} from '../lib/nba/analysis-job-display.js';
import {nbaMarketDisplayState} from '../lib/nba/market-display-state.js';
import {buildNbaShadowRanking,buildNbaPreviousRanking,buildNbaShadowOrder,buildNbaBetReminder} from '../lib/nba/shadow-ranking.js';
const h=defaultTraining.history.find(r=>r.date>='2026-04-01'&&r.seasonType==='regular');
const game={id:h.gameId,sourceId:h.gameId.split(':').at(-1),league:'NBA',taipeiDate:h.date,season:{year:h.year,type:h.seasonType},seasonType:h.seasonType,home:{id:h.homeId},away:{id:h.awayId},neutralSite:h.neutralSite,startTime:h.date+'T20:00:00Z'};
const total={line:'220+50',overWater:.94,underWater:.96},spread={line:'4-50',lineSide:'home',homeWater:.95,awayWater:.95};
const quotes={fullTotal:total,fullRunline:spread,firstHalfTotal:{...total,line:'110+50'},firstHalfRunline:{...spread,line:'2-50'}};
const result=analyzeNbaRegularMarkets(game,quotes);
assert.equal(result.status,'ready');assert.equal(validRegularResult(result,h.date),true);
for(const [key,m] of Object.entries(result.marketAnalyses)){assert.equal(m.status,'ready',key);for(const side of Object.values(m.sides)){assert.ok(nbaMarketScore(side));assert.equal(side.scoreEvidence.blocks.length,3);}}
const old=analyzeNbaModel(game,total);assert.deepEqual(result.prediction,old.prediction);assert.deepEqual(result.assessment,old.assessment);assert.ok(Math.abs(result.regularAnalysis.halfTotal-result.prediction.baseTotal/2)>.1);
const halfOnly=analyzeNbaRegularMarkets(game,{firstHalfTotal:quotes.firstHalfTotal});assert.equal(halfOnly.status,'ready');assert.equal(halfOnly.marketAnalyses.fullTotal.status,'unavailable');assert.equal(halfOnly.marketAnalyses.firstHalfTotal.status,'ready');
const unsupported=analyzeNbaRegularMarkets(game,{...quotes,fullTotal:{...total,line:'220.25'}});assert.equal(unsupported.status,'ready');assert.equal(unsupported.marketAnalyses.fullTotal.status,'blocked');assert.equal(unsupported.marketAnalyses.fullRunline.status,'ready');
const future=r=>r.date>=h.date;const poison=r=>future(r)?{...r,homeScore:999,awayScore:999,homeHalf:999,awayHalf:999,rawHome:999,rawAway:999,error:999,total:999,margin:999}:r;
const trainingData={...defaultTraining,history:defaultTraining.history.map(poison),pairedResiduals:defaultTraining.pairedResiduals.map(poison),observations:defaultTraining.observations.map(poison)};
const halfTraining={...quarterTraining,history:quarterTraining.history.map(poison),pairedResiduals:quarterTraining.pairedResiduals.map(poison),observations:quarterTraining.observations.map(poison)};
assert.deepEqual(analyzeNbaRegularMarkets(game,quotes,{trainingData,halfTraining}),result);
const bad=structuredClone(quarterTraining);bad.provenance.sourceArchiveSha256='bad';const failHalf=analyzeNbaRegularMarkets(game,quotes,{halfTraining:bad});assert.equal(failHalf.marketAnalyses.firstHalfTotal.status,'insufficient');assert.equal(failHalf.marketAnalyses.fullRunline.status,'ready');
const residuals=[{date:'2026-01-01',error:2},{date:'2026-01-02',error:-2}];assert.throws(()=>regularMarket('fullTotal',total,220,Array(50).fill({date:h.date,error:2}),h.date));
const rs=Array.from({length:60},(_,i)=>({date:`2026-03-${String(i%28+1).padStart(2,'0')}`,error:i%2?3:-3}));
const home=regularMarket('fullRunline',spread,4,rs,h.date);const away=regularMarket('fullRunline',{...spread,lineSide:'away'},-4,rs.map(r=>({...r,error:-r.error})),h.date);assert.deepEqual(home.sides.home,away.sides.away);
const side=structuredClone(result.marketAnalyses.fullTotal.sides.over);side.scoreEvidence.blocks[1]={...side.scoreEvidence.blocks[0]};assert.equal(nbaMarketScore(side),null);
const incomplete=regularMarket('fullTotal',total,220,rs,h.date);assert.equal(incomplete.sides.over.robustExpectedNet,null);assert.equal(nbaMarketScore(incomplete.sides.over),null);
const pair=[{gameId:'a',date:'2026-01-01',year:2026,seasonType:'regular',rawHome:2,rawAway:1},{gameId:'b',date:'2026-01-01',year:2026,seasonType:'regular',rawHome:100,rawAway:0}];assert.equal(marginInnovations(pair)[0].error,1);
const observedAt=h.date+'T19:59:00Z',now=Date.parse(observedAt),payload={...result,league:'NBA',gameId:h.gameId,date:h.date,observedAt};
const row={game,quote:quotes,result:payload,observedAt,canAnalyze:true};assert.equal(nbaResultQuoteCurrent(row,now),true);assert.equal(buildNbaShadowRanking([row],h.date,now).entries.length,8);
assert.equal(nbaResultQuoteCurrent({...row,quote:{...quotes,firstHalfTotal:{...quotes.firstHalfTotal,overWater:.9}}},now),false);
const merged=mergeNbaAnalysisResults({league:'NBA',date:h.date,results:[{ok:true,task:{nbaQuery:{id:game.sourceId,date:h.date,observedAt},game:{...game,gamePk:Number(game.sourceId)}},payload}]},[row],h.date);assert.equal(merged.length,1);
const newYear=analyzeNbaRegularMarkets({...game,season:{year:2027,type:'regular'},taipeiDate:'2026-10-25'},quotes);assert.equal(newYear.status,'insufficient');
console.log('NBA four-market PASS: actual quarter scores, old-total numerical parity, independent quote gates, favorite reversal, temporal isolation, stress evidence, ranking and stale half quote rejection; new-season insufficient remains honest.');

// Three complete, non-overlapping windows with known relative weights 1:2:4.
// Small positive/negative projections map to a one-point final margin.
// Exact zero divides the mass equally, leaving the total sample size intact.
const otDate = '2026-04-01';
const otRows = [.2, 0, -.2].flatMap((error, index) => Array.from({length: 30}, () => ({
  date: new Date(Date.parse(otDate) - [70, 40, 10][index] * 86400000).toISOString().slice(0, 10), error,
})));
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} versus ${expected}`);
const checkPrice = (value, percentages) => {
  const [a, b, c] = percentages;
  near(value.expectedNet, (a + 2 * b + 4 * c) / 7);
  near(value.robustExpectedNet, Math.min(a, b, c));
  assert.equal(value.scoreEvidence.blocks.length, 3);
  value.scoreEvidence.blocks.forEach((block, index) => {
    assert.equal(block.samples, 30);
    near(block.expectedNet, percentages[index]);
  });
  assert.ok(nbaMarketScore(value));
};
const otQuote = line => ({...spread, line});
for (const line of ['0', 'PK', '0-50', '0.5', '1平', '1+50', '1-50', '1.5']) {
  const quote = otQuote(line);
  const full = regularMarket('fullRunline', quote, 0, otRows, otDate);
  const reverse = regularMarket('fullRunline', {...quote, lineSide: 'away'}, 0,
    otRows.map(r => ({...r, error: -r.error})), otDate);
  assert.deepEqual(full.sides.home, reverse.sides.away);
  assert.deepEqual(full.sides.away, reverse.sides.home);
  const half = regularMarket('firstHalfRunline', quote, 0, otRows, otDate);
  assert.equal(full.samples, 90);
  if (line === '1-50' || line === '1.5') assert.equal(full.sides.away.winProbability, 1);
  near(full.effectiveN, half.effectiveN);
  const {home: fav, away: dog} = full.sides;
  assert.equal(fav.scoreEvidence.fullMarginVersion, 'nba-regular-full-margin-ot-v1');
  assert.equal(dog.scoreEvidence.fullMarginVersion, fav.scoreEvidence.fullMarginVersion);
  assert.equal(half.sides.home.scoreEvidence.fullMarginVersion, undefined);
  const atOne = ({'1平': 0, '1+50': .5, '1-50': -.5, '1.5': -1})[line] ?? 1;
  const net = fraction => 100 * fraction * (fraction > 0 ? .965 : .985);
  for (const [side, sign] of [[fav, 1], [dog, -1]]) {
    const win = net(sign * atOne), lose = net(-sign);
    checkPrice(side, [win, (win + lose) / 2, lose]);
    near(side.pushProbability, atOne === 0 ? 2/7 : 0);
    near(side.winProbability + side.pushProbability + side.lossProbability, 1);
  }
  // Unlike a final, a tied half can settle a line at 0 or with a credit tail.
  near(half.sides.home.pushProbability, line === '0' || line === 'PK' ? 1 : 0);
  near(half.sides.home.expectedNet, net(line === '0' || line === 'PK' ? 0 : line === '0-50' ? -.5 : -1));
}
assert.equal(result.marketAnalyses.fullTotal.sides.over.scoreEvidence.fullMarginVersion, undefined);

// Do not invalidate a saved historical result. Only the possibly changed
// spread needs reanalysis. Other markets are still eligible for live use.
for (const line of ['0', '0.5', '1-50', '1.5', '4平']) {
  const quote = {...quotes, fullRunline: otQuote(line)};
  const fresh = analyzeNbaRegularMarkets(game, quote);
  const updated = {...row, quote, result: {...payload, ...fresh}};
  assert.equal(buildNbaShadowRanking([updated], h.date, now).entries.length, 8);
  const archived = structuredClone(updated);
  for (const value of Object.values(archived.result.marketAnalyses.fullRunline.sides))
    delete value.scoreEvidence.fullMarginVersion;
  assert.ok(validRegularResult(archived.result, h.date));
  const stale = ['0', '0.5', '1-50'].includes(line);
  assert.equal(staleNbaSpreadKey(archived.result), stale ? 'fullRunline' : null);
  assert.equal(nbaMarketDisplayState(archived, 'fullRunline', now).matches, !stale);
  assert.equal(nbaMarketDisplayState(archived, 'firstHalfRunline', now).matches, true);
  const ranking = buildNbaShadowRanking([archived], h.date, now);
  assert.equal(ranking.entries.length, stale ? 6 : 8);
  assert.equal(buildNbaShadowRanking([archived], h.date, now, 'fullRunline').pendingGames, stale ? 1 : 0);
  const previous = buildNbaPreviousRanking([archived], h.date, now).entries;
  assert.equal(previous.length, stale ? 2 : 0);
  assert.ok(previous.every(entry => entry.marketKey === 'fullRunline' && entry.requiresReanalysis));
  assert.equal(buildNbaShadowOrder(previous).length, 0);
  if (stale) assert.ok(buildNbaBetReminder([archived], h.date, now).candidates.every(entry => entry.marketKey !== 'fullRunline'));
}
console.log('NBA regular OT PASS: exact and rounded ties, partial win/loss, real one-point pushes, both directions, all stress windows, half isolation, historical capture and refresh.');
