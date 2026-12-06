import assert from 'node:assert/strict';
import fs from 'node:fs';
import { soccerPredictionLiveFixture } from './helpers/soccer-prediction-live-fixture.mjs';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { publishSoccerAnalysisCandidates } from '../lib/soccer/candidate-publication.js';
import { soccerReaderIdentityVerified } from '../lib/soccer/reader-identity-proof.js';
import { soccerCandidatePayloadValid } from '../lib/soccer/candidate-qualification.js';
import { soccerAnalysisHash } from '../lib/soccer/analysis.js';

// Real parser/normalizer, scoped identity proof, immutable PostgreSQL save,
// publication and readback; invented games/quotes only, no Production mutation.
const fixtureDb = await soccerSqlFixture();
const keys = ['DATABASE_URL', 'DATABASE_V2_URL'], previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const cases = [], timings = [];
try {
  process.env.DATABASE_URL = 'postgres://fixture.invalid/prediction-service'; delete process.env.DATABASE_V2_URL;
  const { analyzeSoccerGame, loadSoccerCurrentAnalysis } = await import('../lib/soccer/analysis-service.js');
  const { loadSoccerAnalysisRevision, loadSoccerHistoricalPrediction, listSoccerAnalysis } = await import('../lib/soccer/analysis-store.js');
  const { archiveSoccerManualRecord, changeSoccerManualRecordStatus, listSoccerManualRecords } = await import('../lib/soccer/manual-record-store.js');
  const { saveSoccerReaderSnapshot } = await import('../lib/soccer/reader-store.js');
  for (const league of ['epl', 'ucl']) {
    const f = await soccerPredictionLiveFixture({ league });
    await saveSoccerReaderSnapshot(f.readerPayload);
    const query = { league, date: f.date, eventId: f.game.sourceId };
    const began = performance.now();
    const actual = await analyzeSoccerGame(query, {
      fetchSoccerSchedule: async () => f.board, fetchSoccerPrematch: async () => structuredClone(f.evidence),
      fetchSoccerWorkload: async () => ({ ok: false, status: 'INCOMPLETE', teams: {}, sources: [], modelEffectApplied: false, executable: false }),
      fetchSoccerTeamXg: async () => ({ ok: false, reason: 'SYNTHETIC_NO_MATCH_NPXG' }),
      enrichSoccerPrematchInputs: async evidence => evidence,
      ensureSoccerForwardProtocol: async () => { throw Error('Unrelated forward store not part of this test'); },
      ensureSoccerMinutesForwardProtocol: async () => { throw Error('Unrelated minute store not part of this test'); },
      captureSoccerCalibrationShadow: async () => ({ status: 'NOT_CAPTURED', persisted: false, formalEligible: false, executable: false }),
    });
    assert.equal(actual.status, 200, JSON.stringify(actual.payload));
    const result = actual.payload, now = Date.now(), quotes = result.directions.flatMap(direction => direction.quotes);
    assert.equal(result.analysisStatus, 'COMPLETED'); assert.equal(result.qaFlag, 'WARN');
    assert.equal(result.persisted, true); assert.equal(result.publishedCurrent, true);
    assert.equal(result.formalScoringEnabled, false); assert.equal(result.executable, false);
    assert.equal(result.qualification.eligible, false); assert.equal(soccerCandidatePayloadValid(result, now), true);
    assert.equal(soccerReaderIdentityVerified(result), true);
    assert.equal(result.predictionContext.mode, 'PREDICTION');
    assert.equal(result.predictionContext.contextualGoalEffectApplied, false);
    assert.ok(result.missing.length > 0, 'unknown observations stay missing and do not block forecasts');
    assert.equal(quotes.length, 8); assert.equal(result.predictionScoringSummary.scoredQuoteCount, 8);
    assert.equal(result.predictionScoringSummary.currentQuoteCount, 8);
    assert.ok(quotes.some(quote => quote.predictionQualification.eligible), 'favorable invented original price produces a computed candidate');
    for (const quote of quotes) {
      assert.equal(quote.predictionScore.status, 'PREDICTION_SCORE_AVAILABLE');
      assert.equal(quote.predictionScore.totalModelError, null);
      assert.equal(quote.predictionScore.formalEligible, false); assert.equal(quote.scoring.S, null);
      assert.equal(quote.eligible, false); assert.equal(quote.predictionQualification.status, 'CURRENT_PREDICTION');
      assert.equal(quote.predictionQualification.sourceQuoteKey, quote.key);
      assert.equal(quote.predictionQualification.analysisRevision, result.revision);
    }
    cases.push({ name: `${league}-current`, game: f.game, result, now, expectPredictionScore: true, expectRanked: true });
    const loaded = await loadSoccerCurrentAnalysis(league, f.date, f.game.sourceId);
    assert.equal(loaded.currentVersion.revision, result.revision);
    assert.equal(loaded.currentVersion.predictionScoringSummary.currentQuoteCount, 8);
    assert.equal(loaded.currentVersion.formalScoringEnabled, false);
    const saved = await loadSoccerAnalysisRevision(league, f.game.id, f.date, result.revision);
    assert.equal(saved.predictionContext.mode, 'PREDICTION');
    assert.equal(saved.directions.flatMap(direction => direction.quotes).filter(quote => quote.predictionScore?.status === 'PREDICTION_SCORE_AVAILABLE').length, 8);
    const savedBody = (await fixtureDb.db.query('SELECT payload FROM sports_soccer_analysis_v1 WHERE analysis_hash=$1', [result.revision])).rows[0].payload;
    assert.ok(savedBody.directions.every(direction => direction.quotes.every(quote => !quote.predictionQualification)),
      'current receipts are response-time projections, never frozen into original history');
    const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
    assert.equal(soccerAnalysisHash(canonical(savedBody)), result.revision);

    const lateNow = now + 180001;
    const historical = publishSoccerAnalysisCandidates(result, { currentStatus: result.currentResearch, now: lateNow });
    assert.equal(historical.predictionScoringSummary.currentQuoteCount, 0);
    assert.ok(historical.directions.every(direction => direction.quotes.every(quote => quote.predictionQualification.status === 'HISTORICAL_PREDICTION'
      && quote.predictionQualification.eligible === false && quote.predictionScore.score !== null)));
    cases.push({ name: `${league}-historical`, game: f.game, result: historical, now: lateNow, expectPredictionScore: true, expectRanked: false });
    const staleHead = publishSoccerAnalysisCandidates(result, { currentStatus: { ...result.currentResearch, quoteGeneration: '999' }, now });
    assert.equal(staleHead.predictionScoringSummary.currentQuoteCount, 0);
    const forged = structuredClone(result);
    forged.directions.find(direction => direction.quotes.length).quotes[0].predictionScore.score = 10;
    const rejected = publishSoccerAnalysisCandidates(forged, { currentStatus: result.currentResearch, now });
    assert.equal(rejected.directions.find(direction => direction.quotes.length).quotes[0].predictionQualification.status, 'UNAVAILABLE');
    const missingReceipt = publishSoccerAnalysisCandidates({ ...result, persisted: false }, { currentStatus: result.currentResearch, now });
    assert.equal(missingReceipt.predictionScoringSummary.qualifiedQuoteCount, 0);
    timings.push({ league, analyzeAndPersistMs: Math.round(performance.now() - began) });

    const lowFixture = await soccerPredictionLiveFixture({ league, now, totalLine: '2.5', water: .01 });
    await saveSoccerReaderSnapshot(lowFixture.readerPayload);
    const lowRun = await analyzeSoccerGame({ league, date: lowFixture.date, eventId: lowFixture.game.sourceId }, {
      fetchSoccerSchedule: async () => lowFixture.board, fetchSoccerPrematch: async () => structuredClone(lowFixture.evidence),
      fetchSoccerWorkload: async () => ({ ok: false, status: 'INCOMPLETE', teams: {}, sources: [], modelEffectApplied: false, executable: false }),
      fetchSoccerTeamXg: async () => ({ ok: false, reason: 'SYNTHETIC_NO_MATCH_NPXG' }),
      enrichSoccerPrematchInputs: async evidence => evidence,
      ensureSoccerForwardProtocol: async () => { throw Error('Unrelated forward store not part of this test'); },
      ensureSoccerMinutesForwardProtocol: async () => { throw Error('Unrelated minute store not part of this test'); },
      captureSoccerCalibrationShadow: async () => ({ status: 'NOT_CAPTURED', persisted: false, formalEligible: false, executable: false }),
    });
    assert.equal(lowRun.status, 200, JSON.stringify(lowRun.payload));
    const low = lowRun.payload;
    assert.equal(low.publishedCurrent, true);
    assert.equal(low.predictionScoringSummary.scoredQuoteCount, 8);
    assert.equal(low.predictionScoringSummary.qualifiedQuoteCount, 0);
    cases.push({ name: `${league}-low`, game: lowFixture.game, result: low, now: Date.now(), expectPredictionScore: true, expectRanked: false });
    const latest = await loadSoccerCurrentAnalysis(league, lowFixture.date, lowFixture.game.sourceId);
    assert.equal(latest.currentVersion.revision, low.revision);
    const superseded = publishSoccerAnalysisCandidates(result, { currentStatus: latest.currentVersion.currentResearch, now: Date.now() });
    assert.equal(superseded.predictionScoringSummary.currentQuoteCount, 0, 'a real newer DB head fences the prior prediction');
    assert.equal(superseded.predictionScoringSummary.qualifiedQuoteCount, 0);
    const wrongPrice = structuredClone(low);
    wrongPrice.directions.find(direction => direction.quotes.length).quotes[0].water += .1;
    const wrongProjection = publishSoccerAnalysisCandidates(wrongPrice, { currentStatus: low.currentResearch, now: Date.now() });
    assert.equal(wrongProjection.directions.find(direction => direction.quotes.length).quotes[0].predictionQualification.status, 'UNAVAILABLE');
    const { beginSoccerAnalysisRun, getSoccerCurrentResearchStatus } = await import('../lib/soccer/journal.js');
    const reprice = await soccerPredictionLiveFixture({ league, totalLine: '2.5', water: .02 });
    await saveSoccerReaderSnapshot(reprice.readerPayload);
    const changedSource = await getSoccerCurrentResearchStatus(league, lowFixture.date, lowFixture.game.id);
    assert.equal(changedSource.reason, 'QUOTE_CHANGED');
    const repriced = publishSoccerAnalysisCandidates(low, { currentStatus: changedSource, now: Date.now() });
    assert.equal(repriced.predictionScoringSummary.currentQuoteCount, 0, 'a real Reader reprice immediately fences the prior prediction');
    assert.equal((await loadSoccerCurrentAnalysis(league, lowFixture.date, lowFixture.game.sourceId)).currentVersion, null);
    await beginSoccerAnalysisRun({ league, date: lowFixture.date, gameId: lowFixture.game.id });
    const pendingStatus = await getSoccerCurrentResearchStatus(league, lowFixture.date, lowFixture.game.id);
    assert.equal(pendingStatus.reason, 'REANALYSIS_PENDING');
    const pending = publishSoccerAnalysisCandidates(low, { currentStatus: pendingStatus, now: Date.now() });
    assert.equal(pending.predictionScoringSummary.currentQuoteCount, 0);
    assert.equal((await loadSoccerCurrentAnalysis(league, lowFixture.date, lowFixture.game.sourceId)).currentVersion, null);
    // The current price cannot inherit a score from an older quote, even
    // when the last actual prematch prediction is beyond normal history depth.
    const scope={league,date:low.date,gameId:low.gameId,evidence:{game:low.evidence.game}};
    for(let i=1;i<=6;i++){
      const observedAt=new Date(Date.parse(low.observedAt)+1000*i).toISOString();
      const unscored={...scope,observedAt,directions:[{quotes:[{water:.02}]}]};
      await fixtureDb.db.query('INSERT INTO sports_soccer_analysis_v1(league,game_id,analysis_hash,observed_at,payload) VALUES($1,$2,$3,$4,$5::jsonb)',
        [league,low.gameId,soccerAnalysisHash(canonical(unscored)),observedAt,JSON.stringify(unscored)]);
    }
    // Simulate a frequently reanalyzed game with many older immutable rows.
    // Once the nearest scored original is found, their JSON must stay unread.
    const older=Array.from({length:64},(_,i)=>{
      const observedAt=new Date(Date.parse(low.observedAt)-(i+1)*60000).toISOString();
      const payload={...scope,observedAt,directions:[]};
      return {revision:soccerAnalysisHash(canonical(payload)),observed_at:observedAt,payload};
    });
    await fixtureDb.db.query(`INSERT INTO sports_soccer_analysis_v1 (league,game_id,analysis_hash,observed_at,payload)
      SELECT $1,$2,revision,observed_at,payload FROM jsonb_to_recordset($3::jsonb)
      AS rows(revision text,observed_at timestamptz,payload jsonb)`,[league,low.gameId,JSON.stringify(older)]);
    const versions=await listSoccerAnalysis(league,low.gameId,low.date);
    assert.equal(versions.length,5);assert.ok(versions.every(row=>row.revision!==low.revision));
    let lookup,archived;
    const queryDb=globalThis.__SOCCER_TEST_SQL;
    globalThis.__SOCCER_TEST_SQL=(queries,transaction)=>{
      lookup=queries.find(({query})=>query.includes('PREDICTION_SCORE_AVAILABLE'))||lookup;
      return queryDb(queries,transaction);
    };
    try { archived=await loadSoccerHistoricalPrediction(versions[0]); }
    finally { globalThis.__SOCCER_TEST_SQL=queryDb; }
    const plan=(await fixtureDb.db.query('EXPLAIN (ANALYZE, FORMAT JSON) '+lookup.query,lookup.params)).rows[0]['QUERY PLAN'][0].Plan;
    const nodes=node=>[node,...(node.Plans||[]).flatMap(nodes)];
    const scoreFilter=nodes(plan).find(node=>node.Filter?.includes('PREDICTION_SCORE_AVAILABLE'));
    assert.ok(scoreFilter && scoreFilter['Actual Rows']+(scoreFilter['Rows Removed by Filter']||0)<=6,
      'scan only the five newer unscored JSON payloads and the matching prior prediction');
    assert.equal(archived.revision,low.revision);assert.equal(archived.status,'HISTORICAL_PREDICTION');
    assert.equal(archived.eligible,false);assert.equal(archived.executable,false);
    assert.equal(archived.quotes.length,8);assert.ok(archived.quotes.every(q=>q.water===.01));
    const originals=low.directions.flatMap(direction=>direction.quotes);
    for(const quote of archived.quotes){
      const original=originals.find(item=>item.key===quote.key);
      assert.equal(quote.unit,original.unit);assert.equal(quote.unit,'GOALS');
      assert.equal(quote.S,original.predictionScore.S);assert.equal(quote.W,original.predictionScore.W);
      assert.equal(quote.R,original.predictionScore.R_model);assert.equal(quote.observedAt,original.provenance.observedAt);
    }
    // Follow the record API's exact revision lookup after the head has lost
    // its price. A cancel, restore and reload must retain the archived terms.
    const quoteToRecord = archived.quotes[0];
    const originalRevision = await loadSoccerAnalysisRevision(league, archived.gameId, archived.date, archived.revision);
    const written = await archiveSoccerManualRecord(originalRevision, quoteToRecord.key);
    assert.equal(written.persistence, 'durable_database');
    for (const [action, status] of [['cancel', 'CANCELLED'], ['restore', 'OPEN']]) {
      await changeSoccerManualRecordStatus(league, archived.date, written.record.id, action);
      const reloaded = (await listSoccerManualRecords(league, archived.date)).find(record => record.id === written.record.id);
      assert.equal(reloaded.status, status); assert.equal(reloaded.analysisRevision, archived.revision);
      assert.equal(reloaded.quoteKey, quoteToRecord.key); assert.equal(reloaded.line, quoteToRecord.line);
      assert.equal(reloaded.water, quoteToRecord.water); assert.equal(reloaded.period, quoteToRecord.period);
    }
    assert.equal(await loadSoccerHistoricalPrediction(low),null,'already scored prices need no history lookup');
    const changedGame={...low.evidence.game,home:low.evidence.game.away};
    assert.equal(await loadSoccerHistoricalPrediction({...versions[0],evidence:{game:changedGame}}),null);

  }
  fs.writeFileSync('/tmp/soccer-prediction-ui-contract.json', JSON.stringify({ syntheticOnly: true, cases }));
  console.log(JSON.stringify({ ok: true, syntheticOnly: true, cases: cases.length, timings,
    checked: ['available-data forecasts', 'all 16 league/period/direction scores', 'real source identity', 'immutable PostgreSQL save and current readback',
      'favorable and low forecasts', 'source-generation/expiry fences', 'forged score rejection', 'no formal validation promotion'],
    uiContract: '/tmp/soccer-prediction-ui-contract.json' }));
} finally {
  for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  await fixtureDb.close();
}
