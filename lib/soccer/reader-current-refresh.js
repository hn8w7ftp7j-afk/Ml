import { randomUUID } from 'node:crypto';
import { soccerLeague, validSoccerDate } from './contracts.js';
import { soccerJournalQuery, soccerJournalTransaction, soccerBoardLock, soccerJournalHash, ensureSoccerJournal } from './journal.js';
import { soccerAnalysisHash, SOCCER_ANALYSIS_VERSION } from './analysis.js';
import { ensureHistoryProofs, verifiedSoccerHistoryProof } from './analysis-store.js';
import { soccerMarketEconomicPriceIdentity } from './market-return-validation.js';

// Renewal is separate from the permanent economic-price capture claim. It
// creates a normal new analysis; no old observation or validity is rewritten.
// Operational lead: observed analysis is about 35–40s, and Reader uploads can
// take another 30s to dispatch the next pass. This never extends any validity.
export const SOCCER_READER_REFRESH_AHEAD_MS = 90000;
export const SOCCER_READER_REFRESH_SCHEMA = `CREATE TABLE IF NOT EXISTS sports_soccer_reader_current_refresh_v1 (
  league text NOT NULL CHECK(league IN ('epl','ucl')),board_date date NOT NULL,game_id text NOT NULL,
  attempt_token text NOT NULL,lease_until timestamptz NOT NULL,retry_at timestamptz NOT NULL,
  base_run_id text NOT NULL,base_request_seq bigint NOT NULL,quote_generation bigint NOT NULL,
  base_revision text NOT NULL,observation_ids jsonb NOT NULL,refresh_run_id text,
  refreshed_revision text,last_reason text,attempts integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),PRIMARY KEY(league,board_date,game_id))`;
let ready;
async function schema(query) {
  if(query!==soccerJournalQuery){await query(SOCCER_READER_REFRESH_SCHEMA,[]);return;}
  return ready||=(async()=>{await ensureSoccerJournal();await soccerJournalTransaction([
    ['SELECT pg_advisory_xact_lock(221019,2260)'],[SOCCER_READER_REFRESH_SCHEMA],
  ]);})().catch(error=>{ready=null;throw error;});
}
const epoch=value=>value instanceof Date?value.getTime():Date.parse(value||'');
const iso=value=>new Date(value).toISOString();
const canonical=value=>JSON.stringify(value,(_key,item)=>item&&typeof item==='object'&&!Array.isArray(item)
  ?Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const skip=(reason,retryable=false)=>({token:null,reason,retryable});
function scope(candidate) {
  return Boolean(candidate&&soccerLeague(candidate.league)?.id===candidate.league&&validSoccerDate(candidate.date)
    &&candidate.game?.id===`soccer:${candidate.league}:${candidate.game.sourceId}`
    &&candidate.game.league===candidate.league&&candidate.game.date===candidate.date
    &&candidate.game.status==='scheduled'&&hash(candidate.identity)&&hash(candidate.modelHash)&&hash(candidate.priceHash)
    &&candidate.identityStatus==='VERIFIED_SCHEDULE_IDENTITY'&&Array.isArray(candidate.refreshQuotes)&&candidate.refreshQuotes.length>0
    &&Array.isArray(candidate.economicPrices)&&candidate.economicPrices.length>0);
}
function matchingGame(snapshot,candidate) {
  const game=snapshot?.evidence?.game,expected=candidate.game;
  return snapshot?.version===SOCCER_ANALYSIS_VERSION&&snapshot.league===candidate.league&&snapshot.date===candidate.date
    &&snapshot.gameId===expected.id&&game?.id===expected.id&&game.league===expected.league&&game.date===expected.date
    &&game.sourceId===expected.sourceId&&game.startTime===expected.startTime&&game.status==='scheduled'
    &&['home','away'].every(side=>game[side]?.sourceId===expected[side]?.sourceId)
    &&Boolean(game.neutralSite)===Boolean(expected.neutralSite)&&snapshot.formalScoringEnabled===false&&snapshot.executable===false;
}

// Extract only the identity, price, time and publication facts used here. Keep
// quote order and absent price keys intact for soccerMarketEconomicPriceIdentity.
// The digest covers the complete original row, including all omitted fields.
const refreshProjection=`
  encode(sha256(convert_to(a.payload::text,'UTF8')),'hex') AS refresh_digest,
  ARRAY(SELECT p.proof_id FROM sports_soccer_history_proofs_v1 p
    WHERE p.league=$1 AND p.game_id=a.game_id AND p.analysis_hash=a.analysis_hash) AS refresh_proofs,
  (SELECT jsonb_build_object(
    'version',f.version,'league',f.league,'date',f.date,'gameId',f."gameId",
    'formalScoringEnabled',f."formalScoringEnabled",'executable',f.executable,
    'observedAt',f."observedAt",'validUntil',f."validUntil",'analysisRunId',f."analysisRunId",
    'qualificationVersion',f."qualificationVersion",'quoteGeneration',f."quoteGeneration",
    'analysisStatus',f."analysisStatus",'qaFlag',f."qaFlag",'selectionResult',f."selectionResult",
    'evidence',jsonb_build_object('game',f.evidence->'game',
      'source',jsonb_build_object('fetchedAt',f.evidence#>'{source,fetchedAt}')),
    'inputVersions',jsonb_build_object('readerSourceObservations',f."inputVersions"->'readerSourceObservations'),
    'directions',(SELECT jsonb_agg(jsonb_build_object('quotes',(
      SELECT jsonb_agg(
        coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each(q.item)
          WHERE key IN ('period','kind','side','line','lineSide','water','unit')),'{}'::jsonb)
        || jsonb_build_object('provenance',
          coalesce((SELECT jsonb_object_agg(key,value) FROM jsonb_each(nullif(q.item->'provenance','null'::jsonb))
            WHERE key IN ('readerObservationId','readerRevision','observedAt','sourceHost','sourceUrl')),'{}'::jsonb)
          || jsonb_build_object('periodResolution',jsonb_build_object('configHash',q.item#>'{provenance,periodResolution,configHash}',
            'observation',jsonb_build_object('deviceHash',q.item#>'{provenance,periodResolution,observation,deviceHash}'))),
          'predictionScore',jsonb_build_object('status',q.item#>'{predictionScore,status}',
            'validUntil',q.item#>'{predictionScore,validUntil}','calculatedAt',q.item#>'{predictionScore,calculatedAt}',
            'provenance',jsonb_build_object('validUntil',q.item#>'{predictionScore,provenance,validUntil}',
              'calculatedAt',q.item#>'{predictionScore,provenance,calculatedAt}')))
        ORDER BY q.ordinality) FROM jsonb_array_elements(nullif(d.item->'quotes','null'::jsonb)) WITH ORDINALITY q(item,ordinality)
      )) ORDER BY d.ordinality) FROM jsonb_array_elements(f.directions) WITH ORDINALITY d(item,ordinality)))
    FROM jsonb_to_record(a.payload) AS f(version jsonb,league jsonb,date jsonb,"gameId" jsonb,
      "formalScoringEnabled" jsonb,executable jsonb,"observedAt" jsonb,"validUntil" jsonb,"analysisRunId" jsonb,
      "qualificationVersion" jsonb,"quoteGeneration" jsonb,"analysisStatus" jsonb,"qaFlag" jsonb,
      "selectionResult" jsonb,evidence jsonb,"inputVersions" jsonb,directions jsonb)) AS payload`;

async function refreshRows(candidate,query,statement,values,readStats) {
  let revision;
  if(query===soccerJournalQuery&&await ensureHistoryProofs()){
    try{
      const rows=await query(statement(refreshProjection),values);
      if(rows.length!==1)return {rows};
      const row=rows[0];
      revision=row.analysis_hash;
      if(row.refresh_proofs.some(id=>verifiedSoccerHistoryProof(candidate.league,candidate.game.id,candidate.date,
        revision,row.refresh_digest,id))){
        if(readStats)readStats.compact++;
        return {rows,projected:true};
      }
    }catch{/* Optional registry or projection unavailable. Verify the entire snapshot below. */}
  }
  const rows=await query(statement('a.payload'),values);
  if(readStats)readStats.full+=rows.length;
  // Never silently switch to another revision if the head changed during fallback.
  return {rows:revision&&rows[0]?.analysis_hash!==revision?[]:rows,projected:false};
}

// The immutable same-game head/source has a deadline even when the newly seen
// source/price scope differs. That deadline may trigger a NEW normal analysis;
// it never qualifies old quotes against a different source. Matching quotes can
// shorten it, while removed periods cannot create a perpetual renewal loop.
export function soccerReaderRefreshDeadline(snapshot,candidate,headUntil) {
  const scope={league:candidate.league,gameId:candidate.game.id,snapshot};
  const prices=new Set(candidate.economicPrices||[]);
  const quotes=(snapshot.directions||[]).flatMap(direction=>direction.quotes||[])
    .filter(quote=>prices.has(JSON.stringify(soccerMarketEconomicPriceIdentity(scope,quote))));
  const deadlines=[epoch(snapshot.validUntil),epoch(snapshot.observedAt)+180000,
    epoch(snapshot.evidence?.source?.fetchedAt)+180000,epoch(candidate.game.startTime)];
  if(headUntil)deadlines.push(epoch(headUntil));
  for(const quote of quotes){
    deadlines.push(epoch(quote.provenance?.observedAt)+180000);
    // Unavailable predictions intentionally carry no forecast timestamps. Their
    // missing deadline is not a corrupt timestamp on another available score.
    if(quote.predictionScore?.status==='PREDICTION_SCORE_AVAILABLE'){const p=quote.predictionScore;
      deadlines.push(epoch(p.provenance?.validUntil??p.validUntil),epoch(p.provenance?.calculatedAt??p.calculatedAt)+180000);}
  }
  return deadlines.every(Number.isFinite)?Math.min(...deadlines):null;
}

export async function claimSoccerReaderCurrentRefresh(candidate,{query=soccerJournalQuery,readStats}={}) {
  if(!scope(candidate))return skip('REFRESH_SCOPE_UNVERIFIED');
  await schema(query);
  const values=[candidate.league,candidate.date,candidate.game.id];
  // A lost automatic worker has durable ownership evidence. Append its failure
  // before reusing that ownership row, so it cannot later look like an unknown
  // unfinished manual request and permanently block subsequent renewals.
  await query(`INSERT INTO sports_soccer_analysis_events_v2
    (run_id,finished_at,analysis_status,qa_flag,selection_result,analysis_revision,reasons)
    SELECT r.run_id,clock_timestamp(),'FAILED','BLOCKED',NULL,NULL,'["SOCCER_REFRESH_LEASE_EXPIRED"]'::jsonb
    FROM sports_soccer_reader_current_refresh_v1 f JOIN sports_soccer_analysis_runs_v2 r ON r.run_id=f.refresh_run_id
      AND r.league=f.league AND r.board_date=f.board_date AND r.game_id=f.game_id
    WHERE f.league=$1 AND f.board_date=$2::date AND f.game_id=$3 AND f.lease_until<=clock_timestamp()
      AND r.started_at<=clock_timestamp()-interval '120 seconds' ON CONFLICT DO NOTHING`,values);
  const {rows,projected}=await refreshRows(candidate,query,columns=>`SELECT clock_timestamp() AS checked_at,h.requested_run_id,h.requested_seq,h.quote_generation,
    h.published_revision,h.valid_until,s.quote_generation AS source_generation,a.analysis_hash,${columns},
    EXISTS(SELECT 1 FROM sports_soccer_analysis_runs_v2 p LEFT JOIN sports_soccer_analysis_events_v2 e ON e.run_id=p.run_id
      WHERE p.league=h.league AND p.game_id=h.game_id AND p.board_date=h.board_date AND e.run_id IS NULL
        AND p.request_seq>=h.requested_seq AND (p.started_at>clock_timestamp()-interval '120 seconds'
          OR NOT EXISTS(SELECT 1 FROM sports_soccer_reader_current_refresh_v1 f WHERE f.league=p.league AND f.board_date=p.board_date
            AND f.game_id=p.game_id AND f.refresh_run_id=p.run_id AND f.lease_until<=clock_timestamp()))) AS processing
    FROM sports_soccer_analysis_heads_v2 h JOIN sports_soccer_source_heads_v2 s ON s.league=h.league AND s.board_date=h.board_date
    JOIN LATERAL (SELECT a.game_id,a.analysis_hash,a.payload FROM sports_soccer_analysis_runs_v2 r
      JOIN sports_soccer_analysis_events_v2 e ON e.run_id=r.run_id
      JOIN sports_soccer_analysis_v1 a ON a.league=r.league AND a.game_id=r.game_id AND a.analysis_hash=e.analysis_revision
      WHERE r.league=h.league AND r.game_id=h.game_id AND r.board_date=h.board_date
        AND e.analysis_status='COMPLETED' AND e.qa_flag<>'BLOCKED' AND e.selection_result='RESEARCH_SHADOW'
      ORDER BY (a.analysis_hash=h.published_revision) DESC NULLS LAST,r.request_seq DESC LIMIT 1) a ON true
    WHERE h.league=$1 AND h.board_date=$2::date AND h.game_id=$3`,values,readStats);
  if(rows.length!==1)return skip('REFRESH_HEAD_UNAVAILABLE');
  const row=rows[0],now=epoch(row.checked_at),snapshot=row.payload;
  if(!Number.isFinite(now)||!(epoch(candidate.game.startTime)>now))return skip('REFRESH_NOT_PREGAME');
  if(row.processing)return skip('REFRESH_ANALYSIS_PENDING',true);
  if(!matchingGame(snapshot,candidate)||(!projected&&soccerAnalysisHash(canonical(snapshot))!==row.analysis_hash))
    return skip('REFRESH_SNAPSHOT_UNVERIFIED');
  const deadline=soccerReaderRefreshDeadline(snapshot,candidate,row.valid_until);
  const active=row.published_revision===row.analysis_hash&&String(row.quote_generation)===String(row.source_generation);
  if(deadline===null)return skip('REFRESH_DEADLINE_UNVERIFIED');
  if(active&&deadline-now>SOCCER_READER_REFRESH_AHEAD_MS)return{...skip('REFRESH_NOT_DUE'),
    checkedAt:iso(now),refreshDeadlineAt:iso(deadline),nextDueAt:iso(deadline-SOCCER_READER_REFRESH_AHEAD_MS)};

  const oldObserved=new Map((snapshot.directions||[]).flatMap(direction=>direction.quotes||[])
    .map(quote=>[JSON.stringify(soccerMarketEconomicPriceIdentity({league:candidate.league,gameId:candidate.game.id,snapshot},quote)),epoch(quote.provenance?.observedAt)]));
  const observations=new Map();let newer=false;
  for(const quote of candidate.refreshQuotes){
    const p=quote.provenance,id=p?.readerObservationId,observed=epoch(p?.observedAt);
    if(!hash(id)||p.gameId!==candidate.game.id||!Number.isFinite(observed)||observed>now||now-observed>=180000
      ||quote.fresh!==true||quote.prestart!==true)return skip('REFRESH_QUOTE_STALE');
    const price=JSON.stringify(soccerMarketEconomicPriceIdentity({league:candidate.league,gameId:candidate.game.id,
      snapshot:{inputVersions:{readerSourceObservations:candidate.sourceObservations||[]}}},quote));
    if(observed>(oldObserved.get(price)??epoch(snapshot.observedAt)))newer=true;
    observations.set(id,observed);
  }
  if(!observations.size||!newer)return skip('REFRESH_NEW_OBSERVATION_REQUIRED');
  const ids=[...observations.keys()].sort();
  const stored=await query(`SELECT o.observation_id,o.source_observed_at,o.received_at,o.persisted_at,o.payload
    FROM sports_soccer_reader_observations_v2 o WHERE o.observation_id=ANY($3::text[]) AND o.league=upper($1)
      AND o.board_date=$2::date AND EXISTS(SELECT 1 FROM sports_soccer_reader_period_heads_v2 p
        WHERE p.league=$1 AND p.board_date=$2::date AND p.observation_id=o.observation_id)`,[candidate.league,candidate.date,ids]);
  if(stored.length!==ids.length||stored.some(o=>!observations.has(o.observation_id)
    ||epoch(o.source_observed_at)!==observations.get(o.observation_id)||soccerJournalHash(o.payload)!==o.observation_id
    ||o.payload?.league!==candidate.league.toUpperCase()||o.payload?.boardDate!==candidate.date
    ||epoch(o.payload?.observedAt)!==epoch(o.source_observed_at)
    ||![o.source_observed_at,o.received_at,o.persisted_at].every(t=>Number.isFinite(epoch(t))&&epoch(t)<=now)
    ||epoch(o.source_observed_at)>epoch(o.received_at)||epoch(o.received_at)>epoch(o.persisted_at)))
    return skip('REFRESH_OBSERVATION_UNVERIFIED');

  const token=randomUUID();
  const claimed=await query(`INSERT INTO sports_soccer_reader_current_refresh_v1
    (league,board_date,game_id,attempt_token,lease_until,retry_at,base_run_id,base_request_seq,quote_generation,base_revision,observation_ids)
    SELECT h.league,h.board_date,h.game_id,$4,clock_timestamp()+interval '120 seconds',clock_timestamp(),
      h.requested_run_id,h.requested_seq,s.quote_generation,$8,$9::jsonb
    FROM sports_soccer_analysis_heads_v2 h JOIN sports_soccer_source_heads_v2 s ON s.league=h.league AND s.board_date=h.board_date
    WHERE h.league=$1 AND h.board_date=$2::date AND h.game_id=$3 AND h.requested_run_id=$5 AND h.requested_seq=$6::bigint
      AND s.quote_generation=$7::bigint
      AND NOT EXISTS(SELECT 1 FROM sports_soccer_analysis_runs_v2 p LEFT JOIN sports_soccer_analysis_events_v2 e ON e.run_id=p.run_id
        WHERE p.league=h.league AND p.game_id=h.game_id AND p.board_date=h.board_date AND e.run_id IS NULL
          AND p.request_seq>=h.requested_seq AND (p.started_at>clock_timestamp()-interval '120 seconds'
            OR NOT EXISTS(SELECT 1 FROM sports_soccer_reader_current_refresh_v1 f WHERE f.league=p.league AND f.board_date=p.board_date
              AND f.game_id=p.game_id AND f.refresh_run_id=p.run_id AND f.lease_until<=clock_timestamp())))
    ON CONFLICT(league,board_date,game_id) DO UPDATE SET attempt_token=EXCLUDED.attempt_token,lease_until=EXCLUDED.lease_until,
      retry_at=EXCLUDED.retry_at,base_run_id=EXCLUDED.base_run_id,base_request_seq=EXCLUDED.base_request_seq,
      quote_generation=EXCLUDED.quote_generation,base_revision=EXCLUDED.base_revision,observation_ids=EXCLUDED.observation_ids,
      last_reason=NULL,attempts=sports_soccer_reader_current_refresh_v1.attempts+1,updated_at=clock_timestamp()
    WHERE sports_soccer_reader_current_refresh_v1.lease_until<=clock_timestamp()
      AND sports_soccer_reader_current_refresh_v1.retry_at<=clock_timestamp() RETURNING attempt_token`,
  [...values,token,row.requested_run_id,String(row.requested_seq),String(row.source_generation),row.analysis_hash,JSON.stringify(ids)]);
  return claimed.length?{token,league:candidate.league,date:candidate.date,gameId:candidate.game.id,
    baseRunId:row.requested_run_id,baseRequestSeq:String(row.requested_seq),baseRevision:row.analysis_hash,
    quoteGeneration:String(row.source_generation),observationIds:ids,kickoffAt:candidate.game.startTime,
    game:candidate.game,economicPrices:candidate.economicPrices,deadline}:skip('REFRESH_LEASE_OR_HEAD_CHANGED',true);
}

// Conditional begin is the final CAS immediately before any provider/model work.
// Locking the head also fences a manual begin whose head UPDATE is in flight.
export async function beginSoccerReaderCurrentRefresh(claim,{query=soccerJournalQuery,transaction=soccerJournalTransaction}={}) {
  const runId=randomUUID();
  const sql=`WITH eligible AS MATERIALIZED (
    SELECT h.league,h.board_date,h.game_id,s.quote_generation FROM sports_soccer_analysis_heads_v2 h
    JOIN sports_soccer_source_heads_v2 s ON s.league=h.league AND s.board_date=h.board_date
    JOIN sports_soccer_reader_current_refresh_v1 f ON f.league=h.league AND f.board_date=h.board_date AND f.game_id=h.game_id
    WHERE h.league=$1 AND h.board_date=$2::date AND h.game_id=$3
      AND $6::timestamptz>clock_timestamp()
      AND f.attempt_token=$4 AND f.lease_until>clock_timestamp()
      AND h.requested_run_id=f.base_run_id AND h.requested_seq=f.base_request_seq AND s.quote_generation=f.quote_generation
      AND NOT EXISTS(SELECT 1 FROM sports_soccer_analysis_runs_v2 p LEFT JOIN sports_soccer_analysis_events_v2 e ON e.run_id=p.run_id
        WHERE p.league=h.league AND p.game_id=h.game_id AND p.board_date=h.board_date AND e.run_id IS NULL
          AND p.request_seq>=h.requested_seq AND (p.started_at>clock_timestamp()-interval '120 seconds' OR p.run_id IS DISTINCT FROM f.refresh_run_id))
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(f.observation_ids) ids(id)
        WHERE NOT EXISTS(SELECT 1 FROM sports_soccer_reader_observations_v2 o
          JOIN sports_soccer_reader_period_heads_v2 p ON p.observation_id=o.observation_id AND p.league=$1 AND p.board_date=$2::date
          WHERE o.observation_id=ids.id AND o.league=upper($1) AND o.board_date=$2::date
            AND o.source_observed_at<=clock_timestamp() AND o.source_observed_at>clock_timestamp()-interval '180 seconds'
            AND o.received_at<=clock_timestamp() AND o.persisted_at<=clock_timestamp()))
    FOR UPDATE OF h,f), inserted AS (
    INSERT INTO sports_soccer_analysis_runs_v2(run_id,league,game_id,board_date,started_at,quote_generation,requirements_version)
    SELECT $5,league,game_id,board_date,clock_timestamp(),quote_generation,'2.2' FROM eligible
    RETURNING run_id,league,game_id,board_date,started_at,request_seq,quote_generation), owned AS (
    UPDATE sports_soccer_reader_current_refresh_v1 f SET refresh_run_id=r.run_id FROM inserted r
    WHERE f.league=r.league AND f.game_id=r.game_id AND f.board_date=r.board_date AND f.attempt_token=$4 RETURNING r.*)
    SELECT * FROM owned`;
  const values=[claim.league,claim.date,claim.gameId,claim.token,runId,claim.kickoffAt];
  // Production shares the Reader/publication board lock. Injected PostgreSQL
  // fixtures may execute the atomic statement directly through their query.
  const rows=query===soccerJournalQuery?(await transaction([soccerBoardLock(claim.league,claim.date),[sql,values]]))[1]:await query(sql,values);
  if(rows.length!==1)throw Error('SOCCER_CURRENT_REFRESH_SUPERSEDED');
  const row=rows[0];return{runId:row.run_id,league:row.league,date:claim.date,gameId:row.game_id,
    startedAt:iso(row.started_at),requestSeq:String(row.request_seq),quoteGeneration:String(row.quote_generation)};
}

// Automatic renewal stages a new run without revoking the still-valid head.
// Only this terminal transaction can exchange it for the newly saved version.
// Manual begin and Reader repricing continue to invalidate their head normally.
export async function finishSoccerReaderStagedRefreshRun(claim,run,outcome,
  {query=soccerJournalQuery,transaction=soccerJournalTransaction,validatedCapture=null,latestObservationIds=[],readStats}={}) {
  const {analysisStatus,qaFlag='BLOCKED',selectionResult=null,revision=null,validUntil=null,reasons=[]}=outcome;
  if(run.league!==claim.league||run.date!==claim.date||run.gameId!==claim.gameId
    ||!['COMPLETED','FAILED','INSUFFICIENT_DATA'].includes(analysisStatus)||!['PASS','WARN','BLOCKED'].includes(qaFlag)
    ||selectionResult!==null&&(selectionResult!=='RESEARCH_SHADOW'||analysisStatus!=='COMPLETED'||qaFlag==='BLOCKED')
    ||analysisStatus==='COMPLETED'&&qaFlag==='BLOCKED')throw Error('SOCCER_REFRESH_TERMINAL_INVALID');
  let verified=false,modelObservationIds=[],publicationDeadline=null;
  if(validatedCapture&&analysisStatus==='COMPLETED'&&qaFlag!=='BLOCKED'&&selectionResult==='RESEARCH_SHADOW'
    &&hash(revision)&&latestObservationIds.length&&latestObservationIds.every(hash)){
    const {rows,projected}=await refreshRows(claim,query,columns=>`SELECT ${columns},analysis_hash,clock_timestamp() AS checked_at FROM sports_soccer_analysis_v1 a
      WHERE league=$1 AND game_id=$2 AND analysis_hash=$3`,[claim.league,claim.gameId,revision],readStats);
    const row=rows[0],snapshot=row?.payload,at=epoch(row?.checked_at);
    if(rows.length===1&&row.analysis_hash===revision&&matchingGame(snapshot,claim)&&(projected||soccerAnalysisHash(canonical(snapshot))===revision)
      &&snapshot.analysisRunId===run.runId&&String(snapshot.qualificationVersion)===run.requestSeq
      &&String(snapshot.quoteGeneration)===claim.quoteGeneration&&snapshot.validUntil===validUntil
      &&snapshot.analysisStatus===analysisStatus&&snapshot.qaFlag===qaFlag&&snapshot.selectionResult===selectionResult){
      const deadline=soccerReaderRefreshDeadline(snapshot,claim,validUntil);
      modelObservationIds=[...new Set((snapshot.directions||[]).flatMap(d=>d.quotes||[]).map(q=>q.provenance?.readerObservationId))];
      verified=Number.isFinite(at)&&deadline!==null&&deadline>at&&modelObservationIds.length>0&&modelObservationIds.every(hash);
      if(verified)publicationDeadline=iso(deadline);
    }
  }
  const terminal=[`INSERT INTO sports_soccer_analysis_events_v2
    (run_id,finished_at,analysis_status,qa_flag,selection_result,analysis_revision,reasons)
    VALUES($1,clock_timestamp(),$2,$3,$4,$5,$6::jsonb) ON CONFLICT DO NOTHING`,
  [run.runId,analysisStatus,qaFlag,selectionResult,revision,JSON.stringify(reasons)]];
  const publish=[`UPDATE sports_soccer_analysis_heads_v2 h SET requested_run_id=r.run_id,requested_seq=r.request_seq,
    quote_generation=r.quote_generation,published_revision=$5,valid_until=$6::timestamptz,updated_at=clock_timestamp()
    FROM sports_soccer_reader_current_refresh_v1 f,sports_soccer_analysis_runs_v2 r,sports_soccer_source_heads_v2 s,
      sports_soccer_analysis_events_v2 e,sports_soccer_analysis_v1 a
    WHERE $7 AND h.league=$1 AND h.board_date=$2::date AND h.game_id=$3
      AND f.league=h.league AND f.board_date=h.board_date AND f.game_id=h.game_id AND f.attempt_token=$4
      AND f.lease_until>clock_timestamp() AND f.refresh_run_id=$8
      AND h.requested_run_id=f.base_run_id AND h.requested_seq=f.base_request_seq
      AND r.run_id=f.refresh_run_id AND r.league=h.league AND r.board_date=h.board_date AND r.game_id=h.game_id
      AND r.quote_generation=f.quote_generation AND r.request_seq>h.requested_seq
      AND s.league=h.league AND s.board_date=h.board_date AND s.quote_generation=f.quote_generation
      AND e.run_id=r.run_id AND e.analysis_status='COMPLETED' AND e.qa_flag<>'BLOCKED'
      AND e.selection_result='RESEARCH_SHADOW' AND e.analysis_revision=$5
      AND a.league=h.league AND a.game_id=h.game_id AND a.analysis_hash=$5
      AND a.payload->>'analysisRunId'=r.run_id AND (a.payload->>'qualificationVersion')::bigint=r.request_seq
      AND (a.payload->>'quoteGeneration')::bigint=r.quote_generation
      AND $6::timestamptz>clock_timestamp() AND $9::timestamptz>clock_timestamp()
      AND $12::timestamptz>clock_timestamp()
      AND (a.payload->>'observedAt')::timestamptz<=clock_timestamp()
      AND (a.payload->>'observedAt')::timestamptz+interval '180 seconds'>clock_timestamp()
      AND (a.payload#>>'{evidence,source,fetchedAt}')::timestamptz<=clock_timestamp()
      AND (a.payload#>>'{evidence,source,fetchedAt}')::timestamptz+interval '180 seconds'>clock_timestamp()
      AND NOT EXISTS(SELECT 1 FROM sports_soccer_analysis_runs_v2 newer
        WHERE newer.league=h.league AND newer.board_date=h.board_date AND newer.game_id=h.game_id AND newer.request_seq>r.request_seq)
      AND NOT EXISTS(SELECT 1 FROM unnest($10::text[]) ids(id) WHERE NOT EXISTS(
        SELECT 1 FROM sports_soccer_reader_observations_v2 o WHERE o.observation_id=ids.id
          AND o.league=upper(h.league) AND o.board_date=h.board_date AND o.source_observed_at<=clock_timestamp()
          AND o.source_observed_at>clock_timestamp()-interval '180 seconds' AND o.persisted_at<=clock_timestamp()))
      AND NOT EXISTS(SELECT 1 FROM unnest($11::text[]) ids(id) WHERE NOT EXISTS(
        SELECT 1 FROM sports_soccer_reader_period_heads_v2 p WHERE p.league=h.league AND p.board_date=h.board_date AND p.observation_id=ids.id))
    RETURNING h.requested_run_id`,[claim.league,claim.date,claim.gameId,claim.token,revision,validUntil,Boolean(verified),run.runId,
    claim.kickoffAt,modelObservationIds,latestObservationIds,publicationDeadline]];
  // Both statements commit together. The head/lease lock prevents an expired
  // worker or concurrent manual request from swapping an unrelated projection.
  const lock=[`SELECT h.requested_run_id FROM sports_soccer_analysis_heads_v2 h
    JOIN sports_soccer_reader_current_refresh_v1 f ON f.league=h.league AND f.board_date=h.board_date AND f.game_id=h.game_id
    WHERE h.league=$1 AND h.board_date=$2::date AND h.game_id=$3 FOR UPDATE OF h,f`,[claim.league,claim.date,claim.gameId]];
  const results=await transaction([soccerBoardLock(claim.league,claim.date),lock,terminal,publish]);
  const stored=await query(`SELECT analysis_status,qa_flag,selection_result,analysis_revision FROM sports_soccer_analysis_events_v2 WHERE run_id=$1`,[run.runId]);
  if(stored[0]?.analysis_status!==analysisStatus||stored[0]?.qa_flag!==qaFlag||stored[0]?.selection_result!==selectionResult
    ||stored[0]?.analysis_revision!==revision)throw Error('SOCCER_REFRESH_TERMINAL_CONFLICT');
  return{publishedCurrent:verified&&results[3].length===1};
}

export async function finishSoccerReaderCurrentRefresh(claim,response,{query=soccerJournalQuery}={}) {
  const p=response?.payload,r=p?.currentResearch;
  const valid=response?.status===200&&p?.ok===true&&p.persisted===true&&p.journalPersisted===true
    &&p.publishedCurrent===true&&p.analysisStatus==='COMPLETED'&&p.league===claim.league&&p.date===claim.date&&p.gameId===claim.gameId
    &&p.formalScoringEnabled===false&&p.executable===false&&hash(p.revision)&&p.revision!==claim.baseRevision
    &&r?.publishedCurrent===true&&r.reason==='ACTIVE'&&r.revision===p.revision&&r.analysisRunId===p.analysisRunId
    &&String(r.quoteGeneration)===claim.quoteGeneration&&String(p.quoteGeneration)===claim.quoteGeneration;
  const rows=await query(`WITH outcome AS MATERIALIZED (SELECT f.league,f.board_date,f.game_id,
    ($5 AND EXISTS(SELECT 1 FROM sports_soccer_analysis_heads_v2 h
      JOIN sports_soccer_source_heads_v2 s ON s.league=h.league AND s.board_date=h.board_date
      WHERE h.league=f.league AND h.board_date=f.board_date AND h.game_id=f.game_id AND h.requested_run_id=f.refresh_run_id
        AND h.requested_run_id=$7 AND h.published_revision=$6 AND h.quote_generation=f.quote_generation
        AND s.quote_generation=f.quote_generation AND h.valid_until>clock_timestamp())) AS refreshed
    FROM sports_soccer_reader_current_refresh_v1 f WHERE f.league=$1 AND f.board_date=$2::date AND f.game_id=$3
      AND f.attempt_token=$4 AND f.lease_until>clock_timestamp() FOR UPDATE OF f)
    UPDATE sports_soccer_reader_current_refresh_v1 f SET lease_until=clock_timestamp(),retry_at=clock_timestamp()+interval '20 seconds',
      refreshed_revision=CASE WHEN o.refreshed THEN $6 ELSE f.refreshed_revision END,
      last_reason=CASE WHEN o.refreshed THEN 'REFRESHED' ELSE 'REFRESH_NOT_PUBLISHED' END,updated_at=clock_timestamp()
    FROM outcome o WHERE f.league=o.league AND f.board_date=o.board_date AND f.game_id=o.game_id RETURNING last_reason`,
  [claim.league,claim.date,claim.gameId,claim.token,Boolean(valid),valid?p.revision:null,valid?p.analysisRunId:null]);
  return{refreshed:rows[0]?.last_reason==='REFRESHED',reason:rows[0]?.last_reason||'REFRESH_LEASE_EXPIRED'};
}
