import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { normalizeSoccerSchedule } from '../lib/soccer/data.js';
import { normalizeSoccerPrematch } from '../lib/soccer/prematch.js';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';

const fixture = await soccerSqlFixture(), { db } = fixture;
const keys = ['DATABASE_URL', 'DATABASE_V2_URL'], oldEnv = Object.fromEntries(keys.map(key => [key, process.env[key]]));
process.env.DATABASE_URL = 'postgres://fixture.invalid/soccer-source-document'; delete process.env.DATABASE_V2_URL;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const iso = value => new Date(value).toISOString();
const raw = JSON.parse(fs.readFileSync(new URL('./fixtures/soccer/epl-summary.json', import.meta.url)));
const now = Date.now(), fetched = now - 1000;
function evidenceFor({ payload = structuredClone(raw), kickoff = now + 3600000, fetchedAt = iso(fetched), source: supplied = {} } = {}) {
  payload.header.date = iso(kickoff); payload.header.competitions[0].date = payload.header.date;
  payload.header.competitions[0].status = { type: { state: 'pre', completed: false, name: 'STATUS_SCHEDULED' } };
  const source = { provider: 'ESPN', url: `https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=${payload.header.id}`,
    requestedAt: iso(Date.parse(fetchedAt) - 5), fetchedAt, contentHash: hash(payload), ...supplied };
  const competition = payload.header.competitions[0];
  const game = normalizeSoccerSchedule({ leagues: [payload.header.league], events: [{ ...payload.header, date: competition.date, status: competition.status }] }, 'epl', source).games[0];
  const evidence = normalizeSoccerPrematch(payload, game, source, Math.max(now, Date.parse(fetchedAt)));
  assert.equal(evidence.ok, true);
  return { evidence, payload, source };
}
try {
  const { archiveSoccerSourceDocument, loadSoccerSourceDocument, soccerSourceDocumentProof, SOCCER_SOURCE_DOCUMENT_MAX_BYTES } = await import('../lib/soccer/source-document-store.js');
  const first = evidenceFor(), serialized = JSON.stringify(first.evidence);
  assert.equal(serialized.includes('lastFiveGames'), false, 'the private document never serializes into normalized evidence');
  const privateDocument = soccerSourceDocumentProof(first.evidence);
  assert.deepEqual(JSON.parse(privateDocument.text), first.payload);
  assert.equal(privateDocument.binding.contentHash, hash(first.payload));
  assert.equal(soccerSourceDocumentProof(structuredClone(first.evidence)), null, 'public copies cannot recover a private source document');
  privateDocument.binding.contentHash = '0'.repeat(64);
  assert.equal(soccerSourceDocumentProof(first.evidence).binding.contentHash, hash(first.payload), 'document getters are detached from private bindings');
  const receipt = await archiveSoccerSourceDocument(first.evidence);
  assert.equal(receipt.status, 'ARCHIVED'); assert.equal(receipt.persisted, true); assert.equal(receipt.prematchReceipt, true);
  assert.equal(receipt.representation, 'NORMALIZED_JSON_DOCUMENT');
  assert.equal(receipt.normalizedDocumentHashRecomputed, true); assert.equal(receipt.rawSourceHashRecomputed, false);
  assert.equal(receipt.sourcePublishedAt, null); assert.equal(receipt.historicalAvailabilityVerified, false);
  assert.equal(receipt.independentlyConfirmed, false); assert.equal(receipt.formalEligible, false);
  assert.ok(Date.parse(receipt.recordedAt) >= now, 'receipt time comes from the real database clock, not the old source fetch');
  assert.equal(receipt.fetchedAt, iso(fetched)); assert.ok(JSON.stringify(receipt).length < 2000);
  assert.equal(Object.hasOwn(receipt, 'document'), false); assert.equal(Object.hasOwn(receipt, 'document_text'), false);
  const loaded = await loadSoccerSourceDocument(receipt.receiptId);
  assert.deepEqual(loaded.document, first.payload); assert.equal(hash(loaded.document), receipt.contentHash);
  assert.deepEqual(loaded.receipt, receipt);
  const { buildSoccerAnalysis } = await import('../lib/soccer/analysis.js');
  const withoutArchive = buildSoccerAnalysis({ evidence: first.evidence, now });
  first.evidence.sourceDocumentArchive = receipt;
  const withArchive = buildSoccerAnalysis({ evidence: first.evidence, now });
  for (const field of ['prediction', 'halfTimePrediction', 'personnelPrediction', 'scenarioResearch'])
    assert.deepEqual(withArchive[field], withoutArchive[field], `archiving cannot alter ${field}`);
  assert.equal(withArchive.formalScoringEnabled, false); assert.equal(withArchive.executable, false);
  assert.deepEqual(await archiveSoccerSourceDocument(first.evidence), receipt, 'retry never replaces the first receipt clock');
  const second = evidenceFor({ fetchedAt: iso(fetched + 100) });
  const secondReceipt = await archiveSoccerSourceDocument(second.evidence);
  assert.notEqual(secondReceipt.receiptId, receipt.receiptId);
  assert.equal(secondReceipt.contentHash, receipt.contentHash);
  assert.equal(secondReceipt.documentRecordedAt, receipt.documentRecordedAt);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports_soccer_source_documents_v1')).rows[0].n, 1);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports_soccer_source_document_observations_v1')).rows[0].n, 2);
  for (const table of ['documents', 'document_observations']) {
    await assert.rejects(() => db.query(`UPDATE sports_soccer_source_${table}_v1 SET content_hash=content_hash`), /SOCCER_IMMUTABLE_HISTORY/);
    await assert.rejects(() => db.query(`DELETE FROM sports_soccer_source_${table}_v1`), /SOCCER_IMMUTABLE_HISTORY/);
  }
  for (const forged of [structuredClone(first.evidence), JSON.parse(JSON.stringify(first.evidence)), { ...first.evidence }]) {
    const rejected = await archiveSoccerSourceDocument(forged);
    assert.equal(rejected.persisted, false); assert.equal(rejected.reason, 'SOURCE_DOCUMENT_PRIVATE_PROOF_MISSING');
  }
  for (const mutate of [e => { e.source.contentHash = 'f'.repeat(64); }, e => { e.source.url += '&event=9'; },
    e => { e.game.id = 'soccer:epl:9'; }, e => { e.game.startTime = iso(now + 7200000); },
    e => { e.source.fetchedAt = iso(now - 9000); }, e => { e.sourceEvidence.contentHashVerified = false; }]) {
    const value = evidenceFor(); mutate(value.evidence);
    assert.equal((await archiveSoccerSourceDocument(value.evidence)).reason, 'SOURCE_DOCUMENT_BINDING_CHANGED');
  }
  const mutatedRaw = evidenceFor(), originalRaw = structuredClone(mutatedRaw.payload);
  mutatedRaw.payload.postNormalizationMutation = 'must not alter private original serialization';
  assert.deepEqual((await loadSoccerSourceDocument((await archiveSoccerSourceDocument(mutatedRaw.evidence)).receiptId)).document, originalRaw);
  for (const source of [{ contentHash: 'wrong' }, { url: 'https://evil.invalid/summary?event=401878769' },
    { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/uefa.champions/summary?event=401878769' },
    { url: 'https://site.api.espn.com/apis/site/v2/sports/soccer/eng.1/summary?event=9' }]) {
    const value = evidenceFor({ source });
    assert.equal((await archiveSoccerSourceDocument(value.evidence)).persisted, false);
  }
  const oversized = structuredClone(raw); oversized.testPadding = 'x'.repeat(SOCCER_SOURCE_DOCUMENT_MAX_BYTES);
  assert.equal((await archiveSoccerSourceDocument(evidenceFor({ payload: oversized }).evidence)).reason, 'SOURCE_DOCUMENT_BYTE_BUDGET');
  const past = evidenceFor({ kickoff: now - 1000, fetchedAt: iso(now - 3000) });
  assert.equal(past.evidence.phase, 'POSTSTART_AUDIT');
  const late = await archiveSoccerSourceDocument(past.evidence);
  assert.equal(late.status, 'ARCHIVED'); assert.equal(late.prematchReceipt, false, 'old fetch time cannot backdate the database receipt');
  assert.equal(late.timingStatus, 'AFTER_KICKOFF_DATABASE_RECEIPT');
  const futureSource = evidenceFor({ fetchedAt: iso(Date.now() + 3600000), kickoff: now + 7200000 });
  const futureReceipt = await archiveSoccerSourceDocument(futureSource.evidence);
  assert.equal(futureReceipt.prematchReceipt, false, 'a caller-supplied normalizer clock cannot move the real database clock');
  assert.equal(futureReceipt.timingStatus, 'QUARANTINED_SOURCE_TIME_AFTER_DATABASE_RECEIPT');
  const tamperedQuery = async (sql, params) => (await db.query(sql, params)).rows.map(row => ({ ...row, document_text: '{}', document_bytes: 2 }));
  await assert.rejects(() => loadSoccerSourceDocument(receipt.receiptId, { query: tamperedQuery }), /READBACK_FAILED/);
  const { withSoccerCaptureSourceReads } = await import('../lib/soccer/capture-source-reads.js');
  const captureEvidence={...first.evidence,sourceDocumentArchive:receipt};
  const rawTransport=globalThis.__SOCCER_TEST_SQL;
  let reads=0,failNext=null;
  globalThis.__SOCCER_TEST_SQL=async(queries,transaction)=>{
    if(queries.some(item=>item.query.includes('FROM sports_soccer_source_document_observations_v1 o JOIN'))){
      reads++;
      const failure=failNext;failNext=null;
      if(failure==='reject')throw Error('TEMPORARY_DATABASE_READ_FAILURE');
      if(failure==='absent')return [[]];
    }
    return rawTransport(queries,transaction);
  };
  try{
    const read=()=>loadSoccerSourceDocument(receipt.receiptId);
    await withSoccerCaptureSourceReads(captureEvidence,async()=>{
      const [a,b]=await Promise.all([read(),read()]);
      a.document.header.id='changed';a.receipt.league='changed';
      assert.deepEqual(b,await read());
      assert.equal(b.document.header.id,first.payload.header.id);
      assert.equal(reads,1,'two simultaneous plus one later immutable source read use one SQL query');
      await assert.rejects(()=>loadSoccerSourceDocument(receipt.receiptId,{query:tamperedQuery}),/READBACK_FAILED/);
      for(const wrongGame of [{...captureEvidence.game,league:'ucl'},{...captureEvidence.game,date:'2000-01-01'},
        {...captureEvidence.game,away:captureEvidence.game.home}]){
        const before=reads;
        await withSoccerCaptureSourceReads({...captureEvidence,game:wrongGame},()=>Promise.all([read(),read()]));
        assert.equal(reads-before,2,'a foreign match/date/side cannot retain another scope’s read');
      }
      const before=reads;await read();assert.equal(reads,before,'nested requests cannot replace the outer verified receipt');
    });
    for(const failure of ['reject','absent']){
      const start=reads;
      await withSoccerCaptureSourceReads(captureEvidence,async()=>{
        failNext=failure;
        const [leader,follower]=await Promise.allSettled([read(),read()]);
        assert.equal(leader.status,'rejected');
        assert.equal(follower.status,'fulfilled');
        assert.equal(follower.value.receipt.receiptId,receipt.receiptId);
      });
      assert.equal(reads-start,2,'a follower still gets its own attempt if the leader failed');
    }
    const before=reads;
    await withSoccerCaptureSourceReads(captureEvidence,async()=>{
      failNext='reject';await assert.rejects(read,/TEMPORARY_DATABASE_READ_FAILURE/);
      failNext='absent';await assert.rejects(read,/READBACK_FAILED/);
      await read();await read();
    });
    assert.equal(reads-before,3,'rejected and missing reads retry inside the same capture');
    await read();await read();assert.equal(reads-before,5,'outside the capture every audit reads the DB again');
  }finally{globalThis.__SOCCER_TEST_SQL=rawTransport;}
  console.log('PASS source document PostgreSQL archive: exact normalized JSON hash/readback, body dedup, per-fetch immutable DB clock, bounded private proof, scope/tamper/clone rejection, compact receipts, no historical or formal promotion');

  // Exercise the shipped service, including storage loss. Override only the
  // unrelated research/journal dependencies; the real normalizer and store run.
  const { analyzeSoccerGame } = await import('../lib/soccer/analysis-service.js');
  let builtReceipt, savedBody;
  const makeDeps = value => ({
    enrichSoccerPrematchInputs: async evidence => evidence,
    ensureSoccerForwardProtocol: async () => { throw Error('unrelated forward capture disabled'); },
    beginSoccerAnalysisRun: async () => ({ runId: 'source-archive-fixture', requestSeq: '1', quoteGeneration: '0', startedAt: iso(now) }),
    fetchSoccerSchedule: async () => ({ ok: true, games: [value.evidence.game] }), recordSoccerCohort: async () => {},
    fetchSoccerPrematch: async () => value.evidence,
    fetchSoccerTeamXg: async () => ({ ok: false, reason: 'TEAM_XG_NOT_PART_OF_FIXTURE' }),
    fetchSoccerWorkload: async () => ({ ok: false, status: 'INCOMPLETE', teams: {}, sources: [] }),
    loadSoccerReaderSnapshot: async () => null, listSoccerAnalysis: async () => [],
    buildSoccerAnalysis: ({ evidence }) => { builtReceipt = evidence.sourceDocumentArchive; return { evidence, status: 'RESEARCH_ONLY', analysisStatus: 'COMPLETED', qaFlag: 'WARN', selectionResult: 'RESEARCH_SHADOW', formalScoringEnabled: false, executable: false }; },
    saveSoccerAnalysis: async value => { savedBody = value; return { persisted: true, revision: 'f'.repeat(64) }; },
    finishSoccerAnalysisRun: async () => ({ publishedCurrent: false }), getSoccerCurrentResearchStatus: async () => null,
  });
  const serviceValue = evidenceFor(), request = { league: 'epl', date: serviceValue.evidence.game.date, eventId: serviceValue.evidence.game.sourceId };
  let result = await analyzeSoccerGame(request, makeDeps(serviceValue));
  assert.equal(result.status, 200); assert.equal(builtReceipt.status, 'ARCHIVED');
  assert.equal(savedBody.evidence.sourceDocumentArchive.receiptId, builtReceipt.receiptId);
  assert.equal(JSON.stringify(savedBody).includes('lastFiveGames'), false);
  // A slow operation in one independent ledger/source must not serialize its
  // siblings. Check ordering of starts and completions, not elapsed wall time.
  const serviceEvents = [];
  const observe = (label, operation) => async (...args) => {
    serviceEvents.push(`${label}:start`);
    await new Promise(resolve => setImmediate(resolve));
    try { return await operation(...args); } finally { serviceEvents.push(`${label}:done`); }
  };
  const before = (first, second) => {
    assert.ok(serviceEvents.includes(first) && serviceEvents.includes(second)
      && serviceEvents.indexOf(first) < serviceEvents.indexOf(second), `${first} before ${second}: ${serviceEvents}`);
  };
  const scoped = evidenceFor(), independent = makeDeps(scoped);
  delete independent.enrichSoccerPrematchInputs;
  let priorQuery, priorConsumed, releaseSources, workloadRead;
  const heldSources = new Promise(resolve => { releaseSources = resolve; });
  const workloadAvailable = new Promise(resolve => { workloadRead = resolve; });
  function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  }
  const claimStarted = deferred(), heldClaim = deferred();
  const xgArchiveStarted = deferred(), heldXgArchive = deferred();
  const pending = analyzeSoccerGame(request, { ...independent,
    ensureSoccerMinutesForwardProtocol: observe('minutes-protocol', () => true),
    ensureSoccerForwardProtocol: observe('forward-protocol', () => true),
    beginSoccerAnalysisRun: observe('begin', async (...args) => {
      claimStarted.resolve();
      await heldClaim.promise;
      return independent.beginSoccerAnalysisRun(...args);
    }),
    fetchSoccerSchedule: observe('schedule', independent.fetchSoccerSchedule),
    fetchSoccerWeather: observe('weather', () => { throw Error('provider offline'); }),
    fetchSoccerWorkload: observe('workload', async (...args) => {
      const workload = await independent.fetchSoccerWorkload(...args); workloadRead(); return workload;
    }),
    fetchSoccerMatchConditionsEvidence: observe('conditions', ({ game, evidence, workload }) => {
      assert.equal(game, scoped.evidence.game);
      assert.equal(evidence, scoped.evidence);
      assert.equal(workload.status, 'INCOMPLETE');
      return { travel: { status: 'UNKNOWN', reason: 'FIXTURE_TRAVEL_UNAVAILABLE' } };
    }),
    fetchSoccerTeamXg: observe('xg', async game => {
      await heldSources;
      return { ok: true, status: 'PROVIDER_REPORTED', league: game.league, gameId: game.id, date: game.date,
        startTime: game.startTime, teams: { home: game.home, away: game.away },
        modelEffectApplied: false, formalEligible: false, executable: false };
    }),
    archiveSoccerTeamXg: async () => {
      xgArchiveStarted.resolve();
      await heldXgArchive.promise;
      throw Error('xG archive unavailable');
    },
    archiveSoccerSourceDocument: observe('document', async (...args) => { await heldSources; return archiveSoccerSourceDocument(...args); }),
    loadSoccerReaderSnapshot: observe('reader', () => { throw Error('reader unavailable'); }),
    listSoccerAnalysis: observe('prior', (...args) => { priorQuery = args; return [{ revision: 'prior' }]; }),
    buildSoccerAnalysis: input => { priorConsumed = input.previous; return independent.buildSoccerAnalysis(input); },
    saveSoccerAnalysis: observe('save', independent.saveSoccerAnalysis),
    captureSoccerCalibrationShadow: observe('calibration', () => { throw Error('ledger unavailable'); }),
    captureSoccerMinutesForward: observe('minutes', () => ({ status: 'MINUTES_FIXTURE' })),
    captureSoccerForwardSnapshot: observe('forward', () => ({ status: 'FORWARD_FIXTURE' })),
    finishSoccerAnalysisRun: observe('publish', independent.finishSoccerAnalysisRun),
  });
  await claimStarted.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(serviceEvents.includes('schedule:done'), 'the schedule can complete while its journal claim is held');
  assert.ok(!serviceEvents.includes('workload:start'), 'source acquisition waits for the journal claim');
  heldClaim.resolve();
  await workloadAvailable;
  await new Promise(resolve => setImmediate(resolve));
  const beforeRelease = [...serviceEvents];
  releaseSources();
  await xgArchiveStarted.promise;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scoped.evidence.travel.reason, 'FIXTURE_TRAVEL_UNAVAILABLE', 'enrichment proceeds during a held xG archive');
  assert.ok(!serviceEvents.includes('reader:start') && !serviceEvents.includes('prior:start'));
  heldXgArchive.resolve();
  result = await pending;
  assert.equal(result.payload.evidence.xg.sourceDocumentArchive.reason, 'TEAM_XG_SOURCE_STORAGE_UNAVAILABLE');
  assert.ok(beforeRelease.includes('conditions:start'), 'match conditions start while xG and the summary archive are held');
  assert.ok(!beforeRelease.includes('reader:start'), 'the quote read still waits for all evidence');
  assert.equal(serviceEvents.filter(event => event === 'conditions:start').length, 1);
  assert.equal(result.payload.evidence.travel.reason, 'FIXTURE_TRAVEL_UNAVAILABLE');
  assert.equal(result.status, 200);
  assert.equal(result.payload.readerUnavailable, true);
  assert.equal(result.payload.evidence.weather.reason, 'WEATHER_SOURCE_UNAVAILABLE');
  assert.equal(result.payload.calibrationShadowCapture.persisted, false);
  assert.equal(result.payload.minutesForwardCapture.status, 'MINUTES_FIXTURE');
  assert.equal(result.payload.forwardCapture.status, 'FORWARD_FIXTURE');
  assert.deepEqual(priorQuery, [request.league, scoped.evidence.game.id, request.date, { limit: 1 }]);
  assert.deepEqual(priorConsumed, { revision: 'prior' });
  before('minutes-protocol:start', 'forward-protocol:done');
  before('minutes-protocol:done', 'begin:start');
  before('forward-protocol:done', 'begin:start');
  before('weather:start', 'workload:done');
  before('document:start', 'workload:done');
  before('prior:start', 'reader:done');
  before('forward:start', 'calibration:done');
  for (const ledger of ['calibration', 'minutes', 'forward']) {
    before('save:done', `${ledger}:start`);
    before(`${ledger}:done`, 'publish:start');
  }
  for (const claimFails of [true, false]) {
    const gate = deferred(), earlyScheduleError = deferred(), terminal = [];
    const rejectedRead = analyzeSoccerGame(request, { ...independent,
      ensureSoccerMinutesForwardProtocol: async () => true, ensureSoccerForwardProtocol: async () => true,
      beginSoccerAnalysisRun: async (...args) => {
        await gate.promise;
        if (claimFails) throw Error('journal unavailable');
        return independent.beginSoccerAnalysisRun(...args);
      },
      fetchSoccerSchedule: async () => { earlyScheduleError.resolve(); throw Error('scoreboard unavailable'); },
      finishSoccerAnalysisRun: async (run, status) => { terminal.push({ run, status }); },
    });
    await earlyScheduleError.promise;
    gate.resolve();
    const failed = await rejectedRead;
    assert.equal(failed.status, 503);
    assert.equal(failed.payload.code, 'SOCCER_ANALYSIS_OR_STORAGE_FAILED');
    assert.equal(failed.payload.journalPersisted, !claimFails);
    assert.equal(terminal.length, claimFails ? 0 : 1);
    if (!claimFails) assert.equal(terminal[0].status.analysisStatus, 'FAILED');
  }
  const unavailableValue = evidenceFor();
  result = await analyzeSoccerGame(request, { ...makeDeps(unavailableValue), archiveSoccerSourceDocument: async () => { throw Error('private connection detail'); } });
  assert.equal(result.status, 200); assert.equal(builtReceipt.reason, 'SOURCE_DOCUMENT_STORAGE_UNAVAILABLE');
  assert.equal(builtReceipt.persisted, false); assert.equal(builtReceipt.prematchReceipt, false);
  assert.equal(JSON.stringify(result).includes('private connection detail'), false);
  result = await analyzeSoccerGame(request, makeDeps({ evidence: structuredClone(evidenceFor().evidence) }));
  assert.equal(result.status, 200); assert.equal(builtReceipt.reason, 'SOURCE_DOCUMENT_PRIVATE_PROOF_MISSING');
  console.log('PASS source document service: archive precedes build/save, compact receipt persists, missing private proof and storage failure remain explicit while research continues');
} finally {
  for (const key of keys) { if (oldEnv[key] === undefined) delete process.env[key]; else process.env[key] = oldEnv[key]; }
  await fixture.close();
}
