import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { loadAnalystSource } from '../lib/analyst-source.js';
import { NBA_SETTLEMENT_VERSION, nbaManualContractHash } from '../lib/nba/manual-bet-settlement.js';
import { NBA_FORWARD_VERSION } from '../lib/nba/forward-validation.js';
import { SOCCER_FORWARD_VERSION } from '../lib/soccer/forward-validation.js';
import { soccerManualContractHash } from '../lib/soccer/manual-settlement.js';

const pg = new PGlite();
const db = { query:async (sql, args) => {
  assert.match(sql.trim(),/^(WITH|SELECT)\s/);
  return (await pg.query(sql,args)).rows;
}};
const recordedAt = '2026-12-01T01:00:00.000Z', startTime = '2026-12-01T02:00:00.000Z';
const settledAt = '2026-12-01T05:00:00.000Z', now = Date.parse('2026-12-02T00:00:00Z');
const load = () => loadAnalystSource({db,now});
const insert = (table, row) => pg.query('INSERT INTO ' + table + ' (' + Object.keys(row).join(',') + ') VALUES ('
  + Object.keys(row).map((_,i) => '$' + (i+1)).join(',') + ')',Object.values(row));

try {
  await pg.exec(`
    CREATE TABLE nba_manual_bet_records_v1 (id text, board_date text, payload jsonb, recorded_at timestamptz);
    CREATE TABLE nba_manual_bet_settlements_v1 (record_id text, payload jsonb, settled_at timestamptz);
    CREATE TABLE sports_soccer_manual_records_v1 (id text, league text, board_date date, payload jsonb, recorded_at timestamptz);
    CREATE TABLE sports_soccer_settlement_events_v1 (record_id text, event_type text, payload jsonb, created_at timestamptz);
    CREATE TABLE sports_soccer_account_settlement_amendments_v1 (record_id text, revision integer, payload jsonb);
    CREATE TABLE baseball_private_bets_v2 (id text, league text, game_pk bigint, status text, payload jsonb, placed_at timestamptz, updated_at timestamptz);
    CREATE TABLE baseball_analysis_direction_results (direction_result_id text,league_id text,external_game_id bigint,game_number int,
      away_team text,home_team text,game_start timestamptz,analysis_as_of timestamptz,market text,slot_id text,period text,pick text,
      line_text text,water numeric,stake_basis numeric,score numeric,qa_status text,model_ev numeric,robust_ev numeric,model_version text,
      bet_eligible boolean,status text,created_at timestamptz);
    CREATE TABLE baseball_analysis_direction_settlements (direction_result_id text,settlement_id text,settled_at timestamptz,created_at timestamptz,
      status text,outcome text,selected_period text,net_profit numeric,selected_home_runs numeric,selected_away_runs numeric);
    CREATE TABLE nba_analysis_forward_v1 (game_id text,revision text,board_date text,captured_at timestamptz,payload jsonb);
    CREATE TABLE nba_forward_attempts_v1 (game_id text,attempted_at timestamptz,payload jsonb);
    CREATE TABLE nba_forward_evaluations_v1 (game_id text,revision text,market_key text,observation_key text,contract_hash text,payload jsonb);
    CREATE TABLE sports_soccer_forward_captures_v1 (capture_id text,league text,game_id text,period text,model_hash text,analysis_revision text,
      captured_at timestamptz,board_date date,variant text,protocol_version text,capture_sequence bigint);
    CREATE TABLE sports_soccer_analysis_v1 (league text,game_id text,analysis_hash text,payload jsonb);
    CREATE TABLE sports_soccer_forward_result_checks_v1 (capture_id text,checked_at timestamptz,check_id text,payload jsonb);`);
  assert.deepEqual(await load(), {rows:[],issues:[]});
  const a = { id:'11111111-1111-4111-8111-111111111111', gameId:'nba:espn:game:123', date:'2026-12-01', status:'OPEN', recordedAt,
    startTime, water:.94, stake:10000, marketKey:'firstHalfTotal', side:'over', line:'110+25', home:'Celtics',away:'Lakers',note:'secret' };
  await insert('nba_manual_bet_records_v1',{id:a.id,board_date:a.date,payload:a,recorded_at:recordedAt});
  await insert('nba_manual_bet_settlements_v1',{record_id:a.id,settled_at:settledAt,payload:{
    contractHash:nbaManualContractHash(a),version:NBA_SETTLEMENT_VERSION, status:'SETTLED', scores:{away:51,home:59,period:'FIRST_HALF'},
    fraction:.25, result:'PARTIAL_WIN', effectiveStake:2500, rebate:37.5, profit:2387.5, settledAt,
    evidenceStatus:'MANUAL_CONTRACT_VERIFIED_OFFICIAL_RESULT' }});
  const b = { ...a, id:'22222222-2222-4222-8222-222222222222', league:'epl', gameId:'soccer:epl:123', kind:'TOTAL',line:'3平',period:'FT',
    home:'Arsenal',away:'Liverpool' };
  await insert('sports_soccer_manual_records_v1',{id:b.id,league:'epl',board_date:b.date,payload:b,recorded_at:recordedAt});
  await insert('sports_soccer_settlement_events_v1',{record_id:b.id,created_at:settledAt,event_type:'SETTLEMENT',payload:{
    source:'SELF_REPORTED_USER_CONFIRMED', version:'SOCCER-ACCOUNT-SELF-REPORT-v1',rebateTreatment:'INCLUDED',contractHash:soccerManualContractHash(b),
    stake:b.stake,profit:200,status:'SETTLED',settledAt}});
  await insert('sports_soccer_account_settlement_amendments_v1',{record_id:b.id,revision:1,payload:{action:'CORRECT',recordedAt:settledAt,profit:-35}});
  const d = { direction_result_id:'directionA',league_id:'MLB',external_game_id:123,game_number:1,away_team:'A',home_team:'B',
    game_start:startTime,analysis_as_of:recordedAt,market:'全場大小',slot_id:'FULL_TOTAL_UNDER',period:'FULL_GAME',pick:'小7平',line_text:'7平',
    water:.92,stake_basis:10000,score:6.2,qa_status:'CHECK',model_ev:.02,robust_ev:.01,model_version:'fixture',bet_eligible:false,status:'CALCULATED' };
  await insert('baseball_analysis_direction_results',d);
  for (const n of [0,1]) await insert('baseball_analysis_direction_settlements',{direction_result_id:d.direction_result_id,
    settlement_id:'settled'+n,settled_at:new Date(Date.parse(settledAt)+n),status:'SETTLED',outcome:n ? 'LOSS' : 'WIN',
    selected_period:'FULL_GAME',net_profit:n ? -9850 : 9350,selected_home_runs:3,selected_away_runs:n ? 5 : 2});
  const ng = { league:'NBA', id:a.gameId, startTime, away:{name:a.away},home:{name:a.home} };
  const evalNba = { version:NBA_FORWARD_VERSION, gameId:a.gameId, marketKey:a.marketKey, observationKey:NBA_FORWARD_VERSION+'|'+a.gameId+'|'+a.marketKey,
    revision:'NBA1',contractHash:'native',capturedAt:recordedAt,startTime,captureBeforeTipoff:true,isActualBet:false,status:'EVALUATED',
    evaluatedAt:settledAt,unitStake:1,originalQuote:{line:a.line,overWater:.94,underWater:.91},scores:{away:51,home:59},
    outcomes:[{side:'over',fraction:.25,water:.94,unitProfit:.23875,result:'PARTIAL_WIN',binaryWinOutcome:1,brier:.16,predictedWinProbability:.6,
      selection:{frozen:true,W:2.5,R:1,S:6.5,selected:false}},
      {side:'under',fraction:-.25,water:.91,unitProfit:-.24625,result:'PARTIAL_LOSS',binaryWinOutcome:0,brier:.16,predictedWinProbability:.4}] };
  await insert('nba_analysis_forward_v1',{game_id:a.gameId,revision:'NBA1',board_date:a.date,captured_at:recordedAt,payload:{game:ng}});
  await insert('nba_forward_evaluations_v1',{game_id:a.gameId,revision:'NBA1',market_key:a.marketKey,observation_key:evalNba.observationKey,
    contract_hash:'native',payload:evalNba});
  const sg = { league:b.league, id:b.gameId, startTime, away:{name:b.away}, home:{name:b.home} };
  await insert('sports_soccer_forward_captures_v1',{capture_id:'soc1',league:b.league,game_id:b.gameId,period:'REGULATION_FT',
    model_hash:'baseline',analysis_revision:'sc1',captured_at:recordedAt,board_date:b.date,variant:'BASELINE',protocol_version:SOCCER_FORWARD_VERSION,capture_sequence:1});
  await insert('sports_soccer_analysis_v1',{league:b.league,game_id:b.gameId,analysis_hash:'sc1',payload:{evidence:{game:sg}}});
  assert.equal((await load()).rows.find(r=>r.id==='soccer-forward:soc1').reason,'NO_CHECK');
  await insert('sports_soccer_forward_result_checks_v1',{capture_id:'soc1',checked_at:settledAt,check_id:'waiting',payload:{status:'PENDING',reason:'RESULT_ENDPOINTS_DISAGREE'}});
  assert.equal((await load()).rows.find(r=>r.id==='soccer-forward:soc1').reason,'RESULT_ENDPOINTS_DISAGREE');
  const evalSoccer = { version:SOCCER_FORWARD_VERSION,status:'EVALUATED',league:b.league,gameId:b.gameId,period:'REGULATION_FT',
    captureId:'soc1',captureSequence:'1',revision:'sc1',variant:'BASELINE',modelHash:'baseline',startTime,capturedAt:recordedAt,evaluatedAt:settledAt,
    actualScore:{away:2,home:1},actualOutcome:'away',probabilities:{home:.3,draw:.2,away:.5},brier:.38,resultHash:'one' };
  const addCheck = evaluation => insert('sports_soccer_forward_result_checks_v1',{capture_id:'soc1',check_id:evaluation.resultHash,
    checked_at:settledAt,payload:{status:'EVALUATED',evaluation}});
  await addCheck(evalSoccer);
  const result = await load();
  assert.deepEqual(result.issues,[]);
  assert.equal(result.rows.length,6);
  assert.equal(JSON.stringify(result).includes('secret'),false);
  assert.deepEqual(await load(),result);
  const [nba,soccer,baseball,over,under,forecast] = result.rows;
  assert.equal(nba.outcome,'HALF_WIN'); assert.equal(nba.netProfit,2387.5); assert.equal(nba.winFraction,.25);
  assert.equal(nba.awayScore,51); assert.equal(nba.score,null); assert.equal(nba.direction,'OVER');
  assert.equal(soccer.selfReported,true); assert.equal(soccer.netProfit,-35); assert.equal(soccer.outcome,null);
  assert.equal(baseball.source,'ANALYSIS'); assert.equal(baseball.netProfit,-9850); assert.equal(baseball.weightedEV,.02);
  assert.equal(over.weightedEV,.025); assert.equal(over.robustEV,.01); assert.equal(under.score,null);
  assert.equal(forecast.brier,.38); assert.equal(forecast.predictedAway,.5); assert.equal(forecast.netProfit,null);
  await addCheck({...evalSoccer,resultHash:'two'});
  assert.equal((await load()).rows.find(r=>r.id===forecast.id).status,'SETTLED');
  await addCheck({...evalSoccer,resultHash:'three',actualScore:{home:1,away:3}});
  await insert('sports_soccer_account_settlement_amendments_v1',{record_id:b.id,revision:2,payload:{action:'REVOKE'}});
  await pg.exec("UPDATE nba_manual_bet_records_v1 SET payload=payload || '{\"status\":\"CANCELLED\"}'::jsonb");
  const changed = await load();
  assert.equal(changed.rows.some(r=>r.id===nba.id),false);
  assert.equal(changed.rows.find(r=>r.id===soccer.id).status,'OPEN');
  assert.equal(changed.rows.find(r=>r.id===forecast.id).status,'MANUAL_REVIEW');
  const ticket = { id:'trusted',league:'MLB',gamePk:123,gameNumber:1,away:'A',home:'B',market:d.market,pick:d.pick,
    gameDate:startTime,placedAt:recordedAt,status:'SETTLED',stake:10000,water:.92,weightedEV:.02,robustEV:.01,
    readerEvidenceStatus:'SERVER_VERIFIED_CURRENT_READER',pitEvidenceVerified:true,pitPredictionStatus:'IMMUTABLE_PIT_VERIFIED',
    resultSnapshot:{final:true,selectedPeriod:'FULL_GAME',selectedAwayRuns:5,selectedHomeRuns:3},
    settlement:{settledAt,outcome:'LOSS',netProfit:-9850,winFraction:0,lossFraction:1} };
  for (const payload of [ticket,{...ticket,id:'legacy',pitEvidenceVerified:false}]) {
    await insert('baseball_private_bets_v2',{id:payload.id,league:ticket.league,game_pk:123,status:ticket.status,
      placed_at:recordedAt,updated_at:settledAt,payload});
  }
  const final = await load();
  assert.deepEqual(final.issues,[]);
  const trusted = final.rows.find(r=>r.id==='baseball:trusted'), legacy = final.rows.find(r=>r.id==='baseball:legacy');
  assert.equal(trusted.gameId,baseball.gameId); assert.equal(trusted.status,'SETTLED');
  assert.equal(legacy.status,'MANUAL_REVIEW'); assert.equal(legacy.netProfit,null); assert.equal(legacy.weightedEV,null);
  assert.equal((await loadAnalystSource({db,now:now+31*86400000})).rows.length,0);
  await pg.exec('DROP TABLE nba_manual_bet_records_v1');
  const partial = await load();
  assert.deepEqual(partial.issues,['NBA 帳本讀取失敗']); assert.equal(partial.rows.length,final.rows.length);
  console.log('Analyst six-source SQL, period scores, corrections, amendments, invalidation and separation verified');
} finally { await pg.close(); }
