import { randomUUID, createHash } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { durableDatabaseConfigured, durableDatabaseUrl } from '../database-url.js';
import { soccerLeague, validSoccerDate } from './contracts.js';
import { SOCCER_JOURNAL_SCHEMA } from './journal-schema.js';

let client, ready;
const canonical=value=>JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
export const soccerJournalHash=value=>createHash('sha256').update(canonical(value)).digest('hex');
export function soccerJournalConfigured(){return durableDatabaseConfigured();}
function sql(){
  if(!soccerJournalConfigured())throw Object.assign(Error('SOCCER_JOURNAL_UNAVAILABLE'),{status:503});
  return client||=neon(durableDatabaseUrl());
}
export async function soccerJournalQuery(query,values=[],budget){
  if(!budget?.signal)return sql().query(query,values);
  return (await soccerJournalTransaction([[query,values]],budget))[0];
}
export async function soccerJournalTransaction(queries,budget){
  const db=sql(),tasks=queries.map(([query,values=[]])=>db.query(query,values));
  const options={isolationLevel:'ReadCommitted'};
  if(!budget?.signal)return db.transaction(tasks,options);
  // The HTTP abort alone cannot guarantee cancellation inside Postgres.
  // Keep both limits local to this transaction, including schema lock waits.
  budget.signal.throwIfAborted();
  const remaining=Math.floor(budget.deadline-Date.now());
  if(remaining<=0)throw new DOMException('SOCCER_JOURNAL_TIMEOUT','TimeoutError');
  const limits=db.query("SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)",[String(remaining)]);
  const results=await db.transaction([limits,...tasks],{...options,fetchOptions:{signal:budget.signal}});
  return results.slice(1);
}
export function soccerBoardLock(league,date){return ['SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`soccer:2.2:${league.toLowerCase()}:${date}`]];}
export async function ensureSoccerJournal(budget){
  if(ready)return ready;
  const init=(async()=>{
    // Serialize schema initialization across workers in a transaction-scoped lock.
    await soccerJournalTransaction([
      ['SELECT pg_advisory_xact_lock(221019,2202)'],
      ...SOCCER_JOURNAL_SCHEMA.map(statement=>[statement]),
    ],budget);
  })();
  // A private cron deadline must not cancel an unrelated cold-start caller.
  if(budget?.signal){await init;return ready||=init;}
  return ready=init.catch(error=>{ready=null;throw error;});
}
function scope(league,date,gameId){
  if(!soccerLeague(league)||league!==league.toLowerCase()||!validSoccerDate(date)||!new RegExp(`^soccer:${league}:\\d{1,16}$`).test(gameId||''))throw Error('SOCCER_JOURNAL_SCOPE_INVALID');
}
export async function recordSoccerCohort(games,receivedAt=new Date().toISOString()){
  await ensureSoccerJournal();
  const records=games.map(game=>{
    scope(game.league,game.date,game.id);
    const payload={game,receivedAt,requirementsVersion:'2.2'},id=soccerJournalHash(payload);
    return {snapshot_id:id,league:game.league,game_id:game.id,board_date:game.date,received_at:receivedAt,payload};
  });
  if(records.length)await soccerJournalQuery(`INSERT INTO sports_soccer_cohort_v2
    (snapshot_id,league,game_id,board_date,received_at,payload)
    SELECT snapshot_id,league,game_id,board_date,received_at,payload FROM jsonb_to_recordset($1::jsonb)
      AS r(snapshot_id text,league text,game_id text,board_date date,received_at timestamptz,payload jsonb)
    ON CONFLICT DO NOTHING`,[JSON.stringify(records)]);
  return {persisted:true,gameCount:games.length};
}
export async function beginSoccerAnalysisRun({league,date,gameId,now=Date.now()}){
  scope(league,date,gameId);if(!Number.isFinite(now))throw Error('SOCCER_RUN_TIME_INVALID');
  await ensureSoccerJournal();
  const runId=randomUUID(),startedAt=new Date(now).toISOString();
  // Record the request and claim its head in one database round trip. A late
  // request still gets its journal receipt even if a higher sequence owns the head.
  const rows=await soccerJournalQuery(`WITH request AS (
    INSERT INTO sports_soccer_analysis_runs_v2
      (run_id,league,game_id,board_date,started_at,quote_generation,requirements_version)
    VALUES ($1,$2,$3,$4::date,$5::timestamptz,
      COALESCE((SELECT quote_generation FROM sports_soccer_source_heads_v2 WHERE league=$2 AND board_date=$4::date),0),'2.2')
    RETURNING run_id,league,game_id,board_date,request_seq,quote_generation
  ), claim AS (
    INSERT INTO sports_soccer_analysis_heads_v2
      (league,game_id,board_date,requested_run_id,requested_seq,quote_generation)
    SELECT league,game_id,board_date,run_id,request_seq,quote_generation FROM request
    ON CONFLICT (league,game_id,board_date) DO UPDATE SET
      requested_run_id=EXCLUDED.requested_run_id,requested_seq=EXCLUDED.requested_seq,
      quote_generation=EXCLUDED.quote_generation,published_revision=NULL,valid_until=NULL,updated_at=clock_timestamp()
    WHERE sports_soccer_analysis_heads_v2.requested_seq<EXCLUDED.requested_seq
  ) SELECT request_seq,quote_generation FROM request`,[runId,league,gameId,date,startedAt]);
  const row=rows[0];if(!row)throw Error('SOCCER_RUN_NOT_RECORDED');
  return {runId,league,date,gameId,startedAt,requestSeq:String(row.request_seq),quoteGeneration:String(row.quote_generation)};
}
export async function finishSoccerAnalysisRun(run,{analysisStatus,qaFlag='BLOCKED',selectionResult=null,revision=null,reasons=[],validUntil=null}){
  scope(run.league,run.date,run.gameId);
  if(!['COMPLETED','FAILED','INSUFFICIENT_DATA'].includes(analysisStatus)||!['PASS','WARN','BLOCKED'].includes(qaFlag)||
    (selectionResult!==null&&selectionResult!=='RESEARCH_SHADOW')||
    (selectionResult!==null&&(analysisStatus!=='COMPLETED'||qaFlag==='BLOCKED'))||
    (analysisStatus==='COMPLETED'&&qaFlag==='BLOCKED'))throw Error('SOCCER_RUN_STATE_INVALID');
  const finishedAt=new Date().toISOString();
  const insert=[`INSERT INTO sports_soccer_analysis_events_v2
    (run_id,finished_at,analysis_status,qa_flag,selection_result,analysis_revision,reasons)
    VALUES ($1,$2::timestamptz,$3,$4,$5,$6,$7::jsonb) ON CONFLICT DO NOTHING`,
    [run.runId,finishedAt,analysisStatus,qaFlag,selectionResult,revision,JSON.stringify(reasons)]];
  const canPublish=Boolean(revision&&analysisStatus==='COMPLETED'&&Number.isFinite(Date.parse(validUntil||'')));
  // Quote adoption and result publication share this scope lock. A scalar
  // generation check alone would still allow an MVCC cross-row write race.
  const queries=[soccerBoardLock(run.league,run.date),insert];
  if(canPublish)queries.push([`UPDATE sports_soccer_analysis_heads_v2 AS h
    SET published_revision=$1,valid_until=$2::timestamptz,updated_at=clock_timestamp()
    WHERE h.league=$3 AND h.game_id=$4 AND h.board_date=$5::date
      AND h.requested_run_id=$6 AND h.requested_seq=$7::bigint AND h.quote_generation=$8::bigint
      AND COALESCE((SELECT quote_generation FROM sports_soccer_source_heads_v2
        WHERE league=h.league AND board_date=h.board_date),0)=$8::bigint
      AND $2::timestamptz>clock_timestamp()
      AND EXISTS (SELECT 1 FROM sports_soccer_analysis_events_v2 AS e
        WHERE e.run_id=$6 AND e.analysis_revision=$1 AND e.analysis_status='COMPLETED' AND e.qa_flag<>'BLOCKED')
    RETURNING requested_run_id`,[revision,validUntil,run.league,run.gameId,run.date,run.runId,run.requestSeq,run.quoteGeneration]]);
  // Terminal event and conditional publication commit together. A failure cannot
  // leave a published head pointing at a noncommitted result event.
  const results=await soccerJournalTransaction(queries);
  const stored=await soccerJournalQuery(`SELECT analysis_status,qa_flag,selection_result,analysis_revision
    FROM sports_soccer_analysis_events_v2 WHERE run_id=$1`,[run.runId]);
  if(!stored[0]||stored[0].analysis_status!==analysisStatus||stored[0].qa_flag!==qaFlag||
    stored[0].selection_result!==selectionResult||stored[0].analysis_revision!==revision)throw Error('SOCCER_RUN_TERMINAL_CONFLICT');
  return {publishedCurrent:canPublish&&results[2].length===1};
}
export async function listSoccerRunHistory(league,date,gameId,{limit=50}={}){
  scope(league,date,gameId);if(!Number.isInteger(limit)||limit<1||limit>50)throw Error('SOCCER_ANALYSIS_HISTORY_LIMIT_INVALID');await ensureSoccerJournal();
  const rows=await soccerJournalQuery(`SELECT r.run_id,r.started_at,r.request_seq,r.quote_generation,
    e.finished_at,e.analysis_status,e.qa_flag,e.selection_result,e.analysis_revision,e.reasons
    FROM sports_soccer_analysis_runs_v2 AS r LEFT JOIN sports_soccer_analysis_events_v2 AS e ON e.run_id=r.run_id
    WHERE r.league=$1 AND r.game_id=$2 AND r.board_date=$3::date ORDER BY r.request_seq DESC LIMIT $4`,[league,gameId,date,limit]);
  return rows.map(row=>({analysisRunId:row.run_id,startedAt:row.started_at,finishedAt:row.finished_at||null,
    analysisStatus:row.analysis_status||'PROCESSING',qaFlag:row.qa_flag||null,selectionResult:row.selection_result||null,
    revision:row.analysis_revision||null,reasons:row.reasons||[],requestSeq:String(row.request_seq),quoteGeneration:String(row.quote_generation)}));
}

// Current is a read-time projection, never a property permanently attached to a
// saved analysis. One SQL snapshot checks the request, source generation, terminal
// event and database clock; old versions remain available through history.
export async function getSoccerCurrentResearchStatus(league,date,gameId){
  scope(league,date,gameId);await ensureSoccerJournal();
  const rows=await soccerJournalQuery(`SELECT t.checked_at,h.requested_run_id,h.requested_seq,h.quote_generation,
    h.published_revision,h.valid_until,e.analysis_status,e.qa_flag,e.selection_result,e.analysis_revision,
    COALESCE(s.quote_generation,0) AS source_generation
    FROM (SELECT clock_timestamp() AS checked_at) AS t
    LEFT JOIN sports_soccer_analysis_heads_v2 AS h ON h.league=$1 AND h.board_date=$2::date AND h.game_id=$3
    LEFT JOIN sports_soccer_source_heads_v2 AS s ON s.league=h.league AND s.board_date=h.board_date
    LEFT JOIN sports_soccer_analysis_events_v2 AS e ON e.run_id=h.requested_run_id`,[league,date,gameId]);
  const row=rows[0];if(!row||!Number.isFinite(Date.parse(row.checked_at)))throw Error('SOCCER_CURRENT_STATUS_UNAVAILABLE');
  const checkedAt=new Date(row.checked_at).toISOString(),validUntil=row.valid_until?new Date(row.valid_until).toISOString():null;
  let reason='NO_ANALYSIS';
  if(row.requested_run_id){
    if(String(row.quote_generation)!==String(row.source_generation))reason='QUOTE_CHANGED';
    else if(!row.analysis_status)reason='REANALYSIS_PENDING';
    else if(row.analysis_status!=='COMPLETED'||row.qa_flag==='BLOCKED')reason='ANALYSIS_NOT_COMPLETED';
    else if(!row.published_revision||row.published_revision!==row.analysis_revision||row.selection_result!=='RESEARCH_SHADOW')reason='NOT_PUBLISHED';
    else if(!validUntil||Date.parse(validUntil)<=Date.parse(checkedAt))reason='EXPIRED';
    else reason='ACTIVE';
  }
  return{analysisRunId:row.requested_run_id||null,qualificationVersion:row.requested_seq==null?null:String(row.requested_seq),
    quoteGeneration:row.quote_generation==null?null:String(row.quote_generation),revision:row.published_revision||null,
    checkedAt,validUntil,publishedCurrent:reason==='ACTIVE',reason,
    analysisStatus:row.requested_run_id?(row.analysis_status||'PROCESSING'):'NOT_STARTED',
    selectionResult:reason==='ACTIVE'?'RESEARCH_SHADOW':null,formalScoringEnabled:false,executable:false};
}
