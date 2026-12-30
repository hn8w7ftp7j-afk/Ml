import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { normalizeSoccerSchedule } from '../lib/soccer/data.js';
import { normalizeSoccerPrematch } from '../lib/soccer/prematch.js';
import { soccerCalibrationHash, predictSoccerCalibrationResearch } from '../lib/soccer/calibration-research.js';
import { soccerCalibrationShadowArtifacts } from '../lib/soccer/calibration-frozen.js';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { soccerPersonnelInputsFixture } from './helpers/soccer-personnel-inputs-fixture.mjs';
import { attachSoccerPersonnelInputs } from '../lib/soccer/personnel-inputs.js';
import { archiveSoccerObservation } from '../lib/soccer/observation-store.js';

const fixture = await soccerSqlFixture(), { db } = fixture;
const previous = { DATABASE_URL: process.env.DATABASE_URL, DATABASE_V2_URL: process.env.DATABASE_V2_URL };
process.env.DATABASE_URL = 'postgres://fixture.invalid/calibration-shadow'; delete process.env.DATABASE_V2_URL;
const { analyzeSoccerGame, loadSoccerCurrentAnalysis } = await import('../lib/soccer/analysis-service.js');
const { buildSoccerAnalysis, soccerAnalysisHash } = await import('../lib/soccer/analysis.js');
const { captureSoccerCalibrationShadow, freezeSoccerCalibrationShadowCandidate, ensureSoccerCalibrationShadowStore,
  getSoccerCalibrationShadowReport, loadSoccerCalibrationShadowValidationEvidence, listSoccerCalibrationShadowCaptureIds } =
  await import('../lib/soccer/calibration-shadow-store.js');
const iso = value => new Date(value).toISOString(), clone = value => structuredClone(value);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const canonical = value => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
let serial = 991000000;
function fresh(league = 'epl', { eventId = String(++serial), kickoff = Date.now() + 3600000, withPlayer = false } = {}) {
  const raw = JSON.parse(fs.readFileSync(new URL(`./fixtures/soccer/${league}-summary.json`, import.meta.url)));
  raw.header.id = eventId; raw.header.uid = raw.header.uid.replace(/~e:\d+/, `~e:${eventId}`);
  const competition = raw.header.competitions[0]; competition.id = eventId;
  competition.uid = competition.uid.replace(/~e:\d+/, `~e:${eventId}`).replace(/~c:\d+/, `~c:${eventId}`);
  raw.header.date = iso(kickoff); competition.date = raw.header.date;
  competition.status = { type: { state: 'pre', completed: false, name: 'STATUS_SCHEDULED' } };
  if (withPlayer) raw.rosters.find(roster => roster.homeAway === 'home').roster = [
    { athlete: { id: '12345678', displayName: 'Retained fixture player' }, starter: true },
  ];
  const now = Date.now(), source = { provider: 'ESPN',
    url: `https://site.api.espn.com/apis/site/v2/sports/soccer/${league === 'epl' ? 'eng.1' : 'uefa.champions'}/summary?event=${eventId}`,
    requestedAt: iso(now - 25), fetchedAt: iso(now - 20), contentHash: hash(raw) };
  const normalized = normalizeSoccerSchedule({ leagues: [raw.header.league], events: [raw.header] }, league, source);
  assert.equal(normalized.ok, true);
  const evidence = normalizeSoccerPrematch(raw, normalized.games[0], source, now);
  assert.equal(evidence.ok, true);
  return evidence;
}
const deps = evidence => ({
  enrichSoccerPrematchInputs: async evidence => evidence,
  ensureSoccerForwardProtocol: async () => { throw Error('unrelated forward collection omitted'); },
  fetchSoccerSchedule: async () => ({ ok: true, games: [evidence.game] }), fetchSoccerPrematch: async () => evidence,
  fetchSoccerWorkload: async () => ({ ok: false, status: 'INCOMPLETE', teams: {}, sources: [] }),
  fetchSoccerTeamXg: async () => ({ ok: false, reason: 'UNRELATED_TEST_SOURCE' }), loadSoccerReaderSnapshot: async () => null,
});
async function run(evidence, overrides = {}) {
  const game = evidence.game;
  return analyzeSoccerGame({ league: game.league, date: game.date, eventId: game.sourceId }, { ...deps(evidence), ...overrides });
}
async function original(revision) {
  return (await db.query('SELECT payload FROM sports_soccer_analysis_v1 WHERE analysis_hash=$1', [revision])).rows[0]?.payload;
}
try {
  const empty = await getSoccerCalibrationShadowReport('epl');
  assert.equal(empty.status, 'AWAITING_FIRST_ANALYSIS'); assert.equal(empty.freeze, null); assert.equal(empty.captureGames, 0);
  assert.equal(empty.validationStatus, 'NOT_EVALUATED');
  assert.equal(empty.startedGames, 0); assert.equal(empty.upcomingGames, 0); assert.equal(empty.nextUpcomingKickoffAt, null);
  assert.ok(Number.isFinite(Date.parse(empty.observedAt)), 'even an empty collection has a real database observation clock');
  assert.equal(empty.kickoffStatusInterpretation, 'KICKOFF_REACHED_NOT_FINISHED');

  // An earlier package registry hash is provenance only. The exact EPL payload
  // stays frozen when another league/package metadata changes on redeployment.
  const a = soccerCalibrationShadowArtifacts('epl');
  const body = { version: 'SOCCER-CALIBRATION-SHADOW-v1', league: 'epl', candidate: a.candidate, plan: a.plan, model: a.model, halfTimeModel: a.halfTimeModel };
  const artifactHash = soccerCalibrationHash(body), freezeId = soccerCalibrationHash(['SOCCER-CALIBRATION-SHADOW-v1', 'epl', a.candidate.contentHash, a.plan.contentHash, artifactHash]);
  await ensureSoccerCalibrationShadowStore();
  await db.query(`INSERT INTO sports_soccer_calibration_freezes_v1
    (freeze_id,league,candidate_hash,plan_hash,model_hash,half_time_model_hash,registry_hash,artifact_hash,artifacts)
    VALUES($1,'epl',$2,$3,$4,$5,$6,$7,$8::jsonb)`, [freezeId, a.candidate.contentHash, a.plan.contentHash,
    a.candidate.modelHash, a.candidate.halfTimeModelHash, 'f'.repeat(64), artifactHash, JSON.stringify(body)]);
  const preexisting = await freezeSoccerCalibrationShadowCandidate('epl');
  assert.equal(preexisting.freezeId, freezeId); assert.equal(preexisting.registryHash, 'f'.repeat(64));
  assert.equal((await db.query('SELECT count(*)::int AS n FROM sports_soccer_calibration_freezes_v1 WHERE league=\'epl\'')).rows[0].n, 1);
  const frozenEmpty = await getSoccerCalibrationShadowReport('epl');
  assert.equal(frozenEmpty.captureGames, 0); assert.equal(frozenEmpty.startedGames, 0);
  assert.equal(frozenEmpty.upcomingGames, 0); assert.equal(frozenEmpty.nextUpcomingKickoffAt, null);

  const captured = [];
  for (const league of ['epl', 'ucl']) {
    const evidence = fresh(league), baseline = clone(buildSoccerAnalysis({ evidence, now: Date.now() }).prediction);
    let databaseClock;
    const transport = globalThis.__SOCCER_TEST_SQL;
    globalThis.__SOCCER_TEST_SQL = async (...args) => {
      const result = await transport(...args);
      for (const rows of result) for (const row of rows) if (row.database_now !== undefined) databaseClock = row.database_now;
      return result;
    };
    let result;
    try { result = await run(evidence); } finally { globalThis.__SOCCER_TEST_SQL = transport; }
    assert.equal(result.status, 200, JSON.stringify(result.payload));
    const receipt = result.payload.calibrationShadowCapture;
    assert.equal(receipt.status, 'SHADOW_PREDICTION_SAVED', JSON.stringify(receipt));
    assert.equal(receipt.persisted, true); assert.equal(receipt.fullTimeCaptured, true); assert.equal(receipt.halfTimeCaptured, true);
    assert.ok(databaseClock instanceof Date, 'exercise real PostgreSQL Date timestamp transport, including fractional milliseconds');
    assert.ok(new Date(databaseClock).getTime() >= Date.parse(result.payload.analysisCutoff));
    assert.ok(Date.parse(receipt.capture.capturedAt) > Date.parse(receipt.freeze.frozenAt));
    assert.ok(Date.parse(receipt.capture.capturedAt) < Date.parse(evidence.game.startTime));
    assert.ok(Date.parse(receipt.capture.sourceRecordedAt) <= Date.parse(receipt.capture.originalAnalysisCutoff));
    assert.deepEqual(result.payload.prediction, baseline, 'shadow prediction cannot replace the baseline');
    assert.equal(result.payload.formalScoringEnabled, false); assert.equal(result.payload.executable, false);
    const saved = await original(result.payload.revision);
    assert.equal(Object.hasOwn(saved, 'calibrationShadowCapture'), false, 'capture metadata never changes an already hashed analysis');
    assert.equal(saved.analysisHash, result.payload.analysisHash, 'capture leaves the original immutable analysis hash unchanged');
    assert.equal(soccerAnalysisHash(canonical(saved)), result.payload.revision, 'JSONB readback retains the exact canonical storage revision');
    const current = await loadSoccerCurrentAnalysis(league, evidence.game.date, evidence.game.sourceId);
    assert.ok(current.currentVersion); assert.deepEqual(current.currentVersion.prediction, baseline);

    const retry = await Promise.all(Array.from({ length: 3 }, () => captureSoccerCalibrationShadow({ league, gameId: evidence.game.id,
      now: 0, candidateHash: '0'.repeat(64), fullTime: { fake: true }, persisted: true }, result.payload.revision)));
    assert.ok(retry.every(value => value.persisted));
    assert.ok(retry.every(value => value.capture.captureId === receipt.capture.captureId));
    const report = await getSoccerCalibrationShadowReport(league);
    assert.equal(report.captureGames, 1); assert.equal(report.fullTimeCaptures, 1); assert.equal(report.halfTimeCaptures, 1);
    assert.equal(report.startedGames, 0); assert.equal(report.upcomingGames, 1);
    assert.equal(report.nextUpcomingKickoffAt, evidence.game.startTime);
    assert.ok(Date.parse(report.observedAt) >= Date.parse(receipt.capture.capturedAt));
    assert.equal(report.untouchedValidatedGames, 0); assert.equal(report.validationStatus, 'NOT_EVALUATED');
    const read = await loadSoccerCalibrationShadowValidationEvidence(league);
    assert.equal(read.records.length, 1);
    const record = read.records[0], expected = predictSoccerCalibrationResearch({ ...read, game: record.prediction.game, now: Date.parse(record.prediction.capturedAt) });
    assert.equal(soccerCalibrationHash(record.prediction.fullTime), soccerCalibrationHash(expected.fullTime));
    assert.equal(soccerCalibrationHash(record.prediction.halfTime), soccerCalibrationHash(expected.halfTime));
    assert.equal(read.verifyFreezeReceipt({ receipt: read.freezeReceipt, candidateHash: read.candidate.contentHash, planHash: read.plan.contentHash }), true);
    assert.equal(read.verifyCaptureReceipt({ receipt: record.captureReceipt, predictionHash: soccerCalibrationHash(record.prediction), capturedAt: record.prediction.capturedAt }), true);
    const correctCandidateHash = read.candidate.contentHash, correctPlanHash = read.plan.contentHash;
    read.candidate.contentHash = '1'.repeat(64); read.plan.contentHash = '2'.repeat(64);
    assert.equal(read.verifyFreezeReceipt({ receipt: read.freezeReceipt, candidateHash: correctCandidateHash, planHash: correctPlanHash }), true,
      'returned artifact mutation cannot change trusted adapter expectations');
    assert.equal(read.verifyFreezeReceipt({ receipt: read.freezeReceipt, candidateHash: read.candidate.contentHash, planHash: read.plan.contentHash }), false);
    const modified = clone(record.captureReceipt); modified.capturedAt = iso(0);
    assert.equal(read.verifyCaptureReceipt({ receipt: modified, predictionHash: soccerCalibrationHash(record.prediction), capturedAt: iso(0) }), false);
    const ids = await listSoccerCalibrationShadowCaptureIds(league, { limit: 1 });
    assert.deepEqual(ids.captureIds, [receipt.capture.captureId]); assert.equal(ids.completeWithinRequestedScope, true);
    const filtered = await loadSoccerCalibrationShadowValidationEvidence(league, { captureIds: [receipt.capture.captureId] });
    assert.equal(filtered.records.length, 1);
    captured.push({ league, evidence, result, receipt });
  }
  const extra = await run(fresh('epl'), {
    // Give this fixture a fractional cutoff even on an exact second.
    buildSoccerAnalysis: args => buildSoccerAnalysis({ ...args, now: args.now % 1000 ? args.now : args.now + 1 }),
    captureSoccerCalibrationShadow: async () => ({ status: 'NOT_CAPTURED', persisted: false,
    reason: 'CONCURRENT_FIRST_CAPTURE_FIXTURE', formalEligible: false, executable: false }) });
  const firstCaptureRace = await Promise.all(Array.from({ length: 3 }, () => captureSoccerCalibrationShadow(extra.payload, extra.payload.revision)));
  assert.ok(firstCaptureRace.every(value => value.persisted));
  assert.equal(new Set(firstCaptureRace.map(value => value.capture.captureId)).size, 1, 'concurrent first captures create one real-game prediction');
  const firstPage = await listSoccerCalibrationShadowCaptureIds('epl', { limit: 1 });
  assert.equal(firstPage.completeWithinRequestedScope, false); assert.ok(firstPage.nextSequence);
  const secondPage = await listSoccerCalibrationShadowCaptureIds('epl', { limit: 1, afterSequence: firstPage.nextSequence });
  assert.equal(secondPage.completeWithinRequestedScope, true); assert.equal(secondPage.nextSequence, null);
  assert.equal(new Set([...firstPage.captureIds, ...secondPage.captureIds]).size, 2, 'sequence continuation neither skips nor duplicates a real game');
  assert.equal((await loadSoccerCalibrationShadowValidationEvidence('epl', { captureIds: secondPage.captureIds })).records.length, 1);
  // Another frozen plan and the other league cannot inflate this plan's
  // inventory, even though they share the same underlying capture table.
  await db.query(`INSERT INTO sports_soccer_calibration_freezes_v1
    SELECT repeat('0',64),league,repeat('0',64),plan_hash,model_hash,half_time_model_hash,registry_hash,artifact_hash,artifacts,frozen_at
    FROM sports_soccer_calibration_freezes_v1 WHERE freeze_id=$1`, [freezeId]);
  await db.query(`INSERT INTO sports_soccer_calibration_captures_v1
    (capture_id,freeze_id,league,game_id,board_date,analysis_revision,original_analysis_cutoff,source_receipt_id,
      source_content_hash,source_recorded_at,kickoff_at,prediction_body,prediction_body_hash,captured_at)
    SELECT repeat('0',64),repeat('0',64),league,game_id,board_date,analysis_revision,original_analysis_cutoff,source_receipt_id,
      source_content_hash,source_recorded_at,kickoff_at,prediction_body,prediction_body_hash,captured_at
    FROM sports_soccer_calibration_captures_v1 WHERE capture_id=$1`, [captured[0].receipt.capture.captureId]);
  const scoped = await getSoccerCalibrationShadowReport('epl');
  assert.equal(scoped.captureGames, 2); assert.equal(scoped.upcomingGames, 2); assert.equal(scoped.startedGames, 0);
  assert.equal((await getSoccerCalibrationShadowReport('ucl')).upcomingGames, 1);
  const clockTransport = globalThis.__SOCCER_TEST_SQL;
  globalThis.__SOCCER_TEST_SQL = (queries, transaction) => clockTransport(queries.map(value => ({ ...value,
    query: value.query.includes('WITH observation AS MATERIALIZED')
      ? value.query.replace('clock_timestamp() AS observed_at', "clock_timestamp()+interval '2 hours' AS observed_at") : value.query })), transaction);
  try {
    const reached = await getSoccerCalibrationShadowReport('epl');
    assert.equal(reached.startedGames, 2); assert.equal(reached.upcomingGames, 0); assert.equal(reached.nextUpcomingKickoffAt, null);
    assert.equal(reached.untouchedValidatedGames, 0, 'reaching kickoff never manufactures a verified result');
  } finally { globalThis.__SOCCER_TEST_SQL = clockTransport; }
  // The live clock reads above may legitimately cross a second. Replay the
  // immutable record through PostgreSQL at the cutoff and one millisecond before.
  const cutoff = Date.parse(extra.payload.analysisCutoff);
  for (const offset of [0, -1]) {
    let observed;
    globalThis.__SOCCER_TEST_SQL = async (queries, transaction) => {
      const result = await clockTransport(queries.map(value => ({ ...value,
        query: value.query.replace('clock_timestamp() AS database_now',
          `(payload->>'analysisCutoff')::timestamptz + interval '${offset} ms' AS database_now`) })), transaction);
      for (const rows of result) for (const row of rows) if (row.database_now !== undefined) observed = row.database_now;
      return result;
    };
    try {
      const replay = await captureSoccerCalibrationShadow(extra.payload, extra.payload.revision);
      assert.ok(observed instanceof Date);
      assert.equal(observed.getTime(), cutoff + offset);
      if (offset === 0) {
        assert.ok(Date.parse(observed) < cutoff, 'old Date.parse(Date) would truncate this receipt');
        assert.equal(replay.persisted, true);
        assert.equal(replay.capture.captureId, firstCaptureRace[0].capture.captureId);
      } else {
        assert.equal(replay.persisted, false);
        assert.equal(replay.reason, 'CALIBRATION_SHADOW_ORIGINAL_ANALYSIS_INVALID');
      }
    } finally { globalThis.__SOCCER_TEST_SQL = clockTransport; }
  }
  for (const table of ['freezes', 'captures']) {
    await assert.rejects(() => db.query(`UPDATE sports_soccer_calibration_${table}_v1 SET league=league`), /SOCCER_IMMUTABLE_HISTORY/);
    await assert.rejects(() => db.query(`DELETE FROM sports_soccer_calibration_${table}_v1`), /SOCCER_IMMUTABLE_HISTORY/);
  }
  const actualTransport = globalThis.__SOCCER_TEST_SQL;
  for (const mutate of [
    row => { row.source_content_hash = '0'.repeat(64); },
    row => { row.source_receipt_id = '0'.repeat(64); },
    row => { row.original_analysis_cutoff = new Date(0); },
    row => { row.source_recorded_at = new Date(new Date(row.source_recorded_at).getTime() - 1); },
    row => { row.capture_id = '0'.repeat(64); },
  ]) {
    globalThis.__SOCCER_TEST_SQL = async (queries, transaction) => {
      const result = await actualTransport(queries, transaction);
      if (queries.some(value => /SELECT c\.\*.*source_time_bound/s.test(value.query)))
        for (const rows of result) for (const row of rows) if (row.capture_id) mutate(row);
      return result;
    };
    try { await assert.rejects(() => loadSoccerCalibrationShadowValidationEvidence('epl'), /READBACK_FAILED/); }
    finally { globalThis.__SOCCER_TEST_SQL = actualTransport; }
  }
  for (const corrupt of [
    rows => rows.splice(0), rows => { rows[0].games = -1; }, rows => { rows[0].games = '2'; },
    rows => { rows[0].started_games = 1; }, rows => { rows[0].upcoming_games = -1; },
    rows => { rows[0].upcoming_games = 1.5; }, rows => { rows[0].observed_at = null; },
    rows => { rows[0].observed_at = 'invalid'; }, rows => { rows[0].observed_at = new Date(0); },
    rows => { rows[0].first_at = null; }, rows => { rows[0].last_at = new Date(Date.now()+86400000); },
    rows => { rows[0].next_upcoming_at = null; }, rows => { rows[0].next_upcoming_at = 'invalid'; },
    rows => { rows[0].next_upcoming_at = new Date(0); },
    rows => { rows[0].started_games = rows[0].games; rows[0].upcoming_games = 0; },
  ]) {
    globalThis.__SOCCER_TEST_SQL = async (queries, transaction) => {
      const result = await actualTransport(queries, transaction);
      if (queries.some(value => value.query.includes('WITH observation AS MATERIALIZED'))) corrupt(result[0]);
      return result;
    };
    try { await assert.rejects(() => getSoccerCalibrationShadowReport('epl'), /COUNT_READBACK_FAILED/); }
    finally { globalThis.__SOCCER_TEST_SQL = actualTransport; }
  }
  const used = fresh('epl', { eventId: '401878769' });
  const usedResult = await run(used);
  assert.equal(usedResult.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_GAME_ALREADY_USED');

  const forgedTime = fresh('epl');
  const forged = await run(forgedTime, { buildSoccerAnalysis: args => ({ ...buildSoccerAnalysis(args),
    analysisCutoff: iso(Date.parse(args.evidence.sourceDocumentArchive.recordedAt) - 1) }) });
  assert.equal(forged.status, 200);
  assert.equal(forged.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECEIPT_INVALID', 'saved fake cutoff cannot predate the actual source DB receipt');
  const copiedReceipt = fresh('epl');
  const wrongSource = await run(copiedReceipt, { archiveSoccerSourceDocument: async () => clone(captured[0].evidence.sourceDocumentArchive) });
  assert.equal(wrongSource.status, 200);
  assert.equal(wrongSource.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECEIPT_INVALID', 'another event receipt cannot authorize a prediction');
  const corruptedSource = fresh('ucl'); corruptedSource.teams.home.lineup.status = 'VERIFIED';
  const changedSource = await run(corruptedSource);
  assert.equal(changedSource.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED');
  const wrongVenueScope = fresh('epl'); wrongVenueScope.game.neutralSite = !wrongVenueScope.game.neutralSite;
  const changedVenue = await run(wrongVenueScope);
  assert.equal(changedVenue.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED',
    'a changed neutral-site input must match the actual retained source game before capture');

  const late = fresh('epl', { kickoff: Date.now() + 250 });
  const lateResult = await run(late, { captureSoccerCalibrationShadow: async (snapshot, revision) => {
    const remaining = Date.parse(snapshot.evidence.game.startTime) - Date.now();
    if (remaining > 0) await new Promise(resolve => setTimeout(resolve, remaining + 5));
    return captureSoccerCalibrationShadow({ ...snapshot, analysisCutoff: iso(0), now: 0, prestart: true }, revision);
  } });
  assert.equal(lateResult.status, 200);
  assert.equal(lateResult.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_ORIGINAL_ANALYSIS_INVALID', 'true DB clock after kickoff cannot be made pregame by supplied fake time');
  assert.equal((await getSoccerCalibrationShadowReport('epl')).captureGames, 2);
  assert.equal((await getSoccerCalibrationShadowReport('ucl')).captureGames, 1);
  // Before 11.10.85 the same retained missing-roster document emitted
  // NOT_PUBLISHED without the later diagnostic reason/recentMissing fields.
  // A deploy must still replay that immutable historical prediction exactly.
  for (const league of ['epl', 'ucl']) {
    const legacy = fresh(league);
    assert.equal(legacy.teams.home.lineup.reason, 'ROSTER_PLAYERS_NOT_PROVIDED');
    delete legacy.recentMissing;
    for (const side of ['home', 'away']) delete legacy.teams[side].lineup.reason;
    const result = await run(legacy);
    assert.equal(result.payload.calibrationShadowCapture.persisted, true, JSON.stringify(result.payload.calibrationShadowCapture));
    const receipt = result.payload.calibrationShadowCapture.capture;
    const read = await loadSoccerCalibrationShadowValidationEvidence(league, { captureIds: [receipt.captureId] });
    assert.equal(read.records.length, 1);
    assert.equal((await original(result.payload.revision)).evidence.teams.home.lineup.reason, undefined,
      'legacy read compatibility never rewrites the immutable original analysis');
  }
  for (const mutate of [
    evidence => { delete evidence.teams.home.lineup.reason; }, // current schema cannot omit a diagnostic
    evidence => { delete evidence.recentMissing; evidence.teams.home.lineup.reason = 'VERIFIED'; },
    evidence => { delete evidence.recentMissing; evidence.teams.home.lineup.reason = null; },
    evidence => { delete evidence.recentMissing; delete evidence.teams.home.lineup.reason; evidence.teams.home.lineup.status = 'UNKNOWN'; },
    evidence => { delete evidence.recentMissing; delete evidence.teams.home.lineup.reason; evidence.teams.home.name = 'changed'; },
    evidence => { delete evidence.recentMissing; delete evidence.teams.home.lineup.reason; evidence.teams.home.lineup.starters = [{ id: '9' }]; },
  ]) {
    const invalidLegacy = fresh('epl'); mutate(invalidLegacy);
    const result = await run(invalidLegacy);
    assert.equal(result.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED',
      'legacy replay may ignore only the one absent historical diagnostic, never a changed source/player/status');
  }
  const suppliedPlayers = fresh('epl', { withPlayer: true });
  assert.equal(suppliedPlayers.teams.home.lineup.starters.length, 1);
  delete suppliedPlayers.recentMissing;
  suppliedPlayers.teams.home.lineup.starters = [];
  const erasedPlayer = await run(suppliedPlayers);
  assert.equal(erasedPlayer.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED',
    'a raw source that actually supplied a player cannot use the missing-roster legacy projection');

  // Exercise the actual new producer/archive/service/save/capture path. These
  // provider-shaped fixtures test engineering admission, not model accuracy.
  let personnelSerial = 993900000, previousPersonnelReceipt;
  function personnelFixture(league, partial = false) {
    const eventId = String(++personnelSerial);
    const f = soccerPersonnelInputsFixture(league, Date.now(), { transformPayload: payload => {
      payload.header.id = eventId; payload.header.competitions[0].id = eventId;
      // The original personnel fixture's home club is untrained in UCL. Use
      // the same model-trained team ID throughout current AND prior retained
      // documents, preserving real adapter checks and recomputed source hashes.
      if (league === 'ucl') {
        const replace = node => {
          if (!node || typeof node !== 'object') return;
          if (node.id === '393' && (node.team || String(node.uid || '').includes('~t:393') || node.displayName)) node.id = '360';
          if (typeof node.uid === 'string') node.uid = node.uid.replace(/~t:393\b/g, '~t:360');
          for (const value of Object.values(node)) if (value && typeof value === 'object') replace(value);
        };
        replace(payload);
      }
    } });
    if (partial) f.evidence.workload.teams.away.playerWorkload = { ok: false, reason: 'SYNTHETIC_UNAVAILABLE_SIDE' };
    return f;
  }
  async function runPersonnel(f, mutate = null) {
    return run(f.evidence, { fetchSoccerWorkload: async () => f.evidence.workload,
      enrichSoccerPrematchInputs: async evidence => {
        attachSoccerPersonnelInputs(evidence, { now: Date.now() });
        for (const side of ['home', 'away']) if (evidence.teams[side].minutes.status === 'RESEARCH_FORECAST_AVAILABLE') {
          const field = `teams.${side}.minutes`, minutes = evidence.teams[side].minutes;
          minutes.observationArchive = await archiveSoccerObservation(minutes, { evidence, game: evidence.game, field });
          assert.equal(minutes.observationArchive.persisted, true, JSON.stringify(minutes.observationArchive));
        }
        if (mutate) mutate(evidence);
        return evidence;
      } });
  }
  for (const league of ['epl', 'ucl']) for (const partial of [false, true]) {
    const f = personnelFixture(league, partial), originalMinutes = clone(f.evidence.teams);
    const response = await runPersonnel(f);
    assert.equal(response.status, 200, JSON.stringify(response.payload));
    const capture = response.payload.calibrationShadowCapture;
    assert.equal(capture.persisted, true, JSON.stringify(capture));
    assert.equal(capture.status, 'SHADOW_PREDICTION_SAVED');
    assert.equal(response.payload.evidence.teams.home.lineup.status, 'PROVIDER_REPORTED_XI');
    assert.equal(response.payload.evidence.teams.home.minutes.status, 'RESEARCH_FORECAST_AVAILABLE');
    if (partial) assert.deepEqual(response.payload.evidence.teams.away.minutes, originalMinutes.away.minutes);
    const immutable = await original(response.payload.revision), before = JSON.stringify(immutable);
    assert.equal(immutable.evidence.teams.home.minutes.status, 'RESEARCH_FORECAST_AVAILABLE', 'projection never rewrites the stored derived research');
    assert.equal(immutable.evidence.teams.home.minutes.players.find(player => player.missingReason).expectedMinutes, null);
    const historicalNow = Date.now;
    try {
      Date.now = () => Date.parse(f.game.startTime) + 86400000;
      const read = await loadSoccerCalibrationShadowValidationEvidence(league, { captureIds: [capture.capture.captureId] });
      assert.equal(read.records.length, 1, 'historical replay uses archived documents/model, not a current-only freshness capability');
    } finally { Date.now = historicalNow; }
    assert.equal(JSON.stringify(await original(response.payload.revision)), before, 'readback source projection is transient and leaves immutable analysis unchanged');
    assert.equal(response.payload.formalScoringEnabled, false); assert.equal(response.payload.executable, false);
    previousPersonnelReceipt = clone(immutable.evidence.teams.home.minutes.observationArchive);
  }
  for (const mutate of [
    evidence => { evidence.teams.home.minutes.players[0].expectedMinutes += 1; },
    evidence => { delete evidence.teams.home.minutes.observationArchive; },
    evidence => { evidence.teams.home.minutes.observationArchive.receiptId = '0'.repeat(64); },
    evidence => { evidence.teams.home.minutes.observationArchive = previousPersonnelReceipt; },
    evidence => { evidence.teams.home.lineup.starters[0].name += ' changed'; },
    evidence => { evidence.teams.home.sourceId = '999'; },
  ]) {
    const result = await runPersonnel(personnelFixture('epl'), mutate);
    assert.equal(result.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED',
      'changed forecasts, absent/foreign DB receipts, source roster or team identity cannot use the minutes projection');
  }
  const changedPartial = await runPersonnel(personnelFixture('ucl', true), evidence => { evidence.teams.away.minutes.reason = 'FORGED_RAW_REASON'; });
  assert.equal(changedPartial.payload.calibrationShadowCapture.reason, 'CALIBRATION_SHADOW_SOURCE_RECOMPUTE_FAILED',
    'the unreplaced side retains full original summary minute verification');
  console.log('PASS calibration capture with announced EPL/UCL XI and full/partial personnel bridge: real default PostgreSQL archives and exact model replay restore only original summary minutes, preserve immutable forecasts and historical readback, reject altered/missing/foreign proof, roster/team and raw-side tampering; no formal promotion');
  console.log('PASS shadow calibration PostgreSQL: actual analysis save hook, true freeze/capture clocks and fractional Date transport, FT/HT atomic first-game capture, immutable exact models and original/source readback, per-league registry continuity, concurrent dedup, fixed trusted receipt adapters, exact historical missing-roster replay and corruption rejection, late/fake cutoff/source/scope rejection; baseline and formal W/R/S unchanged');
} finally {
  for (const key of Object.keys(previous)) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; }
  await fixture.close();
}
