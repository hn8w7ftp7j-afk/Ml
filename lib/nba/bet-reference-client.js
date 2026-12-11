// This request is user initiated. Only the legacy, unlinked subset is sent,
// never new wagers or values from the UI. Publish nothing on a partial reply.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const invalid = () => new Error('舊紀錄比對結果不完整，請重新查詢。');
function validReference(value, bet) {
  if (value === null) return true;
  const at = Date.parse(value?.capturedAt);
  return value?.status === 'HISTORICAL_REFERENCE'
    && typeof value.revision === 'string' && /^[a-f0-9]{64}$/.test(value.revision)
    && at <= Date.parse(bet.recordedAt) && Date.parse(bet.recordedAt) < Date.parse(bet.startTime)
    && [value.modelVersion, value.engineVersion].every(s => typeof s === 'string' && s.trim())
    && Number.isFinite(value.W) && (value.R === null || Number.isFinite(value.R))
    && (value.S === null || (Number.isFinite(value.R) && Number.isFinite(value.S)
      && Number.isInteger(value.S * 10) && value.S >= 1 && value.S <= 8.9));
}

export async function loadNbaGivingReferences(bets, { signal, fetcher = fetch } = {}) {
  const byId = new Map(), results = new Map();
  for (const bet of bets) {
    const id = bet?.nativeRecordId;
    if (typeof id !== 'string' || !uuid.test(id) || bet.id !== 'nba-manual:' + id || byId.has(id)
      || bet.league !== 'NBA' || bet.ledgerSource !== 'NBA_MANUAL_V1' || bet.marketKey !== 'fullRunline'
      || bet.statRunlineRole !== 'GIVING' || bet.side !== bet.lineSide || bet.status === 'CANCELLED'
      || bet.analysisEvidence || bet.analysisLinkStatus || bet.analysisRevision) throw invalid();
    byId.set(id, bet);
  }
  const ids = [...byId.keys()];
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw invalid();
  signal?.addEventListener('abort', abort, { once: true });
  let offset = 0;
  async function worker() {
    while (offset < ids.length) {
      const batch = ids.slice(offset, offset + 16);
      offset += batch.length;
      const pending = new Set(batch);
      const timeout = setTimeout(abort, 30000);
      try {
        const response = await fetcher('/api/nba/bet-references?ids=' + batch.join(','), {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw invalid();
        const body = await response.json();
        if (body?.ok !== true || !Array.isArray(body.references)) throw invalid();
        for (const row of body.references) {
          if (!pending.delete(row?.id) || !validReference(row.reference, byId.get(row.id))) throw invalid();
          results.set(byId.get(row.id).id, row.reference);
        }
        if (pending.size || controller.signal.aborted) throw invalid();
      } finally { clearTimeout(timeout); }
    }
  }
  try {
    await Promise.all([worker(), worker()]);
    return results;
  } finally {
    abort();
    signal?.removeEventListener('abort', abort);
  }
}
