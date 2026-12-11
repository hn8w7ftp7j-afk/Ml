import { normalizeNbaManualBetRecord } from './manual-bet-record.js';

const storageKey = date => `nba.manual-bet-retry.v1|${date}`;

export function nbaBetRevisionFields(revision) {
  return typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) ? { analysisRevision: revision } : {};
}

// An unfinished click can be retried with the original quote. Only a database
// record can mark the position as recorded.
export function readNbaBetRetries(date, browser = window) {
  try {
    const saved = JSON.parse(browser.sessionStorage.getItem(storageKey(date)) || '[]');
    if (!Array.isArray(saved)) return [];
    return saved.flatMap(value => {
      if (value?.date !== date) return [];
      try {
        const { gameId, marketKey, side, away, home, startTime, line, lineSide, water, stake } = normalizeNbaManualBetRecord(value);
        return [{ date, gameId, marketKey, side, away, home, startTime, line, lineSide, water, stake, alreadyPlaced: true,
          ...nbaBetRevisionFields(value.analysisRevision) }];
      } catch { return []; }
    });
  } catch { return []; }
}

export function storeNbaBetRetries(date, attempts, browser = window) {
  const pending = [...attempts.values()].filter(attempt => attempt.date === date);
  try {
    if (pending.length) browser.sessionStorage.setItem(storageKey(date), JSON.stringify(pending));
    else browser.sessionStorage.removeItem(storageKey(date));
  } catch { /* In-memory retries still work when tab storage is unavailable. */ }
}
