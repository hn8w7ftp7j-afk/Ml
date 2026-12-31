import { soccerJournalQuery } from './journal.js';
import { ensureSoccerForwardProtocol, readSoccerForwardProtocol, archiveSoccerForwardCheck,
  SOCCER_FORWARD_READ_LIMITS } from './forward-validation-service.js';
import { normalizeSoccerForwardScope, validateSoccerForwardCapture, evaluateSoccerForwardCapture,
  soccerForwardHash, SOCCER_FORWARD_VERSION, SOCCER_FORWARD_POLICY } from './forward-validation.js';
import { evaluateSoccerMarketReturnCapture } from './market-return-validation.js';
import { fetchSoccerSettlementResult } from './settlement-result.js';
import { soccerDate, validSoccerDate } from './contracts.js';

export const SOCCER_FORWARD_COLLECTOR_VERSION = 'SOCCER-FORWARD-CAPTURE-RESULT-COLLECTOR-v1';

// Trusted background callers collect the entire activated protocol backlog.
// A rolling date window would permanently lose unchecked receipts as they age.
export async function collectSoccerForwardBacklog(options = {}) {
  return collectSoccerForwardResults(null, options);
}

function captureFrom(row, snapshot) {
  return { captureId: row.capture_id, captureSequence: String(row.capture_sequence), league: row.league,
    gameId: row.game_id, date: row.board_date, period: row.period, variant: row.variant,
    modelHash: row.model_hash, revision: row.analysis_revision,
    capturedAt: new Date(row.captured_at).toISOString(), snapshot };
}

// Only consult the potentially large original for present/future dates.
// Keep this after ordering but before each LIMIT, so upcoming games do not
// displace eligible receipts. Full identity and kickoff checks still follow.
const kickoffEligible = `CASE WHEN c.board_date < $10::date THEN true ELSE COALESCE((
  SELECT CASE WHEN kickoff ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}[.][0-9]{3}Z$'
    THEN kickoff < $5 ELSE true END
  FROM (SELECT a.payload#>>'{evidence,game,startTime}' AS kickoff
    FROM sports_soccer_analysis_v1 a WHERE a.league=c.league AND a.game_id=c.game_id
      AND a.analysis_hash=c.analysis_revision OFFSET 0) original
),true) END`;

// The injected clock is for replay decisions. A stalled network call needs a
// real wall-clock deadline, shared by every step rather than reset per query.
function collectorWait(timeBudgetMs) {
  const deadline = Date.now() + timeBudgetMs;
  return async (stage, work) => {
    const remaining = deadline - Date.now(), controller = new AbortController();
    const timeout = new DOMException('SOCCER_FORWARD_TIMEOUT_' + stage, 'TimeoutError');
    let timer;
    try {
      if (remaining <= 0) throw timeout;
      const expiry = new Promise((_, reject) => {
        timer = setTimeout(() => { reject(timeout); controller.abort(timeout); }, remaining);
      });
      return await Promise.race([expiry, work({ signal: controller.signal, deadline })]);
    } catch (error) {
      if (error?.name !== 'TimeoutError' && !['57014', '55P03'].includes(error?.code)) throw error;
      // Never log the query, record, dependency message or credentials.
      try { console.warn('[SOCCER_FORWARD_TIMEOUT]', stage); } catch { /* logging is best effort */ }
      throw timeout;
    } finally { clearTimeout(timer); }
  };
}

// This collects individual physical receipts, NOT selected samples. Loading all
// reanalyses for a game before the first append can exceed every cron budget and
// restart the same game forever. Each append below is independently durable;
// canonical first-valid selection and conflicting-result quarantine still run
// over the complete immutable history in the existing report scanner.
export async function collectSoccerForwardResults(scope, { receiptLimit = 12, timeBudgetMs = 8000,
  capturePayloadBytes = SOCCER_FORWARD_READ_LIMITS.capturePayloadBytes, now = Date.now,
  query: runQuery = soccerJournalQuery, ensure = ensureSoccerForwardProtocol,
  fetchResult = fetchSoccerSettlementResult, archive = archiveSoccerForwardCheck } = {}) {
  if (!Number.isInteger(receiptLimit) || receiptLimit < 1 || receiptLimit > 25
    || !Number.isFinite(timeBudgetMs) || timeBudgetMs <= 0 || timeBudgetMs > 25000
    || !Number.isSafeInteger(capturePayloadBytes) || capturePayloadBytes < 1
    || capturePayloadBytes > SOCCER_FORWARD_READ_LIMITS.capturePayloadBytes) throw Error('SOCCER_FORWARD_COLLECTOR_BUDGET_INVALID');
  const started = now(), deadline = started + timeBudgetMs;
  let range = scope == null ? null : normalizeSoccerForwardScope(scope, started);
  const summary = { version: SOCCER_FORWARD_COLLECTOR_VERSION,
    sampleCountScope: 'PHYSICAL_ORIGINAL_CAPTURE_RECEIPTS_NOT_CANONICAL_GAMES',
    checkedCaptureReceipts: 0, evaluatedCaptureReceipts: 0, pendingCaptureReceipts: 0, failedCaptureReceipts: 0,
    sourceRequests: 0, loadedUniqueOriginals: 0, loadedOriginalPayloadBytes: 0,
    reasons: {}, persistence: 'DURABLE_APPEND_ONLY_DATABASE', budgetExhausted: false,
    receiptLimitReached: false, originalPayloadBudgetExhausted: false,
    complete: false, formalEligible: false, executable: false };
  const reason = value => { summary.reasons[value] = (summary.reasons[value] || 0) + 1; };
  const wait = collectorWait(timeBudgetMs);
  const queryAt = stage => (sql, values) => wait(stage, budget => runQuery(sql, values, budget));
  await wait('INIT', ensure);
  const protocol = await readSoccerForwardProtocol(queryAt('PROTOCOL'));
  if (!range) {
    range = { league: null, from: soccerDate(protocol.activatedAt), through: soccerDate(started) };
    if (!validSoccerDate(range.from) || range.through < range.from) throw Error('SOCCER_FORWARD_COLLECTOR_PROTOCOL_DATE_INVALID');
  }
  summary.requestedScope = range;
  if (now() >= deadline) { summary.budgetExhausted = true; return summary; }
  // Never-checked receipts always sort ahead of retries. Walk their sequence
  // index first. A LIMIT of zero on retries avoids visiting all historical
  // checks when the first lane fills the batch. Both lanes share one snapshot.
  // Preserve the exact tie-break and only read status in the ambiguous window.
  const rows = await queryAt('QUEUE')(`WITH scoped AS NOT MATERIALIZED (
      SELECT c.capture_id,c.capture_sequence,c.league,c.game_id,c.board_date,
        c.period,c.variant,c.model_hash,c.analysis_revision,c.captured_at
      FROM sports_soccer_forward_captures_v1 c
      WHERE c.protocol_version=$1 AND ($2::text IS NULL OR c.league=$2)
        AND c.board_date BETWEEN $3::date AND $4::date
    ), untouched AS MATERIALIZED (
      SELECT c.*,NULL::timestamptz AS checked_at FROM (
        SELECT s.* FROM scoped s ORDER BY s.capture_sequence OFFSET 0
      ) c
      WHERE (SELECT 1 FROM sports_soccer_forward_result_checks_v1 k
        WHERE k.capture_id=c.capture_id LIMIT 1) IS NULL AND ${kickoffEligible}
      ORDER BY c.capture_sequence LIMIT $9
    ), retries AS MATERIALIZED (
      SELECT c.* FROM (
        SELECT s.*,last_check.checked_at FROM (
          SELECT capture_id,max(checked_at) AS checked_at
          FROM sports_soccer_forward_result_checks_v1 GROUP BY capture_id
        ) last_check JOIN scoped s USING(capture_id)
        WHERE CASE
          WHEN last_check.checked_at <= $6::timestamptz-GREATEST($7::bigint,$8::bigint)*interval '1 millisecond' THEN true
          WHEN last_check.checked_at > $6::timestamptz-LEAST($7::bigint,$8::bigint)*interval '1 millisecond' THEN false
          ELSE last_check.checked_at <= $6::timestamptz-(SELECT
            CASE WHEN k.payload->>'status'='EVALUATED' THEN $7::bigint ELSE $8::bigint END
            FROM sports_soccer_forward_result_checks_v1 k
            WHERE k.capture_id=last_check.capture_id AND k.checked_at=last_check.checked_at
            ORDER BY k.check_id DESC LIMIT 1)*interval '1 millisecond'
        END
        ORDER BY last_check.checked_at,s.capture_sequence OFFSET 0
      ) c WHERE ${kickoffEligible}
      ORDER BY c.checked_at,c.capture_sequence LIMIT ($9::bigint-(SELECT count(*) FROM untouched))
    )
    SELECT d.capture_id,d.capture_sequence,d.league,d.game_id,d.board_date::text,
      d.period,d.variant,d.model_hash,d.analysis_revision,d.captured_at
    FROM (SELECT * FROM untouched UNION ALL SELECT * FROM retries) d
    ORDER BY d.checked_at ASC NULLS FIRST,d.capture_sequence ASC`,
  [SOCCER_FORWARD_VERSION, range.league, range.from, range.through, new Date(started).toISOString(), new Date(started).toISOString(),
    SOCCER_FORWARD_POLICY.settledResultRecheckIntervalMs, SOCCER_FORWARD_POLICY.resultCheckDedupWindowMs, receiptLimit + 1,
    soccerDate(started)]);
  summary.receiptLimitReached = rows.length > receiptLimit;
  // Successful readbacks are durable even if the next receipt stalls. Only
  // include verified progress; an interrupted append is never counted.
  try {
    await collectReceipts(rows.slice(0, receiptLimit), { summary, wait, queryAt, runQuery, archive, fetchResult,
      now, deadline, protocol, capturePayloadBytes, reason });
  } catch (error) {
    if (error?.name !== 'TimeoutError' || !summary.checkedCaptureReceipts) throw error;
    summary.budgetExhausted = true;
    reason('FORWARD_RECEIPT_BUDGET_EXHAUSTED');
  }
  summary.budgetExhausted ||= now() >= deadline;
  // No single invocation establishes completeness for this scope.
  return summary;
}

async function collectReceipts(rows, { summary, wait, queryAt, runQuery, archive, fetchResult,
  now, deadline, protocol, capturePayloadBytes, reason }) {
  const sizes = new Map(), originals = new Map(), results = new Map();
  for (const row of rows) {
    if (now() >= deadline) { summary.budgetExhausted = true; break; }
    let capture = captureFrom(row), result = null, evaluation;
    // Size each immutable revision once, just before its first read. The
    // lookahead row and all later rows need no JSONB serialization.
    const keyParts = [row.league, row.game_id, row.analysis_revision], originalKey = JSON.stringify(keyParts);
    if (!sizes.has(originalKey)) {
      const [size] = await queryAt('SIZE')(`SELECT octet_length(payload::text)::bigint AS payload_bytes
        FROM sports_soccer_analysis_v1 WHERE league=$1 AND game_id=$2 AND analysis_hash=$3`, keyParts);
      sizes.set(originalKey, Number(size?.payload_bytes));
    }
    const bytes = sizes.get(originalKey);
    if (!Number.isSafeInteger(bytes) || bytes < 1) evaluation = { status: 'PENDING', reason: 'FORWARD_ORIGINAL_SNAPSHOT_MISSING' };
    else if (bytes > capturePayloadBytes) evaluation = { status: 'PENDING', reason: 'FORWARD_ORIGINAL_PAYLOAD_BYTE_BUDGET' };
    else {
      if (!originals.has(originalKey)) {
        if (summary.loadedOriginalPayloadBytes + bytes > capturePayloadBytes) {
          summary.originalPayloadBudgetExhausted = true; break;
        }
        const loaded = await queryAt('ORIGINAL')(`SELECT payload FROM sports_soccer_analysis_v1
          WHERE league=$1 AND game_id=$2 AND analysis_hash=$3 AND octet_length(payload::text)<=$4`,
        [row.league, row.game_id, row.analysis_revision, capturePayloadBytes]);
        if (loaded.length !== 1) throw Error('SOCCER_FORWARD_COLLECTOR_ORIGINAL_READ_INCOMPLETE');
        originals.set(originalKey, loaded[0].payload);
        summary.loadedUniqueOriginals++;
        summary.loadedOriginalPayloadBytes += bytes;
      }
      capture = captureFrom(row, originals.get(originalKey));
      const verified = validateSoccerForwardCapture(capture, protocol, now());
      if (!verified.ok) evaluation = { status: 'PENDING', reason: verified.reason };
      else if (Date.parse(capture.snapshot.evidence.game.startTime) >= now())
        evaluation = { status: 'PENDING', reason: 'FORWARD_MATCH_NOT_STARTED' };
      else {
        // Never start a provider call after the budget. A completed call may
        // use the final milliseconds to archive its result before returning.
        if (now() >= deadline) { summary.budgetExhausted = true; break; }
        const game = capture.snapshot.evidence.game, context = { league: capture.league, gameId: capture.gameId,
          date: capture.date, startTime: game.startTime, teamIds: { home: game.home.id, away: game.away.id } }, key = soccerForwardHash(context);
        if (!results.has(key)) {
          result = await wait('RESULT', async budget => {
            const timeoutMs = Math.max(1, Math.min(6000, deadline - now(), budget.deadline - Date.now()));
            try { return await fetchResult(context, { now, timeoutMs }); }
            catch { return { ok: false, reason: 'FORWARD_RESULT_SOURCE_UNAVAILABLE' }; }
          });
          results.set(key, result); summary.sourceRequests++;
        }
        result = results.get(key);
        evaluation = evaluateSoccerForwardCapture(capture, protocol, result, now());
        evaluation.marketReturnValidation = evaluateSoccerMarketReturnCapture({ capture, protocol, result, now: now() });
      }
    }
    // Invalid originals and unavailable sources append explicit pending
    // diagnostics too, so one bad receipt cannot starve every later receipt.
    // No result/sample is manufactured; a later report revalidates originals.
    try {
      await wait('ARCHIVE', budget => archive(capture, evaluation, result, {
        query: (sql, values) => runQuery(sql, values, budget), now: now(),
      }));
    } catch (error) {
      if (error?.name === 'TimeoutError') throw error;
      summary.failedCaptureReceipts++; reason('FORWARD_RESULT_PERSISTENCE_FAILED'); continue;
    }
    summary.checkedCaptureReceipts++;
    if (evaluation.status === 'EVALUATED') summary.evaluatedCaptureReceipts++;
    else { summary.pendingCaptureReceipts++; reason(evaluation.reason); }
  }
}
