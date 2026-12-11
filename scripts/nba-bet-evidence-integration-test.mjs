import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { nbaBetAnalysisFixture } from './fixtures/nba-bet-analysis-evidence.mjs';
import { archiveNbaManualBetRecord, archiveNbaManualSettlement, changeNbaManualBetRecordStatus,
  listNbaManualBetRecords, listNbaPerformanceLedgerPage } from '../lib/nba/manual-bet-store.js';
import { nbaManualContractHash, NBA_SETTLEMENT_VERSION } from '../lib/nba/manual-bet-settlement.js';
import { nbaManualPerformanceBet } from '../lib/nba/performance-ledger.js';
import { nbaGivingScoreReport, nbaGivingReferenceReport } from '../lib/nba/bet-score-breakdown.js';
import { loadNbaGivingReferences } from '../lib/nba/bet-reference-client.js';

const pg = new PGlite();
async function db(strings, ...values) {
  const sql = strings.reduce((s, literal, i) => s + (i ? '$' + i : '') + literal, '');
  return (await pg.query(sql, values)).rows;
}

const { capture, record } = nbaBetAnalysisFixture();
const now = Date.parse(record.recordedAt);
const args = { db, now };
const request = { ...record, alreadyPlaced: true, S: 8.9, W: 95, R: 75, modelVersion: 'forged',
  score: 8.9, analysisLinkStatus: 'VERIFIED', analysisEvidence: { S: 8.9, status: 'VERIFIED' } };
try {
  await pg.exec('CREATE TABLE nba_analysis_forward_v1 (revision TEXT PRIMARY KEY, game_id TEXT, board_date TEXT, captured_at TIMESTAMPTZ, payload JSONB)');
  await db`INSERT INTO nba_analysis_forward_v1 VALUES (${capture.revision}, ${capture.game_id}, ${capture.board_date},
      ${capture.captured_at_exact}, ${JSON.stringify(capture.payload)}::jsonb)`;
  const first = await archiveNbaManualBetRecord(request, args);
  assert.equal(first.created, true);
  const saved = first.record, evidence = saved.analysisEvidence;
  assert.equal(saved.analysisLinkStatus, 'VERIFIED');
  assert.equal(evidence.S, 8); assert.equal(evidence.R, 2.5); assert.equal(evidence.W, 4.57);
  assert.equal(evidence.modelVersion, capture.payload.modelVersion);
  assert.equal(evidence.capturedAt, capture.captured_at_exact);
  assert.equal(evidence.contractHash, nbaManualContractHash(record));
  assert.equal(saved.score, undefined); assert.equal(saved.formalEligible, false);
  const replay = await archiveNbaManualBetRecord({ ...request, analysisRevision: 'f'.repeat(64), water: .88 }, args);
  assert.equal(replay.created, false);
  assert.deepEqual(replay.record, saved);
  for (const action of ['cancel', 'restore']) {
    const response = await changeNbaManualBetRecordStatus(saved.id, action, args);
    assert.deepEqual(response.record.analysisEvidence, evidence);
    const { bets } = await listNbaPerformanceLedgerPage({}, args);
    assert.equal(nbaGivingScoreReport(bets).total.bets, action === 'cancel' ? 0 : 1);
  }
  const settlement = { version: NBA_SETTLEMENT_VERSION, status: 'SETTLED', contractHash: evidence.contractHash,
    fraction: 1, result: 'WIN', evidenceStatus: 'MANUAL_CONTRACT_VERIFIED_OFFICIAL_RESULT',
    scores: { home: 100, away: 110, period: 'FULL_GAME_INCLUDING_OVERTIME' }, profit: 9650, rebate: 150, effectiveStake: 10000 };
  await archiveNbaManualSettlement(saved, settlement, args);
  const native = (await listNbaManualBetRecords(record.date, args))[0];
  assert.deepEqual(native.analysisEvidence, evidence);
  const bet = (await listNbaPerformanceLedgerPage({}, args)).bets[0];
  assert.equal(bet.status, 'SETTLED'); assert.equal(bet.score, null);
  assert.equal(bet.calibrationEligible, false); assert.equal(bet.pitEvidenceVerified, false);
  assert.deepEqual(bet.analysisEvidence, evidence);
  const report = nbaGivingScoreReport([bet]);
  assert.equal(report.rows[0].label, '8.0'); assert.equal(report.rows[0].winRate, 1);
  // Missing or corrupt evidence must not invalidate the actual settlement.
  const changed = nbaManualPerformanceBet({ ...native, analysisEvidence: { ...evidence, S: 8.9 } });
  assert.equal(changed.status, 'SETTLED'); assert.equal(changed.analysisEvidence, null);
  assert.equal(changed.analysisLinkStatus, 'UNVERIFIED');
  const missing = await archiveNbaManualBetRecord({ ...request, side: 'home', water: .93, analysisRevision: undefined }, args);
  assert.equal(missing.record.analysisLinkStatus, 'NO_REVISION');
  assert.equal(missing.record.analysisEvidence, undefined);
  const other = nbaBetAnalysisFixture('firstHalfTotal', 'over').record;
  const mismatch = await archiveNbaManualBetRecord({ ...other, alreadyPlaced: true, water: .99 }, args);
  assert.equal(mismatch.record.analysisLinkStatus, 'UNVERIFIED');
  const late = await archiveNbaManualBetRecord({ ...other, alreadyPlaced: true, side: 'under', water: .98 },
    { db, now: Date.parse(other.startTime) });
  assert.equal(late.record.analysisLinkStatus, 'OUTSIDE_PREGAME');
  const badRevision = await archiveNbaManualBetRecord({ ...request, marketKey: 'firstHalfRunline', analysisRevision: ['x'] }, args);
  assert.equal(badRevision.record.analysisLinkStatus, 'UNVERIFIED');
  await db`UPDATE nba_manual_bet_records_v1 SET payload=jsonb_set(payload,'{analysisEvidence,W}','99') WHERE id=${saved.id}`;
  const original = (await listNbaManualBetRecords(record.date, args)).find(r => r.id === saved.id);
  assert.equal(original.analysisEvidence, null); assert.equal(original.settlement.profit, 9650);
} finally { await pg.close(); }

const legacy = Array.from({ length: 34 }, () => {
  const { analysisRevision, ...base } = record;
  return nbaManualPerformanceBet({ ...base, id: randomUUID() });
});
const reference = { status: 'HISTORICAL_REFERENCE', S: 8, W: 4.57, R: 2.5, capturedAt: capture.captured_at_exact,
  revision: capture.revision, engineVersion: capture.payload.engineVersion, modelVersion: capture.payload.modelVersion };
let calls = 0;
const fake = modify => async (url, options) => {
  calls++;
  const ids = new URL(url, 'https://example.test').searchParams.get('ids').split(',');
  assert.ok(ids.length <= 16); assert.equal(options.cache, 'no-store');
  const refs = ids.map(id => ({ id, reference: id === legacy[0].nativeRecordId ? null : reference }));
  return Response.json({ ok: true, references: modify(refs) });
};
const map = await loadNbaGivingReferences(legacy, { fetcher: fake(rows => rows.reverse()) });
assert.equal(calls, 3); assert.equal(map.size, 34);
assert.equal(nbaGivingReferenceReport(legacy, map).scoredBets, 33);
assert.equal(nbaGivingScoreReport(legacy).scoredBets, 0);
for (const modify of [rows => rows.slice(1), rows => [...rows, rows[0]], rows => rows.map(r => ({ ...r, reference: { ...reference, status: 'VERIFIED' } })),
  rows => rows.map(r => ({ ...r, reference: { ...reference, capturedAt: record.startTime } }))]) {
  await assert.rejects(loadNbaGivingReferences(legacy, { fetcher: fake(modify) }), /不完整/);
}
await assert.rejects(loadNbaGivingReferences(legacy, { signal: AbortSignal.abort(), fetcher: fake(x => x) }));
console.log('PASS NBA stored scores: SQL capture → replay, cancel/restore, original settlement, tamper checks, historical reference pagination and isolation.');
