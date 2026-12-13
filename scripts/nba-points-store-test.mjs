import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { createLiveHistoryFixture } from './fixtures/nba-live-history-fixture.mjs';
import { NBA_LIVE_HISTORY_SCHEMA } from '../lib/nba/live-history-store.js';
import { prepareNbaForwardSchema } from '../lib/nba/forward-store.js';
import { NBA_FORWARD_MARKETS, nbaCaptureRevision } from '../lib/nba/forward-validation.js';
import { buildNbaAnalysisCapture } from '../lib/nba/analysis-journal.js';
import { analyzeNbaOpening } from '../lib/nba/opening-model.js';
import { analyzeNbaOpeningTotalsV6Released } from '../lib/nba/opening-totals-v6-release.js';
import { mergeNbaOpeningTotals } from '../lib/nba/opening-totals-integration.js';
import { applyPointsModel, pointsParameters } from '../lib/nba/points-model.js';
import { defaultTraining } from '../lib/nba/analysis-training.js';
import { quarterTraining } from '../lib/nba/quarter-training.js';
import { loadPointsHistory } from '../lib/nba/points-store.js';

const pg = new PGlite();
const query = (parts,...args) => pg.query(parts.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),args).then(r=>r.rows);
const fixture = (date, gameId) => createLiveHistoryFixture({ date, gameId, year: 2027 }).row;
const prior = fixture('2026-12-14','401999234'), target = fixture('2026-12-15','401999235');
const scheduled = row => {
  const team=({league,id,sourceId,abbreviation})=>({league,id,sourceId,abbreviation});
  return { ...row.game, home:team(row.game.home), away:team(row.game.away), status:'scheduled', completed:false };
};
const options = { game: scheduled(target), observedAt:'2026-12-15T01:00:00.000Z',
  day:'2026-12-15', now:Date.parse('2026-12-15T01:00:10Z') };
const queries = [];
async function db(parts,...args) {
  const sql = parts.join('?');
  assert.match(sql,/^(SELECT|WITH)/);
  assert.doesNotMatch(sql,/\b(INSERT|DELETE|UPDATE|CREATE|DROP|ALTER)\b/i);
  queries.push({sql,parts,args});
  return query(parts,...args);
}
const read = (overrides={}) => loadPointsHistory({ ...options, db, ...overrides });
async function insertFinal(r,created=r.capturedAt) {
  await query`INSERT INTO sports_nba_live_history_v1
    (game_id,game_date,season_year,season_type,revision,outcome_hash,captured_at,created_at,payload)
    VALUES(${r.gameId},${r.date},${r.year},${r.seasonType},${r.recordHash},${r.outcomeHash},
      ${r.capturedAt},${created},${JSON.stringify(r)})`;
}
// Generate real predictions on the same synthetic team pairing. The forecast
// never receives the final scores. Vary delivery times and market availability.
const forecasts = new Map();
function capture(r, at, keys=NBA_FORWARD_MARKETS, original=false) {
  const game=scheduled(r), date=r.date;
  if (!forecasts.has(date)) {
    const history={ regularHistory:defaultTraining.history, halfHistory:quarterTraining.history };
    const quotes={ fullTotal:{line:'210+25',overWater:.94,underWater:.94},
      fullRunline:{line:'1.5',lineSide:'away',homeWater:.95,awayWater:.95},
      firstHalfTotal:{line:'103.5',overWater:.93,underWater:.93},
      firstHalfRunline:{line:'2+50',lineSide:'home',homeWater:.95,awayWater:.95} };
    forecasts.set(date,mergeNbaOpeningTotals(analyzeNbaOpening(game,quotes,history),
      analyzeNbaOpeningTotalsV6Released(game,quotes,history),game));
  }
  const forecast=structuredClone(forecasts.get(date));
  const analysis=original?forecast:applyPointsModel(forecast,{game,observedAt:at,history:{status:'ready',rows:[],anchors:{}}});
  assert.equal(analysis.status,'ready',JSON.stringify(analysis.issues));
  for (const k of NBA_FORWARD_MARKETS) if (!keys.includes(k)) analysis.marketAnalyses[k]={status:'unavailable'};
  return buildNbaAnalysisCapture({...analysis,gameId:r.gameId,date,game,league:'NBA',
    executable:false,quoteHash:'b'.repeat(64),observedAt:at}).payload;
}
async function insertCapture(p, capturedAt=p.observedAt, revision=nbaCaptureRevision(p)) {
  await query`INSERT INTO nba_analysis_forward_v1 (revision, game_id, board_date, captured_at, payload)
    VALUES(${revision},${p.gameId},${p.date},${capturedAt},${JSON.stringify(p)})`;
  return revision;
}
try {
  assert.equal((await read()).reason,'NBA_POINTS_STORAGE_UNAVAILABLE','reader must not migrate missing tables');
  await pg.exec(NBA_LIVE_HISTORY_SCHEMA);
  await prepareNbaForwardSchema(query);
  const empty=await read({db:query});
  assert.deepEqual(empty,{status:'ready',rows:[],anchors:{}});
  const halfDay = { game: scheduled(prior), day:'2026-12-14', observedAt:'2026-12-13T16:01:00Z',
    now:Date.parse('2026-12-13T16:01:00Z') };
  queries.length=0;
  assert.deepEqual(await read(halfDay),empty);
  assert.equal(queries.length,0,'seed-only day and equal water require no storage');

  await insertFinal(prior,'2026-12-14T15:59:59.999999Z');
  const early=capture(prior,'2026-12-13T23:15:00Z',NBA_FORWARD_MARKETS,true);
  await insertCapture(early);
  await insertCapture(capture(prior,'2026-12-14T00:00:00.123121Z',['fullTotal','firstHalfRunline']));
  await insertCapture(capture(prior,'2026-12-14T00:00:00.123122Z'));
  await insertCapture(capture(prior,'2026-12-14T00:30:00Z'));
  const late=fixture('2026-12-14','401999236');
  await insertFinal(late,'2026-12-14T16:00:00.000000Z');
  await insertCapture(capture(late,'2026-12-14T00:01:00Z'));
  const seed=fixture('2026-12-13','401999237');
  await insertFinal(seed);
  await insertCapture(capture(seed,'2026-12-13T00:01:00Z'));
  await insertFinal(target);
  const [a,b]=await Promise.all([read(),read()]);
  assert.equal(a.status,'ready',a.reason);
  assert.deepEqual(a,b);
  assert.equal(queries.length,1,'one shared query per database and Taipei day');
  assert.equal(a.rows.length,4);
  const first='2026-12-14T00:00:00.123121Z', second='2026-12-14T00:00:00.123122Z';
  assert.deepEqual(Object.fromEntries(a.rows.map(r=>[r.marketKey,[r.actual,r.observedAt]])),{
    fullTotal:[230,first],fullRunline:[8,second],firstHalfTotal:[115,second],firstHalfRunline:[15,first]});
  for (const k of ['FT','FR','HT','HR']) assert.equal(pointsParameters(k,options.day,a.rows).through,prior.date);
  assert(a.rows.every(r=>r.gameId===prior.gameId && r.date===prior.date && r.availableAt==='2026-12-14T15:59:59.999999Z'));
  assert.deepEqual((await read({quotes:{fullTotal:{overWater:.95,underWater:.95}}})).anchors,{});
  assert.equal(queries.length,1);

  const quotes={fullTotal:{overWater:.96,underWater:.93},fullRunline:{awayWater:.96,homeWater:.93},
    firstHalfTotal:{overWater:.91,underWater:.91},firstHalfRunline:{awayWater:.96,homeWater:.93}};
  await insertCapture(capture(target,'2026-12-14T15:59:59.999999Z'));
  await insertCapture(capture(target,'2026-12-15T00:10:00Z',['fullTotal']),'2026-12-15T00:59:59.999999Z');
  const priorEqual=capture(target,'2026-12-15T00:20:01Z',['fullTotal']);
  priorEqual.source={quoteObservedAt:priorEqual.observedAt};
  priorEqual.observedAt='2026-12-15T00:20:00Z';
  const before=capture(target,'2026-12-15T00:15:00Z',['fullRunline'],true);
  await insertCapture(before);
  await insertCapture(priorEqual,'2026-12-15T00:20:02Z');
  const unequal=capture(target,'2026-12-15T00:30:00Z',['fullTotal']);
  unequal.quotes.fullTotal.overWater=.96;
  await insertCapture(unequal);
  await insertCapture(capture(target,'2026-12-15T00:59:00Z'),options.observedAt);
  await insertCapture(capture(target,'2026-12-15T01:01:00Z'));
  const anchored=await read({quotes});
  assert.equal(anchored.status,'ready',anchored.reason);
  assert.deepEqual(anchored.anchors,{
    fullTotal:{base:priorEqual.marketAnalyses.fullTotal.pointsAdjustment.base,observedAt:priorEqual.source.quoteObservedAt,quote:priorEqual.quotes.fullTotal},
    fullRunline:{base:before.marketAnalyses.fullRunline.quantity,observedAt:before.observedAt,quote:before.quotes.fullRunline}});
  assert.equal(queries.length,2);
  const testGame = scheduled(fixture('2026-12-16','401999239'));
  const nextDay=await read({game:testGame,day:'2026-12-16',observedAt:'2026-12-16T00:10:00Z',
    now:Date.parse('2026-12-16T00:11:00Z')});
  assert.equal(nextDay.status,'ready',nextDay.reason);
  assert(nextDay.rows.some(r=>r.gameId===late.gameId),'late arrival becomes eligible on the following day');
  assert.equal(queries.length,3);

  for (const patch of [{day:'2026-12-14'},{observedAt:'2026-12-15T01:00:11Z'},
    {observedAt:'2026-12-15T00:45:00Z'},{game:{...options.game,competitionType:'NBA_CUP_CHAMPIONSHIP'}},
    {game:{...options.game,league:'MLB'}},{game:{...options.game,neutralSite:true}},
    {game:{...options.game,status:'live'}},{now:Date.parse(options.game.startTime)}]) {
    assert.equal((await read(patch)).reason,'NBA_POINTS_CONTEXT_INVALID');
  }
  const damaged=capture(prior,'2026-12-13T23:50:00Z');
  const checkBad=async(p,revision=nbaCaptureRevision(p))=>{
    await insertCapture(p,p.observedAt,revision);
    const result=await read();
    assert.equal(result.reason,'NBA_POINTS_HISTORY_INVALID','a corrupted opening quote must not be replaced by a later pick');
    assert.equal(result.rows.length,0);
    await query`DELETE FROM nba_analysis_forward_v1 WHERE revision=${revision}`;
  };
  await checkBad(damaged,'a'.repeat(64));
  await checkBad({...damaged,source:{quoteObservedAt:'2026-12-14T00:45:00Z'}});
  await checkBad({...damaged,game:{...damaged.game,home:damaged.game.away,away:damaged.game.home}});
  const wrongPrice=structuredClone(damaged);
  wrongPrice.marketAnalyses.fullTotal.quote={...wrongPrice.quotes.fullTotal,line:'216+50'};
  await checkBad(wrongPrice);
  const wrongProof=structuredClone(damaged);
  wrongProof.marketAnalyses.fullRunline.pointsAdjustment.base+=1;
  await checkBad(wrongProof);
  await query`UPDATE sports_nba_live_history_v1 SET outcome_hash=${'a'.repeat(64)} WHERE game_id=${prior.gameId}`;
  assert.equal((await read()).reason,'NBA_POINTS_HISTORY_INVALID');
  await query`UPDATE sports_nba_live_history_v1 SET outcome_hash=${prior.outcomeHash} WHERE game_id=${prior.gameId}`;
  assert.deepEqual(await read(),a,'failed reads must not poison the daily cache');
  for (let i=0;i<24;i++) {
    const game=fixture('2026-12-14',String(401999300+i));
    await insertFinal(game);
    await insertCapture(capture(game,'2026-12-14T00:15:00Z'));
  }
  const count=queries.length;
  const paged=await read({db:(...args)=>db(...args)});
  assert.equal(paged.rows.length,100,'all four markets per game across page boundaries');
  assert.equal(new Set(paged.rows.map(r=>r.gameId)).size,25);
  assert.equal(queries.length-count,2);
  console.log('NBA points history: verified game/quote identity, four markets, per-day cutoff, equal anchors, cache and failure recovery PASS');
} finally {
  await pg.close();
}
