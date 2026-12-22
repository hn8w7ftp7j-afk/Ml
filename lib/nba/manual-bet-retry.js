import { normalizeNbaManualBetRecord } from './manual-bet-record.js';

const storageKey = date => `nba.manual-bet-retry.v1|${date}`;
const pendingPrefix = 'nba.manual-bet-pending.v1|';
const pendingKey = value => pendingPrefix + [value.date, value.gameId, value.marketKey, value.side].join('|');
const maxAge = 24 * 60 * 60 * 1000;
const fresh = (at, now) => Number.isSafeInteger(at) && at <= now && now - at < maxAge;
// Preserve the original deadline across provider refreshes without adding
// storage metadata to the server request, even after a cross-tab recovery.
const stagedTimes = new WeakMap();

export function nbaBetRevisionFields(revision) {
  return typeof revision === 'string' && /^[a-f0-9]{64}$/.test(revision) ? { analysisRevision: revision } : {};
}

// Keep only the original manual request. No scores, server receipts or
// cancel/restore actions can be recovered as a new archive request.
function requestFields(value) {
  if (!value || value.id != null || value.status != null || value.action != null) return null;
  try {
    const { date, gameId, marketKey, side, away, home, startTime, line, lineSide, water, stake } = normalizeNbaManualBetRecord(value);
    const revision = nbaBetRevisionFields(value.analysisRevision);
    if (value.analysisRevision != null && !revision.analysisRevision) return null;
    return { date, gameId, marketKey, side, away, home, startTime, line, lineSide, water, stake, alreadyPlaced: true, ...revision };
  } catch { return null; }
}

function readLocal(storage, key, now) {
  const raw = storage.getItem(key);
  if (raw == null) return null;
  try {
    const saved = JSON.parse(raw);
    const payload = fresh(saved?.stagedAt, now) && requestFields(saved);
    if (payload && pendingKey(payload) === key) {
      stagedTimes.set(payload, saved.stagedAt);
      return payload;
    }
  } catch { /* Corrupt data cannot authorize a retry. */ }
  if (storage.getItem(key) === raw) storage.removeItem(key);
  return null;
}

// Each position has its own key so another tab syncing a different game
// cannot replace this request. A reprice or reload never extends its lifetime.
export function stageNbaBetRetry(payload, browser = window) {
  const original = requestFields(payload);
  if (!original) return;
  try {
    const storage = browser.localStorage, key = pendingKey(original), now = Date.now();
    const stagedAt = stagedTimes.get(payload) ?? now;
    if (fresh(stagedAt, now) && !readLocal(storage, key, now)) {
      stagedTimes.set(payload, stagedAt);
      storage.setItem(key, JSON.stringify({ ...original, stagedAt }));
    }
  } catch { /* Session and in-memory retries remain available. */ }
}

export function clearNbaBetRetry(record, browser = window) {
  try { browser.localStorage.removeItem(pendingKey(record)); } catch { /* Storage may be disabled. */ }
  try {
    const key = storageKey(record.date), saved = JSON.parse(browser.sessionStorage.getItem(key) || '[]');
    if (!Array.isArray(saved)) return;
    const remaining = saved.filter(value => value && pendingKey(value) !== pendingKey(record));
    if (remaining.length === saved.length) return;
    if (remaining.length) browser.sessionStorage.setItem(key, JSON.stringify(remaining));
    else browser.sessionStorage.removeItem(key);
  } catch { /* The provider also clears the in-memory attempt. */ }
}

function sessionRequests(date, browser, now) {
  const rows = new Map();
  try {
    const saved = JSON.parse(browser.sessionStorage.getItem(storageKey(date)) || '[]');
    if (Array.isArray(saved)) for (const value of saved) {
      // Existing session-only retries predate stagedAt.
      const stagedAt = value?.stagedAt === undefined ? now : value.stagedAt;
      if (value?.date !== date || !fresh(stagedAt, now)) continue;
      const payload = requestFields(value);
      if (payload) {
        stagedTimes.set(payload, stagedAt);
        rows.set(pendingKey(payload), payload);
      }
    }
  } catch { /* A bad session must not prevent recovery from another tab. */ }
  return rows;
}

// Recovery is display-only. Only an explicit click retries a request, and
// only the server's ledger can mark a direction as recorded.
export function readNbaBetRetries(date, browser = window) {
  const now = Date.now(), pending = sessionRequests(date, browser, now);
  try {
    const storage = browser.localStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (!key?.startsWith(pendingPrefix)) continue;
      const payload = readLocal(storage, key, now);
      if (payload?.date === date) pending.set(key, payload);
    }
  } catch { /* Private browsing can disable local storage. */ }
  return [...pending.values()];
}

export function storeNbaBetRetries(date, attempts, browser = window) {
  const now = Date.now(), pending = [];
  for (const value of attempts.values()) {
    const payload = value?.date === date && requestFields(value);
    if (!payload) continue;
    const stagedAt = stagedTimes.get(value) ?? now;
    if (!fresh(stagedAt, now)) continue;
    stagedTimes.set(value, stagedAt);
    pending.push({ ...payload, stagedAt });
  }
  try {
    if (pending.length) browser.sessionStorage.setItem(storageKey(date), JSON.stringify(pending));
    else browser.sessionStorage.removeItem(storageKey(date));
  } catch { /* In-memory retries still work when tab storage is unavailable. */ }
}
