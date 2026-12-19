import assert from 'node:assert/strict';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { soccerPredictionLiveFixture } from './helpers/soccer-prediction-live-fixture.mjs';

// Run real PostgreSQL on a generated match, with both provider and Neon transports local.
const fixture=await soccerSqlFixture();
const original=globalThis.__SOCCER_TEST_SQL;
const previous=Object.fromEntries(['DATABASE_URL','DATABASE_V2_URL','SESSION_SECRET'].map(k=>[k,process.env[k]]));
process.env.DATABASE_URL='postgres://fixture.invalid/reader-egress-refresh';
delete process.env.DATABASE_V2_URL;
const key=process.env.SESSION_SECRET='fixture-refresh-proof';
const reads=[];
let corrupt=false;
globalThis.__SOCCER_TEST_SQL=async (batch,transaction)=>{
  // Simulate a changed field outside the projection without altering the immutable database.
  const statements=corrupt?batch.map(item=>({...item,query:item.query.replace(
    'SELECT a.game_id,a.analysis_hash,a.payload FROM sports_soccer_analysis_runs_v2',
    `SELECT a.game_id,a.analysis_hash,a.payload || '{"unseen":"changed"}'::jsonb AS payload FROM sports_soccer_analysis_runs_v2`)})):batch;
  const results=await original(statements,transaction);
  for(const [i,{query}] of statements.entries()){
    const claim=query.includes('AS checked_at,h.requested_run_id,h.requested_seq,h.quote_generation,')&&query.includes('AS processing');
    const finish=query.includes('analysis_hash,clock_timestamp() AS checked_at FROM sports_soccer_analysis_v1');
    if(claim||finish)reads.push({operation:claim?'claim':'finish',compact:query.includes('AS refresh_digest'),
      bytes:Buffer.byteLength(JSON.stringify(results[i])),row:results[i][0]});
  }
  return results;
};
try{
  const {enqueueSoccerReaderAnalysis,drainSoccerReaderAnalysis,soccerReaderAnalysisCandidates}=await import('../lib/soccer/reader-auto-analysis.js');
  const {claimSoccerReaderCurrentRefresh,soccerReaderRefreshDeadline}=await import('../lib/soccer/reader-current-refresh.js');
  const {saveSoccerReaderSnapshot,loadSoccerReaderSnapshot}=await import('../lib/soccer/reader-store.js');
  const {analyzeSoccerGame}=await import('../lib/soccer/analysis-service.js');
  const {soccerMarketEconomicPriceIdentity}=await import('../lib/soccer/market-return-validation.js');
  const f=await soccerPredictionLiveFixture({now:Date.now()-4000});
  const {league,date,game}=f;
  async function drain(){
    await enqueueSoccerReaderAnalysis(league,date);
    return drainSoccerReaderAnalysis({league,date,schedule:async()=>f.board,
      analyze:(input,overrides)=>analyzeSoccerGame(input,{...overrides,
        fetchSoccerPrematch:async()=>structuredClone(f.evidence),
        fetchSoccerWorkload:async()=>({ok:false,status:'INCOMPLETE',teams:{},sources:[],modelEffectApplied:false,executable:false}),
        fetchSoccerTeamXg:async()=>({ok:false,reason:'SYNTHETIC_NO_MATCH_NPXG'}),
        enrichSoccerPrematchInputs:async evidence=>evidence,
      })});
  }
  await saveSoccerReaderSnapshot(f.readerPayload);
  const first=await drain();
  assert.equal(first.captured,1,JSON.stringify(first));
  const [candidate]=soccerReaderAnalysisCandidates(await loadSoccerReaderSnapshot(league,date),f.board,{league,date});
  const readStats={compact:0,full:0};
  const claim=()=>{reads.length=0;return claimSoccerReaderCurrentRefresh(candidate,{readStats});};
  delete process.env.SESSION_SECRET;
  const baseline=await claim();
  assert.equal(baseline.reason,'REFRESH_NOT_DUE');
  assert.deepEqual(reads.map(r=>r.compact),[false]);
  const [full]=reads;
  process.env.SESSION_SECRET=key;
  const compact=await claim();
  assert.equal(compact.reason,baseline.reason);
  assert.equal(compact.refreshDeadlineAt,baseline.refreshDeadlineAt);
  assert.equal(compact.nextDueAt,baseline.nextDueAt);
  assert.deepEqual(reads.map(r=>r.compact),[true]);
  const [small]=reads;
  assert.ok(small.bytes<full.bytes/5,'compact reads must omit forecasts and large evidence');
  const prices=snapshot=>snapshot.directions.flatMap(d=>d.quotes||[]).map(q=>
    soccerMarketEconomicPriceIdentity({league,gameId:game.id,snapshot},q));
  assert.ok(prices(full.row.payload).length>0);
  assert.deepEqual(prices(small.row.payload),prices(full.row.payload));
  assert.equal(soccerReaderRefreshDeadline(small.row.payload,candidate),soccerReaderRefreshDeadline(full.row.payload,candidate));

  process.env.SESSION_SECRET='rotated-fixture-key';
  assert.equal((await claim()).reason,'REFRESH_NOT_DUE');
  assert.deepEqual(reads.map(r=>r.compact),[true,false],'untrusted proof must trigger canonical check');
  process.env.SESSION_SECRET=key;
  corrupt=true;
  assert.equal((await claim()).reason,'REFRESH_SNAPSHOT_UNVERIFIED');
  assert.deepEqual(reads.map(r=>r.compact),[true,false]);
  assert.deepEqual(readStats,{compact:1,full:3});
  corrupt=false;

  // A due claim and its fenced publication must use the same compact path.
  const observedAt=new Date(Date.now()-500).toISOString();
  await saveSoccerReaderSnapshot({...f.readerPayload,observedAt,pageActivityAt:observedAt});
  await fixture.db.query(`UPDATE sports_soccer_analysis_heads_v2 SET valid_until=clock_timestamp()+interval '60 seconds'
    WHERE league=$1 AND board_date=$2::date AND game_id=$3`,[league,date,game.id]);
  reads.length=0;
  const renewed=await drain();
  assert.equal(renewed.refreshed,1,JSON.stringify(renewed));
  assert.ok(reads.some(r=>r.operation==='claim')&&reads.some(r=>r.operation==='finish'));
  assert.ok(reads.every(r=>r.compact));
  assert.deepEqual(renewed.refreshReads,{compact:2,full:0});
  console.log('PASS signed Reader renewal, identity/deadline parity, canonical fallback and hidden corruption rejection. Fixture JSON bytes',
    {fullClaim:full.bytes,compactClaim:small.bytes,compactFinish:reads.find(r=>r.operation==='finish').bytes});
}finally{
  for(const [name,value] of Object.entries(previous))if(value===undefined)delete process.env[name];else process.env[name]=value;
  await fixture.close();
}
