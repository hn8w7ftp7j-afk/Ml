import { AsyncLocalStorage } from 'node:async_hooks';

const captures = new AsyncLocalStorage();

// Only the immutable source receipts named by this match can be reused while
// its research ledgers run. Replays outside the capture start with fresh reads.
export async function withSoccerCaptureSourceReads(evidence, operation) {
  const game = evidence?.game;
  if (!game) return operation();
  const home = evidence.teams?.home?.minutes?.observationArchive?.receiptId;
  const away = evidence.teams?.away?.minutes?.observationArchive?.receiptId;
  const summaryId = evidence.sourceDocumentArchive?.receiptId;
  const scope = { league: game.league, gameId: game.id, date: game.date, kickoffAt: game.startTime, summaryId,
    summary: new Map([[summaryId, { home: game.home?.id, away: game.away?.id, hash: evidence.source?.contentHash }]]),
    personnel: new Map(), reads: new Map() };
  if (home !== away) for (const [side, id] of [['home', home], ['away', away]]) {
    scope.personnel.set(id, { field: `teams.${side}.minutes`, home: game.home?.sourceId, away: game.away?.sourceId,
      hash: evidence.teams[side]?.minutes?.observationArchive?.observationHash });
  }
  try { return await captures.run(scope, operation); }
  finally { scope.reads = null; }
}

// Each default DB loader owns a private key. An alternate loader cannot seed
// its results. Hand out detached copies so replay code can normalize its own
// inputs without changing the value seen by another ledger.
export function captureSourceReader(kind, load) {
  const owner = Symbol(kind);
  return async receiptId => {
    const scope = captures.getStore();
    if (!scope?.reads) return load(receiptId);
    const expected = receiptId && scope[kind].get(receiptId);
    if (!expected) return load(receiptId);
    if (!scope.reads.has(owner)) scope.reads.set(owner, new Map());
    const pending = scope.reads.get(owner);
    const existing = pending.get(receiptId);
    if (existing) {
      // A failed or foreign first lookup never spends a second ledger's
      // independent chance to verify its original DB source.
      let result;
      try { result = await existing; } catch { return load(receiptId); }
      return pending.get(receiptId) === existing ? structuredClone(result) : load(receiptId);
    }
    const read = Promise.resolve().then(() => load(receiptId)).then(value => {
      const binding = value?.binding;
      if (value?.receipt?.receiptId !== receiptId || value?.receipt?.prematchReceipt !== true
        || !binding || binding.league !== scope.league || binding.gameId !== scope.gameId
        || binding.date !== scope.date || binding.kickoffAt !== scope.kickoffAt
        || binding.teamIds?.home !== expected.home || binding.teamIds?.away !== expected.away
        || (kind === 'summary' ? binding.contentHash !== expected.hash
          : binding.field !== expected.field || binding.observationHash !== expected.hash
            || value.reconstructionInputs?.sourceDocumentReceiptId !== scope.summaryId)) pending.delete(receiptId);
      return value;
    }, error => { pending.delete(receiptId); throw error; });
    pending.set(receiptId, read);
    return structuredClone(await read);
  };
}
