import { createHash,createHmac } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { durableDatabaseConfigured,durableDatabaseUrl } from '../database-url.js';
import { soccerAnalysisHash,SOCCER_ANALYSIS_VERSION } from './analysis.js';
import { soccerLeague,validSoccerDate } from './contracts.js';
import { ensureSoccerJournal } from './journal.js';
import { soccerPredictionScorePresentation } from './score-presentation.js';
import { publishSoccerAnalysisCandidates } from './candidate-publication.js';
import { restoreSoccerCurrentSourceAvailability } from './source-document-store.js';
import { restoreSoccerPrematchInputAvailability } from './prematch-inputs.js';
let client;
function sql(){if(!durableDatabaseConfigured())throw Object.assign(Error('SOCCER_ANALYSIS_STORAGE_UNAVAILABLE'),{status:503});return client||=neon(durableDatabaseUrl());}
async function schema(){return ensureSoccerJournal();}
// JSONB object key order is not stable; hash a canonical serialization on both sides.
function canonical(value){return JSON.stringify(value,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);}
const storageHash=value=>soccerAnalysisHash(canonical(value));
// Only a successful post-commit read of the append-only row can mint this
// receipt. Each ledger gets a detached copy of the exact verified bytes. No
// caller-supplied fields, object mutations or cache survive the request.
const verifiedSaves=new WeakMap();
export function readVerifiedSoccerSave(receipt,{league,gameId,date},revision){
  const stored=verifiedSaves.get(receipt);
  return stored&&stored.league===league&&stored.gameId===gameId&&stored.date===date&&stored.revision===revision
    ?JSON.parse(stored.serialized):null;
}
async function historyRows(leagueValue,gameId,date,limit,keysOnly){
  const league=soccerLeague(leagueValue)?.id;
  if(!league||!new RegExp(`^soccer:${league}:\\d{1,16}$`).test(gameId)||!validSoccerDate(date)||!Number.isInteger(limit)||limit<1||limit>5)throw Error('SOCCER_ANALYSIS_SCOPE_INVALID');
  await schema();
  // Matches can be rescheduled. Usually the newest N revisions all have the
  // requested date. Order by small columns first so PostgreSQL reads the date
  // from only those large JSONB values, and use the exact date scan on mismatch.
  const rows=await sql()`WITH newest AS MATERIALIZED (
      SELECT analysis_hash,observed_at,payload FROM sports_soccer_analysis_v1
      WHERE league=${league} AND game_id=${gameId}
      ORDER BY observed_at DESC,analysis_hash DESC LIMIT ${limit}
    ), scope_check AS MATERIALIZED (
      SELECT NOT EXISTS (SELECT 1 FROM newest WHERE payload->>'date' IS DISTINCT FROM ${date}) AS all_match
    )
    SELECT analysis_hash,CASE WHEN ${keysOnly} THEN NULL ELSE payload END AS payload FROM (
      SELECT analysis_hash,observed_at,payload FROM newest WHERE (SELECT all_match FROM scope_check)
      UNION ALL
      (SELECT analysis_hash,observed_at,payload FROM sports_soccer_analysis_v1
       WHERE NOT (SELECT all_match FROM scope_check)
         AND league=${league} AND game_id=${gameId} AND payload->>'date'=${date}
       ORDER BY observed_at DESC,analysis_hash DESC LIMIT ${limit})
    ) AS selected ORDER BY observed_at DESC,analysis_hash DESC`;
  return {league,rows};
}
function verifiedHistoryPayload(payload,revision,league,gameId,date){
  if(!payload||payload.league!==league||payload.gameId!==gameId||payload.date!==date||storageHash(payload)!==revision)
    throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  return payload;
}
export async function listSoccerAnalysis(leagueValue,gameId,date,{limit=5}={}){
  const {league,rows}=await historyRows(leagueValue,gameId,date,limit,false);
  return rows.map(({payload,analysis_hash})=>({...verifiedHistoryPayload(payload,analysis_hash,league,gameId,date),persisted:true,revision:analysis_hash}));
}
// The digest of PostgreSQL's own JSONB representation need not equal the
// historical JS revision. Only a verified original may bind the two. A
// signature also prevents a forged registry row from blessing changed data.
const validDigest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const historyProofId=(secret,league,gameId,date,revision,digest)=>createHmac('sha256',secret)
  .update(JSON.stringify(['SOCCER-HISTORY-ORIGINAL-v1',league,gameId,date,revision,digest])).digest('hex');
let historyProofsReady;
export function verifiedSoccerHistoryProof(league,gameId,date,revision,digest,proofId){
  const secret=process.env.SESSION_SECRET;
  return Boolean(secret&&validDigest(revision)&&validDigest(digest)&&validDigest(proofId)
    &&proofId===historyProofId(secret,league,gameId,date,revision,digest));
}
export async function ensureHistoryProofs(){
  if(!process.env.SESSION_SECRET)return false;
  // Optional acceleration. Cold reads and canonical saves remain available if
  // a deployment has not yet obtained permission to initialize the registry.
  return historyProofsReady||=(async()=>{
    await schema();
    const db=sql();
    await db.transaction([
      db.query('SELECT pg_advisory_xact_lock(221019,2419)'),
      db.query(`CREATE TABLE IF NOT EXISTS sports_soccer_history_proofs_v1(
        proof_id TEXT PRIMARY KEY,league TEXT NOT NULL,game_id TEXT NOT NULL,analysis_hash TEXT NOT NULL,
        payload_digest TEXT NOT NULL, FOREIGN KEY(league,game_id,analysis_hash)
          REFERENCES sports_soccer_analysis_v1(league,game_id,analysis_hash))`),
      db.query('CREATE INDEX IF NOT EXISTS sports_soccer_history_proofs_scope_v1 ON sports_soccer_history_proofs_v1(league,game_id,analysis_hash)'),
      db.query(`CREATE OR REPLACE TRIGGER sports_soccer_history_proofs_immutable_v1 BEFORE UPDATE OR DELETE
        ON sports_soccer_history_proofs_v1 FOR EACH ROW EXECUTE FUNCTION sports_soccer_immutable_v2()`),
    ]);
    return true;
  })().catch(()=>{historyProofsReady=null;return false;});
}
// compareSoccerPersonnel only needs the previous match identity, observation
// and both lineups. Keep the history endpoint and all other readers complete.
export async function listSoccerPersonnelBaseline(leagueValue,gameId,date){
  if(!process.env.SESSION_SECRET)return listSoccerAnalysis(leagueValue,gameId,date,{limit:1});
  const {league,rows}=await historyRows(leagueValue,gameId,date,1,true);
  if(!rows.length)return [];
  const revision=rows[0].analysis_hash;
  if(await ensureHistoryProofs()){
    try{
      const projected=await sql()`SELECT encode(sha256(convert_to(a.payload::text,'UTF8')),'hex') AS digest,
          ARRAY(SELECT p.proof_id FROM sports_soccer_history_proofs_v1 p
            WHERE p.league=a.league AND p.game_id=a.game_id AND p.analysis_hash=a.analysis_hash) AS proofs,
          f.league,f."gameId" AS game_id,f.date,f."analysisHash" AS baseline_hash,
          f.evidence->'phase' AS phase,f.evidence->'observedAt' AS observed,f.evidence->'game' AS game,
          f.evidence#>'{teams,home,lineup}' AS home,f.evidence#>'{teams,away,lineup}' AS away
        FROM sports_soccer_analysis_v1 a
        CROSS JOIN LATERAL jsonb_to_record(a.payload) AS f(league jsonb,"gameId" jsonb,date jsonb,"analysisHash" jsonb,evidence jsonb)
        WHERE a.league=${league} AND a.game_id=${gameId} AND a.analysis_hash=${revision}`;
      const r=projected[0];
      if(projected.length===1&&r.league===league&&r.game_id===gameId&&r.date===date&&r.game&&r.home&&r.away
        &&r.proofs.some(id=>verifiedSoccerHistoryProof(league,gameId,date,revision,r.digest,id))){
        return [{persisted:true,revision,analysisHash:r.baseline_hash,evidence:{phase:r.phase,observedAt:r.observed,
          game:r.game,teams:{home:{lineup:r.home},away:{lineup:r.away}}}}];
      }
    }catch{ /* Unavailable proof or unsupported projection. Verify the original below. */ }
  }
  // A concurrent publish must not silently change the selected baseline.
  const full=await sql()`SELECT payload FROM sports_soccer_analysis_v1
    WHERE league=${league} AND game_id=${gameId} AND analysis_hash=${revision}`;
  return [{...verifiedHistoryPayload(full[0]?.payload,revision,league,gameId,date),persisted:true,revision}];
}
async function verifiedHistoryProjections(league,gameId,date,revisions){
  const result=new Map(),secret=process.env.SESSION_SECRET;
  if(!secret||!revisions.length||!await ensureHistoryProofs())return result;
  let rows;
  try{
    const proofs=await sql()`SELECT proof_id,analysis_hash,payload_digest FROM sports_soccer_history_proofs_v1
      WHERE league=${league} AND game_id=${gameId} AND analysis_hash=ANY(${revisions}::text[])`;
    const expected=proofs.filter(r=>validDigest(r.payload_digest)&&r.proof_id===historyProofId(secret,league,gameId,date,r.analysis_hash,r.payload_digest));
    if(!expected.length)return result;
    // Return only visible fields, drawn from the SAME row whose current complete
    // PostgreSQL digest matches a previously JS-verified immutable revision.
    // Expand the needed top-level fields together. Repeated operators on the
    // full TOASTed value would decompress a large snapshot for every column.
    rows=await sql()`SELECT a.analysis_hash,f.league,f."gameId" AS game_id,f.date,f.executable,f."observedAt" AS observed_at,
        f.status,f."analysisStatus" AS analysis_status,f."readerEvidence"->'observedAt' AS reader_at,
        jsonb_typeof(f.prediction) AS prediction_type,jsonb_typeof(f.prediction->'outcomes') AS outcomes_type,
        f.prediction#>'{outcomes,home}' AS home,f.prediction#>'{outcomes,draw}' AS draw,f.prediction#>'{outcomes,away}' AS away
      FROM sports_soccer_analysis_v1 a JOIN jsonb_to_recordset(${JSON.stringify(expected)}::jsonb)
        AS p(analysis_hash text,payload_digest text) ON p.analysis_hash=a.analysis_hash
      CROSS JOIN LATERAL jsonb_to_record(a.payload) AS f(league jsonb,"gameId" jsonb,date jsonb,executable jsonb,
        "observedAt" jsonb,status jsonb,"analysisStatus" jsonb,"readerEvidence" jsonb,prediction jsonb)
      WHERE a.league=${league} AND a.game_id=${gameId}
        AND sha256(convert_to(a.payload::text,'UTF8'))=decode(p.payload_digest,'hex')`;
  }catch{return result;}
  for(const r of rows){
    if((r.prediction_type!=null&&!['object','null'].includes(r.prediction_type))||
      (r.outcomes_type!=null&&!['object','null'].includes(r.outcomes_type)))throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
    const prediction=r.prediction_type==='object'?{outcomes:{home:r.home,draw:r.draw,away:r.away}}:null;
    result.set(r.analysis_hash,projectHistorySummary({league:r.league,gameId:r.game_id,date:r.date,executable:r.executable,
      observedAt:r.observed_at,status:r.status,analysisStatus:r.analysis_status,readerEvidence:{observedAt:r.reader_at},prediction},
    league,gameId,date,r.analysis_hash));
  }
  return result;
}
async function rememberVerifiedHistory(league,gameId,date,revision,digest){
  const secret=process.env.SESSION_SECRET;
  if(!secret||!await ensureHistoryProofs())return;
  const proof=historyProofId(secret,league,gameId,date,revision,digest);
  try{
    await sql()`INSERT INTO sports_soccer_history_proofs_v1(proof_id,league,game_id,analysis_hash,payload_digest)
      VALUES(${proof},${league},${gameId},${revision},${digest}) ON CONFLICT DO NOTHING`;
  }catch{ /* A failed optional receipt will be retried after the next full verification. */ }
}
// A single revision can exceed a transport's JSON response limit. Read fixed
// byte slices of its immutable UTF-8 text, then verify the historical JS
// revision over the complete parsed object, including all omitted card fields.
const HISTORY_CHUNK_BYTES=2*1024*1024;
async function readHistorySummary(league,gameId,date,revision){
  if(!/^[a-f0-9]{64}$/.test(revision))throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  let size,offset=0;
  const parts=[],nativeHash=createHash('sha256');
  do{
    const rows=await sql()`WITH original AS MATERIALIZED (
        SELECT convert_to(payload::text,'UTF8') AS bytes FROM sports_soccer_analysis_v1
        WHERE league=${league} AND game_id=${gameId} AND analysis_hash=${revision} AND payload->>'date'=${date}
      ) SELECT octet_length(bytes) AS size,
        encode(substring(bytes FROM ${offset+1}::integer FOR ${HISTORY_CHUNK_BYTES}::integer),'base64') AS part FROM original`;
    if(!rows.length&&offset===0)return null;
    const row=rows[0],length=Number(row?.size);
    if(rows.length!==1||!Number.isSafeInteger(length)||length<=0||(size!==undefined&&length!==size)||typeof row.part!=='string')
      throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
    size=length;
    const part=Buffer.from(row.part,'base64');
    if(part.length!==Math.min(size-offset,HISTORY_CHUNK_BYTES))throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
    parts.push(part);nativeHash.update(part);offset+=part.length;
  }while(offset<size);
  const payload=verifiedHistoryPayload(JSON.parse(Buffer.concat(parts,size).toString('utf8')),revision,league,gameId,date);
  const summary=projectHistorySummary(payload,league,gameId,date,revision);
  await rememberVerifiedHistory(league,gameId,date,revision,nativeHash.digest('hex'));
  return summary;
}
function projectHistorySummary(payload,league,gameId,date,revision){
  if(payload.league!==league||payload.gameId!==gameId||payload.date!==date||payload.executable!==false)
    throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  const prediction=payload.prediction,rawOutcomes=prediction?.outcomes;
  if((prediction!=null&&(typeof prediction!=='object'||Array.isArray(prediction)))
    ||(rawOutcomes!=null&&(typeof rawOutcomes!=='object'||Array.isArray(rawOutcomes))))
    throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  const outcomes={};
  for(const side of ['home','draw','away']){
    const probability=rawOutcomes?.[side]??null;
    if(probability!==null&&(!Number.isFinite(probability)||probability<0||probability>1))
      throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
    outcomes[side]=probability;
  }
  return {league,gameId,date,revision,persisted:true,executable:false,status:payload.status??null,analysisStatus:payload.analysisStatus??null,
    observedAt:payload.observedAt,readerEvidence:{observedAt:payload.readerEvidence?.observedAt??null},
    prediction:prediction?{outcomes}:null};
}
export async function listSoccerHistoryIndex(leagueValue,gameId,date,{limit=5}={}){
  const {league,rows}=await historyRows(leagueValue,gameId,date,limit,true);
  const revisions=rows.map(r=>r.analysis_hash);
  if(!revisions.every(validDigest))throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  const summaries=await verifiedHistoryProjections(league,gameId,date,revisions);
  return revisions.map(revision=>({revision,version:summaries.get(revision)||null}));
}
export async function readSoccerHistoryVersion(leagueValue,gameId,date,revision){
  const league=soccerLeague(leagueValue)?.id;
  if(!league||!new RegExp(`^soccer:${league}:\\d{1,16}$`).test(gameId)||!validSoccerDate(date)||!validDigest(revision))
    throw Error('SOCCER_ANALYSIS_SCOPE_INVALID');
  await schema();
  const known=await verifiedHistoryProjections(league,gameId,date,[revision]);
  return known.get(revision)||readHistorySummary(league,gameId,date,revision);
}
export async function listSoccerAnalysisHistorySummaries(leagueValue,gameId,date,{limit=5}={}){
  const index=await listSoccerHistoryIndex(leagueValue,gameId,date,{limit});
  const league=soccerLeague(leagueValue).id,versions=[];
  for(let i=0;i<index.length;i+=2){
    versions.push(...await Promise.all(index.slice(i,i+2).map(({revision,version})=>version||readHistorySummary(league,gameId,date,revision))));
  }
  if(versions.some(v=>!v))throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  return versions;
}
// Find an actual scored prematch revision even when several newer attempts
// have no usable prices. Return only its original quote/score pairs, without
// changing the head, its prices, or publication/ranking authority.
export async function loadSoccerHistoricalPrediction(latest){
  const game=latest?.evidence?.game,league=latest?.league,date=latest?.date,gameId=latest?.gameId;
  const quotes=latest?.directions?.flatMap(direction=>direction.quotes||[])||[];
  if(!game||!['epl','ucl'].includes(league)||gameId!==game.id||game.league!==league||game.date!==date
    ||!validSoccerDate(date)||!Number.isFinite(Date.parse(latest.observedAt))
    ||!/^[a-f0-9]{64}$/.test(latest.revision||'')
    ||(quotes.length&&quotes.every(quote=>quote.predictionScore?.status==='PREDICTION_SCORE_AVAILABLE')))return null;
  await schema();
  // Order the small revision keys before inspecting large JSONB bodies.
  // OFFSET 0 keeps PostgreSQL from moving those JSON filters below the sort.
  // The first matching revision ends the search, with no history-depth limit.
  const rows=await sql()`SELECT analysis_hash,payload FROM (
      SELECT analysis_hash,observed_at,payload FROM sports_soccer_analysis_v1
      WHERE league=${league} AND game_id=${gameId}
        AND analysis_hash<>${latest.revision} AND observed_at<=${latest.observedAt}::timestamptz
      ORDER BY observed_at DESC,analysis_hash DESC OFFSET 0
    ) AS revisions
    WHERE payload->>'date'=${date}
      AND payload->>'status'='RESEARCH_ONLY' AND payload->>'qaFlag'<>'BLOCKED'
      AND payload #>> '{evidence,game,home,sourceId}'=${game.home.sourceId}
      AND payload #>> '{evidence,game,away,sourceId}'=${game.away.sourceId}
      AND payload #>> '{evidence,game,startTime}'=${game.startTime}
      AND COALESCE(payload #>> '{evidence,game,neutralSite}','false')=${String(Boolean(game.neutralSite))}
      AND (payload->'directions') @> '[{"quotes":[{"predictionScore":{"status":"PREDICTION_SCORE_AVAILABLE"}}]}]'::jsonb
    ORDER BY observed_at DESC,analysis_hash DESC LIMIT 1`;
  if(!rows.length)return null;
  const {analysis_hash:revision,payload}=rows[0];
  if(storageHash(payload)!==revision||payload.league!==league||payload.date!==date||payload.gameId!==gameId)
    throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
  const result={...payload,revision,persisted:true,publishedCurrent:false},prices=[];
  for(const direction of result.directions){
    for(const quote of direction.quotes||[]){
      if(quote.predictionScore?.status!=='PREDICTION_SCORE_AVAILABLE')continue;
      const display=soccerPredictionScorePresentation({result,direction,quote,displayGame:game});
      if(display.status!=='HISTORICAL'||!Number.isFinite(display.score))continue;
      prices.push({key:quote.key,period:quote.period,kind:quote.kind,side:quote.side,unit:quote.unit,
        line:quote.line,lineSide:quote.lineSide,water:quote.water,label:quote.label,
        ...(quote.waterReview ? {waterReview:quote.waterReview} : {}),
        observedAt:quote.provenance.observedAt,calculatedAt:quote.predictionScore.provenance.calculatedAt,
        S:display.score,W:display.W,R:display.R});
    }
  }
  return prices.length?{status:'HISTORICAL_PREDICTION',league,date,gameId,revision,startTime:game.startTime,
    homeId:game.home.sourceId,awayId:game.away.sourceId,neutralSite:Boolean(game.neutralSite),
    observedAt:payload.observedAt,quotes:prices,eligible:false,executable:false}:null;
}
export async function saveSoccerAnalysis(value){
  const {analysisHash,...body}=value;
  if(body.formalScoringEnabled!==false||body.qualification?.eligible===true
    ||body.directions?.some(d=>d.eligible===true||d.executable!==false||d.quotes?.some(q=>q.qualification?.eligible===true)))throw Error('SOCCER_ANALYSIS_PREMATURE_PUBLICATION');
  if(body.version!==SOCCER_ANALYSIS_VERSION||!['epl','ucl'].includes(body.league)||!body.gameId.startsWith(`soccer:${body.league}:`)||body.executable!==false||analysisHash!==soccerAnalysisHash(body))throw Error('SOCCER_ANALYSIS_SNAPSHOT_INVALID');
  // PostgreSQL receives the same canonical JSON string used for its revision.
  // Freeze it before yielding, keeping the input and scope stable across awaits.
  const serialized=canonical({...body,analysisHash}),hash=soccerAnalysisHash(serialized);
  await schema();
  // Fingerprint the submitted JSONB independently of INSERT success. A retry
  // must compare the submitted snapshot with the row from the separate
  // post-commit read, even if that row was written by another transaction.
  const submitted=await sql()`WITH input AS MATERIALIZED (SELECT ${serialized}::jsonb AS payload),
    saved AS (INSERT INTO sports_soccer_analysis_v1 (league,game_id,analysis_hash,observed_at,payload)
      SELECT ${body.league},${body.gameId},${hash},${body.observedAt}::timestamptz,payload FROM input ON CONFLICT DO NOTHING)
    SELECT encode(sha256(convert_to(payload::text,'UTF8')),'hex') AS payload_digest FROM input`;
  const digest=submitted[0]?.payload_digest;
  if(!/^[a-f0-9]{64}$/.test(digest||''))throw Error('SOCCER_ANALYSIS_READBACK_FAILED');
  // A matching digest verifies every stored field without returning megabytes.
  // Earlier JSONB with a different numeric scale can have distinct PostgreSQL
  // text but the same historical JS revision; retain the original check then.
  let rows;
  const secret=process.env.SESSION_SECRET;
  if(secret&&await ensureHistoryProofs()){
    const proof=historyProofId(secret,body.league,body.gameId,body.date,hash,digest);
    try{
      rows=await sql()`WITH checked AS MATERIALIZED (
          SELECT CASE WHEN sha256(convert_to(payload::text,'UTF8'))=decode(${digest},'hex')
            THEN NULL ELSE payload END AS differing_payload FROM sports_soccer_analysis_v1
          WHERE league=${body.league} AND game_id=${body.gameId} AND analysis_hash=${hash}
        ), recorded AS (INSERT INTO sports_soccer_history_proofs_v1(proof_id,league,game_id,analysis_hash,payload_digest)
          SELECT ${proof},${body.league},${body.gameId},${hash},${digest} FROM checked WHERE differing_payload IS NULL
          ON CONFLICT DO NOTHING)
        SELECT differing_payload FROM checked`;
    }catch{ /* The immutable analysis readback remains mandatory below. */ }
  }
  rows??=await sql()`SELECT CASE WHEN sha256(convert_to(payload::text,'UTF8'))=decode(${digest},'hex')
      THEN NULL ELSE payload END AS differing_payload FROM sports_soccer_analysis_v1
    WHERE league=${body.league} AND game_id=${body.gameId} AND analysis_hash=${hash}`;
  if(!rows[0]||(rows[0].differing_payload!==null&&storageHash(rows[0].differing_payload)!==hash))throw Error('SOCCER_ANALYSIS_READBACK_FAILED');
  const receipt={persisted:true,revision:hash};
  verifiedSaves.set(receipt,{league:body.league,gameId:body.gameId,date:body.date,revision:hash,serialized});
  return receipt;
}

export async function loadSoccerAnalysisRevision(league,gameId,date,revision){
  if(!['epl','ucl'].includes(league)||!new RegExp(`^soccer:${league}:\\d{1,16}$`).test(gameId)||!validSoccerDate(date)||!/^[a-f0-9]{64}$/.test(revision||''))throw Object.assign(Error('原分析版本不正確。'),{status:400});
  await schema();
  const rows=await sql()`SELECT analysis_hash,payload FROM sports_soccer_analysis_v1 WHERE league=${league} AND game_id=${gameId} AND analysis_hash=${revision} AND payload->>'date'=${date}`;
  if(!rows[0]||storageHash(rows[0].payload)!==rows[0].analysis_hash)throw Object.assign(Error('找不到可核對的原分析版本。'),{status:400});
  return{...rows[0].payload,persisted:true,revision};
}

export async function listSoccerAnalysisBoard(league,date,through){
  if(!['epl','ucl'].includes(league)||![date,through].every(validSoccerDate)||through<date||Date.parse(through)-Date.parse(date)>14*86400000)throw Object.assign(Error('分析日期範圍不正確。'),{status:400});
  await schema();
  // A superseded request can finish with newer evidence than the active run.
  // Restore the fenced active version first; otherwise retain latest history.
  const rows=await sql()`SELECT DISTINCT ON (a.game_id,a.payload->>'date') a.analysis_hash,a.payload,
    h.requested_run_id,h.requested_seq,h.quote_generation,h.valid_until,clock_timestamp() AS checked_at,
    COALESCE(h.published_revision=a.analysis_hash AND h.valid_until>clock_timestamp()
      AND h.quote_generation=COALESCE(s.quote_generation,0)
      AND r.run_id IS NOT NULL AND e.run_id IS NOT NULL
      AND a.payload->>'analysisRunId'=r.run_id
      AND a.payload->>'league'=a.league AND a.payload->>'gameId'=a.game_id,false) AS is_current
    FROM sports_soccer_analysis_v1 a
    LEFT JOIN sports_soccer_analysis_heads_v2 h ON h.league=a.league AND h.game_id=a.game_id AND h.board_date=(a.payload->>'date')::date
    LEFT JOIN sports_soccer_analysis_runs_v2 r ON r.run_id=h.requested_run_id
      AND r.league=h.league AND r.game_id=h.game_id AND r.board_date=h.board_date
      AND r.request_seq=h.requested_seq AND r.quote_generation=h.quote_generation
    LEFT JOIN sports_soccer_analysis_events_v2 e ON e.run_id=r.run_id AND e.analysis_revision=h.published_revision
      AND e.analysis_status='COMPLETED' AND e.qa_flag<>'BLOCKED' AND e.selection_result='RESEARCH_SHADOW'
    LEFT JOIN sports_soccer_source_heads_v2 s ON s.league=h.league AND s.board_date=h.board_date
    WHERE a.league=${league} AND a.payload->>'date'>=${date} AND a.payload->>'date'<=${through}
    ORDER BY a.game_id,a.payload->>'date',is_current DESC,a.observed_at DESC,a.analysis_hash DESC LIMIT 250`;
  const results=[];
  for(const r of rows){
    if(storageHash(r.payload)!==r.analysis_hash||r.payload.league!==league)throw Error('SOCCER_ANALYSIS_HISTORY_CORRUPTED');
    const currentStatus=r.is_current===true?{analysisRunId:r.requested_run_id,qualificationVersion:String(r.requested_seq),
      quoteGeneration:String(r.quote_generation),revision:r.analysis_hash,checkedAt:new Date(r.checked_at).toISOString(),
      validUntil:new Date(r.valid_until).toISOString(),publishedCurrent:true,reason:'ACTIVE',analysisStatus:'COMPLETED',
      selectionResult:'RESEARCH_SHADOW',formalScoringEnabled:false,executable:false}:null;
    if(r.is_current===true){await restoreSoccerCurrentSourceAvailability(r.payload?.evidence);await restoreSoccerPrematchInputAvailability(r.payload?.evidence);}
    results.push(publishSoccerAnalysisCandidates({...r.payload,persisted:true,revision:r.analysis_hash,publishedCurrent:r.is_current===true}, {currentStatus}));
  }
  return results;
}
