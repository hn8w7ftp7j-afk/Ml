import { parseTai888Capture, canonicalReaderPayload, readerMarketProperties, nhlReaderEvidencePayload } from './parser.js';
import { assessBoardCandidate, selectAuthoritativeBoard, selectAuthoritativeSoccerBoards, shouldSkipSuccessfulPayload, readerPayloadsByDate } from './board-selector.js';
import { createDiagnosticOutbox, DIAGNOSTIC_ALARM } from './diagnostic-outbox.js';
import { DIAGNOSTIC_SCHEMA } from './diagnostic-schema.js';
import { createMarketOutbox, MARKET_ARCHIVE_ALARM } from './market-outbox.js';
import { createSeenCaptureOutbox, SEEN_CAPTURE_ALARM } from './seen-outbox.js';
import { recoverNbaConflict, NBA_CONFLICT_RECOVERY_KEY } from './nba-conflict-recovery.js';

const VERSION = '2.1.98';
const ORIGIN = 'https://mlb-positive-ev.vercel.app';
const PATTERNS = ['https://*.tai888.in/*', 'https://tai888.in/*'];
const LEAGUES = ['MLB', 'NPB', 'KBO', 'CPBL', 'NBA', 'NHL', 'EPL', 'UCL'];
const LABELS = { MLB: '美棒', NPB: '日棒', KBO: '韓棒', CPBL: '中職', NBA: '美籃', NHL: '冰球', EPL:'英超', UCL:'歐冠' };
const ALARM = 'tai888-reader-auto-sync';
const AUTO_SYNC_PERIOD_MINUTES = 1;
const NBA_SOURCE_TTL_MS = 180_000; // Same window as assessBoardCandidate.
// Allow one scan interval plus the observed document reload and upload delay.
// This schedules a real refresh. It never extends the 3-minute price lifetime.
const NBA_RELOAD_LEAD_MS = AUTO_SYNC_PERIOD_MINUTES * 60_000 + 15_000;
// A real navigation can take a scan interval plus loading and delivery time.
// No scan or reload request supplies quote evidence.
const SOCCER_RELOAD_AFTER_MS = 180_000 - AUTO_SYNC_PERIOD_MINUTES * 60_000 - 15_000;
const NBA_CHECK_ALARM = 'tai888-reader-nba-check';
const SOCCER_CHECK_ALARM = 'tai888-reader-football-check';
const SOCCER_DOCUMENT_MAX_AGE = 30 * 60_000;
let seenOutbox;
function getSeenOutbox() { return seenOutbox ||= createSeenCaptureOutbox({storage:chrome.storage.local,
  upload:async (wire,stored) => {
    const response=await request(`${ORIGIN}/api/reader/seen-captures`,{method:'POST',headers:{
      Authorization:`Bearer ${stored.readerToken}`,'Content-Type':'application/json',
      'X-Device-Id':stored.deviceId,'X-Reader-Version':wire.evidence.readerVersion,
    },body:JSON.stringify(wire)},8000);
    const receipt=response.data;
    if(!response.ok)throw Object.assign(new Error('SEEN_UPLOAD_FAILED'),{status:response.status});
    return receipt;
  },
}); }
async function ensureSeenCaptureAlarm() {
  await chrome.alarms.create(SEEN_CAPTURE_ALARM,{delayInMinutes:.5,periodInMinutes:.5});
}
function seenSenderAllowed(sender) {
  if(sender?.id&&sender.id!==chrome.runtime.id)return false;
  try {
    const value=sender?.url==='about:blank'||sender?.url==='about:srcdoc'?sender?.tab?.url:sender?.url||sender?.tab?.url;
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password&&!url.port
      && (url.hostname==='tai888.in'||url.hostname.endsWith('.tai888.in'));
  }catch{return false;}
}
let marketOutbox;
function getMarketOutbox() { return marketOutbox ||= createMarketOutbox({ storage: chrome.storage.local, sha,
  upload: async (payload, stored) => {
    const response = await request(`${ORIGIN}/api/reader/archive`, { method: 'POST', headers: {
      Authorization: `Bearer ${stored.readerToken}`, 'Content-Type': 'application/json',
      'X-Device-Id': stored.deviceId, 'X-Reader-Version': payload.readerVersion,
    }, body: JSON.stringify({ schema: 'READER-CAPTURE-ARCHIVE-v1', payload: { ...payload, deviceId: stored.deviceId } }) }, 8000);
    const receipt = response.data;
    if (!response.ok) throw Object.assign(new Error('MARKET_ARCHIVE_UPLOAD_FAILED'), { status: response.status });
    return receipt;
  },
}); }
async function ensureMarketArchiveAlarm() {
  await chrome.alarms.create(MARKET_ARCHIVE_ALARM, { delayInMinutes: .5, periodInMinutes: .5 });
}
let diagnosticOutbox;
function getDiagnosticOutbox() { return diagnosticOutbox ||= createDiagnosticOutbox({ storage: chrome.storage.local, upload: async (report, stored) => {
  const response = await request(`${ORIGIN}/api/reader/diagnostics`, { method: 'POST', headers: {
    Authorization: `Bearer ${stored.readerToken}`, 'Content-Type': 'application/json',
    'X-Device-Id': stored.deviceId, 'X-Reader-Version': VERSION,
  }, body: JSON.stringify(report) }, 8000);
  const receipt = response.data;
  if (!response.ok) throw Object.assign(new Error('DIAGNOSTIC_UPLOAD_FAILED'), { status: response.status });
  return receipt;
} }); }
async function ensureDiagnosticAlarm() {
  await chrome.alarms.create(DIAGNOSTIC_ALARM, { delayInMinutes: 1, periodInMinutes: 1 });
}
const NBA_TIME_REJECTIONS = new Set(['NBA_READER_REPLAY', 'NBA_READER_SUPERSEDED', 'NBA_READER_ACTIVITY_EXPIRED']);
function syncExceptionCode(error) {
  if (NBA_TIME_REJECTIONS.has(error?.code)) return error.code;
  if (error?.code === 'INVALID_RESPONSE') return 'INVALID_RESPONSE';
  return error?.status ? `HTTP_${error.status}` : error?.name === 'AbortError' ? 'TIMEOUT'
    : error?.name === 'TypeError' ? 'NETWORK_ERROR' : 'SYNC_EXCEPTION';
}
let running;
let pendingRerun;
let mutationTimer;
let nbaChangePending = false;
let lastNbaChangeRead = -Infinity;
const BOARD_DEBOUNCE_MS = 3500;
const recoveryCooldownByTab = new Map();
const RECOVERY_COOLDOWN_MS = 90_000;
const SOCCER_CONFLICT_RECOVERY_PREFIX = 'soccerConflictRecoveryV1:';

// A duplicate price is not a dead renderer. Reloading every responsive
// soccer tab at once can lose both boards. Keep the documents intact and
// let the ordinary mutation / alarm / manual scan re-read and compare them.
// Tab identities are meaningful only within one Chrome session. The durable
// diagnostic contains only the count. No tab IDs enter a server report.
const soccerPeerStore = storage => chrome.storage?.session?.get && chrome.storage.session.set
  ? chrome.storage.session : storage;
function peerWaitStatus(at, count) {
  return { version: 'SOCCER-CONFLICT-RECOVERY-v1', state: 'WAITING_FOR_MATCH',
    attemptedAt: new Date(at).toISOString(), attemptedTabCount: count, refreshedTabCount: 0 };
}
// Retain only opaque document identities in Chrome session storage. A silent
// blank child that was already unresponsive at conflict time never furnished
// either price. A newly silent source must still prevent recovery.
function soccerPeerDocument(scan, id, selection) {
  const doc = scan?.documents.get(id);
  const top = doc?.frames?.find(frame => frame.frameId === 0);
  if (!top?.documentId || !doc.topReplied || doc.scanFailed) return null;
  const sources = selection.assessed.filter(row => row.ok && row.candidate.tabId === id);
  if (!sources.length || !sources.every(row => row.candidate.frameId === 0)) return null;
  return { top: top.documentId, blanks: doc.silentBlanks };
}

const soccerPair = game => [game.awayCode, game.homeCode].sort().join('|');
function soccerPeerBlock(selection, league, tabs, scan, id, previous, date, period) {
  const tab = tabs.find(item => item.id === id);
  if (!tab) return null;
  const doc = scan.documents.get(id);
  if (!doc || doc.scanFailed || tab.discarded || tab.pendingUrl || tab.status === 'loading') return 'INCOMPLETE';
  const own = selection.assessed.filter(row => row.candidate.tabId === id);
  const top = doc.frames?.find(frame => frame.frameId === 0);
  const topOnly = previous?.top && doc.topReplied && tab.status === 'complete'
    && top?.documentId === previous.top && !doc.otherSourceMiss
    && doc.silentBlanks.every(key => previous.blanks.includes(key));
  if (!doc.sourceFramesReplied && !topOnly) return 'INCOMPLETE';
  if (own.length) {
    if (own.some(row => !row.ok) || (!doc.sourceFramesReplied && !own.some(row => row.candidate.frameId === 0 && row.ok)))
      return 'INVALID';
    // Responding with a different day or with FT only does not resolve
    // a previous HT disagreement on this document.
    if (!own.some(row => row.candidate.parsed.games.some(game => game.boardDate === date
      && (game.periodsCovered?.includes(period) || game.periodStates?.[period]
        || game.markets?.some(market => (market.period || 'UNKNOWN') === period))))) return 'EMPTY';
    return null;
  }
  // A heading or a partially recognised board can be mid-render. Do not
  // treat a different league on the same page as proof that it disappeared.
  if ([...scan.sections, ...scan.emptyCaptures, ...scan.soccerLayouts]
    .some(item => item.tabId === id && item.league === league)) return 'INVALID';
  const switched = scan.candidates.some(row => row.tabId === id && row.parsed?.league
    && row.parsed.league !== league && row.parsed.games?.length
    && (doc.sourceFramesReplied || row.frameId === 0) && assessBoardCandidate(row, Date.now()).ok);
  if (switched) return null;
  // Navigation replaced the old top document. Require a completed, responding
  // new document and a complete scan. Never release a silent or empty original.
  if (previous?.top && top?.documentId && top.documentId !== previous.top
    && doc.topReplied && doc.sourceFramesReplied && tab.status === 'complete'
    && top.documentLifecycle === 'active' && frameSourceKind(top.url) === 'tai888') return null;
  return 'EMPTY';
}

async function unresolvedSoccerPeers(selection, league, tabs, scan, storage, dates) {
  const peerStore = soccerPeerStore(storage);
  const prefix = SOCCER_CONFLICT_RECOVERY_PREFIX + league + ':';
  const keys = peerStore !== storage && peerStore.getKeys
    ? (await peerStore.getKeys()).filter(key => key.startsWith(prefix))
    : dates.flatMap(date => ['FT', 'HT', 'UNKNOWN'].map(period => prefix + date + ':' + period));
  if (!keys.length) return [];
  const incidents = await peerStore.get(keys);
  const pending = new Map();
  const games = selection.assessed.filter(row => row.ok).flatMap(row => row.candidate.parsed.games);
  for (const key of keys) {
    const incident = incidents[key];
    if (!Array.isArray(incident?.peers)) continue;
    const [date, period] = key.slice(prefix.length).split(':');
    // Never release the same disputed pairing merely because its only
    // responding copy moved to another day. Session-only, no raw quotes.
    const affected = dates.filter(day => day === date || (incident.fixtures?.length
      && incident.peers.filter(id => tabs.some(tab => tab.id === id)).length > 1
      && games.some(game => game.boardDate === day && incident.fixtures.includes(soccerPair(game)))));
    if (!affected.length) continue;
    // A closed or deliberately repurposed tab isn't a second board. An
    // open but silent, empty or invalid source is not proof of agreement.
    for (const id of incident.peers) {
      const reason = soccerPeerBlock(selection, league, tabs, scan, id, incident.documents?.[id], date, period);
      if (!reason) continue;
      const tab = tabs.find(item => item.id === id);
      const where = Number.isInteger(tab?.index) ? `視窗內第 ${tab.index + 1} 個分頁` : '先前衝突的分頁';
      const why = { INCOMPLETE: '未完整回應', INVALID: '盤面未通過核對', EMPTY: '尚未讀到盤面' }[reason];
      for (const boardDate of affected) pending.set(boardDate, { boardDate, period,
        status: peerWaitStatus(incident.at, incident.peers.length), message: `${where}${why}` });
      break;
    }
  }
  return [...pending.values()];
}

// Same-tab frame disagreements retain their original one-reload budget.
async function recoverSoccerConflict(selection, { league, tabs, scan, storage, reload, now = Date.now(), manual = false }) {
  if (!['EPL', 'UCL'].includes(league)
    || !['conflicting-duplicate-tabs', 'conflicting-duplicate-frames'].includes(selection?.error)
    || !/^\d{4}-\d{2}-\d{2}$/.test(selection.boardDate || '')
    || !['FT', 'HT', 'UNKNOWN'].includes(selection.period)) return null;
  const candidateIds = selection.error === 'conflicting-duplicate-tabs'
    ? selection.conflictingTabIds || [] : [selection.authorityTabId];
  const ids = [...new Set(candidateIds)].filter(id => Number.isInteger(id) && id >= 0
    && selection.assessed?.some(row => row.ok && row.candidate?.tabId === id && row.candidate.parsed?.league === league)
    && tabs.some(tab => {
      if (tab.id !== id) return false;
      try { const url = new URL(tab.url); return url.protocol === 'https:' && !url.username && !url.password && !url.port
        && (url.hostname === 'tai888.in' || url.hostname.endsWith('.tai888.in')); } catch { return false; }
    }));
  if (ids.length < (selection.error === 'conflicting-duplicate-tabs' ? 2 : 1)) return null;
  const key = `${SOCCER_CONFLICT_RECOVERY_PREFIX}${league}:${selection.boardDate}:${selection.period}`;
  if (selection.error === 'conflicting-duplicate-tabs') {
    const peerStore = soccerPeerStore(storage);
    const prior = (await peerStore.get(key))[key];
    const priorIds = Array.isArray(prior?.peers) ? prior.peers : [];
    const peers = [...new Set([...priorIds.filter(id => tabs.some(tab => tab.id === id)), ...ids])];
    const at = priorIds.length ? prior.at : now;
    const documents = peerStore === storage ? null : Object.fromEntries(peers.map(id =>
      [id, ids.includes(id) ? soccerPeerDocument(scan, id, selection) : prior?.documents?.[id] ?? null]));
    const fixtures = documents ? [...new Set([...(prior?.fixtures || []), ...selection.assessed
      .filter(row => row.ok && ids.includes(row.candidate.tabId))
      .flatMap(row => row.candidate.parsed.games || []).filter(game => game.boardDate === selection.boardDate)
      .map(soccerPair)])].sort() : null;
    if (priorIds.length !== peers.length || peers.some((id, i) => id !== priorIds[i])
      || (documents && (JSON.stringify(documents) !== JSON.stringify(prior?.documents)
        || JSON.stringify(fixtures) !== JSON.stringify(prior?.fixtures)))) {
      if (peerStore !== storage) await storage.set({ [key]: { at, attemptedTabCount: peers.length, refreshedTabCount: 0 } });
      await peerStore.set({ [key]: { at, peers, ...(documents ? { documents, fixtures } : {}), attemptedTabCount: peers.length, refreshedTabCount: 0 } });
    }
    return peerWaitStatus(at, peers.length);
  }
  const saved = (await storage.get(key))[key];
  if (saved && (!manual || now - Number(saved.at) < RECOVERY_COOLDOWN_MS)) return {
    version: 'SOCCER-CONFLICT-RECOVERY-v1', state: 'ALREADY_ATTEMPTED',
    attemptedAt: new Date(Number(saved.at)).toISOString(), attemptedTabCount: Number(saved.attemptedTabCount) || 0,
    refreshedTabCount: Number(saved.refreshedTabCount) || 0,
  };
  await storage.set({ [key]: { at: now, attemptedTabCount: ids.length, refreshedTabCount: 0 } });
  let refreshedTabCount = 0;
  for (const id of ids) { try { await reload(id); refreshedTabCount++; } catch {} }
  await storage.set({ [key]: { at: now, attemptedTabCount: ids.length, refreshedTabCount } });
  return { version: 'SOCCER-CONFLICT-RECOVERY-v1', state: refreshedTabCount ? 'REQUESTED' : 'FAILED',
    attemptedAt: new Date(now).toISOString(), attemptedTabCount: ids.length, refreshedTabCount };
}

chrome.runtime.onInstalled.addListener(async () => {
  const old = await chrome.storage.local.get(['deviceId', 'autoEnabled', 'readerStatus', 'lastSuccessfulPayloadHash', 'lastSuccessfulSyncAt']);
  const values = {};
  if (!old.deviceId) values.deviceId = crypto.randomUUID();
  if (old.autoEnabled == null) values.autoEnabled = true;
  if (old.readerStatus) values.readerStatuses = { MLB: old.readerStatus };
  if (old.lastSuccessfulPayloadHash) values.lastSuccessfulPayloadHashes = { MLB: old.lastSuccessfulPayloadHash };
  if (old.lastSuccessfulSyncAt) values.lastSuccessfulSyncAts = { MLB: old.lastSuccessfulSyncAt };
  await chrome.storage.local.set(values);
  await chrome.storage.local.remove(['readerStatus', 'pairError']);
  await ensureAlarm();
  await ensureDiagnosticAlarm();
  await ensureMarketArchiveAlarm();
  await ensureSeenCaptureAlarm();
  await getSeenOutbox().flush().catch(() => {});
  await getMarketOutbox().flush().catch(() => {});
  // Existing tabs retain their old content scripts after an extension update.
  const tabs = await chrome.tabs.query({ url: PATTERNS });
  await Promise.all(tabs.map(tab => chrome.tabs.reload(tab.id).catch(() => {})));
});
chrome.runtime.onStartup.addListener(ensureAlarm);
chrome.runtime.onStartup.addListener(ensureDiagnosticAlarm);
chrome.runtime.onStartup.addListener(async () => {await ensureSeenCaptureAlarm();await getSeenOutbox().flush().catch(()=>{});});
chrome.runtime.onStartup.addListener(async () => {
  await ensureMarketArchiveAlarm();
  await getMarketOutbox().flush().catch(() => {});
});
chrome.alarms.onAlarm.addListener(event => { if (event.name === MARKET_ARCHIVE_ALARM) getMarketOutbox().flush().catch(() => {}); });
chrome.alarms.onAlarm.addListener(event => {if(event.name===SEEN_CAPTURE_ALARM)getSeenOutbox().flush().catch(()=>{});});
chrome.alarms.onAlarm.addListener(event => { if (event.name === DIAGNOSTIC_ALARM) getDiagnosticOutbox().flush().catch(() => {}); });
chrome.alarms.onAlarm.addListener(event => {
  if (event.name === ALARM || event.name === SOCCER_CHECK_ALARM || event.name === NBA_CHECK_ALARM) syncNow('alarm').catch(() => {});
});

// One sync reads every source. Ordinary redraws still need a quiet period,
// but no tab can postpone a confirmed change once its read is scheduled.
// Coalesce bursts of real changes too, keeping the normal scan interval.
function scheduleBoardRead(reason, preferredTabId, nbaChanged = false) {
  if (nbaChangePending) return;
  clearTimeout(mutationTimer);
  nbaChangePending = nbaChanged;
  const delay = nbaChanged
    ? Math.max(350, BOARD_DEBOUNCE_MS - Math.max(0, Date.now() - lastNbaChangeRead))
    : reason === 'frame-ready' ? 1800 : BOARD_DEBOUNCE_MS;
  mutationTimer = setTimeout(() => {
    nbaChangePending = false;
    if (nbaChanged) lastNbaChangeRead = Date.now();
    syncNow(reason, preferredTabId).catch(() => {});
  }, delay);
}

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.status !== 'complete' || !safeUrl(tab.url)) return;
  scheduleBoardRead('tab-loaded', tab.active === true ? tabId : null);
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if(message?.type==='TAI888_SEEN_CAPTURE') {
    if(!seenSenderAllowed(sender)) {reply({queued:false,durable:false,code:'SEEN_SOURCE_INVALID'});return;}
    noteBoardScanProgress(sender, message.evidence);
    rememberSoccerChild(sender, message.evidence?.league);
    getSeenOutbox().enqueue(message.evidence).then(result=>{reply(result);if(result.durable)getSeenOutbox().flush().catch(()=>{});})
      .catch(()=>reply({queued:false,durable:false,code:'SEEN_LOCAL_SAVE_FAILED'}));return true;
  }
  if(message?.type==='SEEN_CAPTURE_FAILURE') {
    if(!seenSenderAllowed(sender)) {reply({ok:false});return;}
    getSeenOutbox().failure(message.code,'capture',message.evidence).then(()=>reply({ok:true})).catch(()=>reply({ok:false}));return true;
  }
  if (message?.type === 'PAIR_READER') { pair(message.password, message.deviceName).then(reply).catch(error => reply({ ok: false, error: error.message })); return true; }
  if (message?.type === 'SYNC_NOW') { syncFromPopup(popupTarget(message, sender)).then(reply).catch(error => reply({ ok: false, error: error.message })); return true; }
  if (message?.type === 'GET_READER_STATUS') { readerStatus().then(reply).catch(error => reply({ ok: false, error: error.message })); return true; }
  if (message?.type === 'GET_READER_DIAGNOSTICS') { readerDiagnostics(popupTarget(message, sender)).then(reply).catch(error => reply({ ok: false, error: error.message })); return true; }
  if (message?.type === 'REPAIR_READER') { repairReader(popupTarget(message, sender)).then(reply).catch(error => reply({ ok: false, error: error.message })); return true; }
  if (message?.type === 'SET_AUTO_ENABLED') {
    setAutoEnabled(Boolean(message.enabled)).then(reply).catch(error => reply({ ok: false, error: error.message }));
    return true;
  }
  const preferredTabId = sender?.tab?.active === true ? sender.tab.id : null;
  if (message?.type === 'TAI888_BOARD_MUTATED') {
    const nbaChanged = message.nbaQuoteChanged === true && Array.isArray(message.leagues)
      && message.leagues.includes('NBA') && seenSenderAllowed(sender);
    scheduleBoardRead('mutation', preferredTabId, nbaChanged);
  }
  if (message?.type === 'TAI888_FRAME_READY') scheduleBoardRead('frame-ready', preferredTabId);
});

async function ensureAlarm() {
  const { autoEnabled = true } = await chrome.storage.local.get('autoEnabled');
  await chrome.alarms.clear(ALARM);
  if (!autoEnabled) {
    await chrome.alarms.clear(SOCCER_CHECK_ALARM);
    await chrome.alarms.clear(NBA_CHECK_ALARM);
    await chrome.storage.session?.remove?.(NBA_RELOAD_WATCH);
    const session = chrome.storage.session;
    if (session?.getKeys) {
      const watches = (await session.getKeys()).filter(name=>name.startsWith(SOCCER_WATCH));
      if (watches.length) await session.remove(watches);
    }
  }
  if (autoEnabled) await chrome.alarms.create(ALARM, { delayInMinutes: .5, periodInMinutes: AUTO_SYNC_PERIOD_MINUTES });
}
async function setAutoEnabled(enabled) {
  await chrome.storage.local.set({ autoEnabled: enabled });
  await ensureAlarm();
  try {
    const { readerToken, deviceId } = await chrome.storage.local.get(['readerToken', 'deviceId']);
    if (readerToken && deviceId) {
      const outbox = getDiagnosticOutbox();
      await outbox.enqueue({ schema: DIAGNOSTIC_SCHEMA, reportId: crypto.randomUUID(),
        readerVersion: VERSION, extensionManifestVersion: extensionManifestVersion(), createdAt: new Date().toISOString(),
        syncTrigger: 'auto-setting', autoEnabled: enabled });
      outbox.flush().catch(() => {});
    }
  } catch { /* The setting still applies when diagnostic storage is unavailable. */ }
  return { ok: true, enabled };
}
function safeUrl(value) { try { const url = new URL(String(value || '')); const host = url.hostname.toLowerCase(); if (url.protocol !== 'https:' || (host !== 'tai888.in' && !host.endsWith('.tai888.in'))) return ''; return `${url.origin}${url.pathname}${/^#\/BS(?:$|[/?&])/i.test(url.hash) ? '#/BS' : ''}`.slice(0, 500); } catch { return ''; } }
function safeHost(value) { try { const host = new URL(String(value || '')).hostname.toLowerCase(); return host === 'tai888.in' || host.endsWith('.tai888.in') ? host : ''; } catch { return ''; } }
function iso(value) { const time = Date.parse(String(value || '')); return Number.isFinite(time) ? new Date(time).toISOString() : ''; }
function integer(value, max = 10000) { const number = Number(value); return Number.isInteger(number) && number >= 0 && number <= max ? number : 0; }
const SAVE_RECEIPT_VERSION = 'READER-SAVE-RECEIPT-v1';
function readerSaveReceiptMatches(receipt, league, boardDate, payloadHash) {
  return receipt?.version === SAVE_RECEIPT_VERSION && receipt.status === 'CONFIRMED'
    && receipt.league === league && receipt.boardDate === boardDate
    && receipt.payloadHash === payloadHash && /^[a-f0-9]{64}$/.test(payloadHash || '');
}
// A same-price render has the same hash. Send its validated source evidence
// if the last confirmed quote will expire before the next regular scan.
function needsNbaSourceRefresh(payload, confirmedDay, now) {
  if (payload.league !== 'NBA') return false;
  const previous = Date.parse(confirmedDay.nbaSourceUpdatedAt || '');
  const current = Date.parse(payload.nbaSourceUpdatedAt || '');
  const lead = payload.nbaSourceUpdateKind === 'DOCUMENT_LOAD'
    ? NBA_RELOAD_LEAD_MS : AUTO_SYNC_PERIOD_MINUTES * 60_000;
  return current > previous && previous + NBA_SOURCE_TTL_MS <= now + lead;
}
function needsSoccerSourceRefresh(payload, confirmedDay, now) {
  if (!['EPL', 'UCL'].includes(payload.league)) return false;
  const previous = Date.parse(confirmedDay.saveReceipt?.observedAt || '');
  // A heartbeat just before navigation can suppress the replacement for
  // 45s. Use the same deadline as planSoccerCheck so an equal-price load
  // or verified quote redraw can obtain its own receipt immediately.
  // Never substitute scan time, lastSyncAt or the requested navigation.
  return !Number.isFinite(previous) || (Date.parse(payload.pageActivityAt) > previous
    && now >= previous + SOCCER_RELOAD_AFTER_MS);
}
function confirmedReaderSaveReceipt(data, payload, payloadHash) {
  const invalid = () => { throw Object.assign(new Error('伺服器未確認盤口永久保存，將自動重試'), { code: 'INVALID_RESPONSE' }); };
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const timestamp = value => typeof value === 'string' && Boolean(iso(value));
  const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
  const league = payload?.league, boardDate = payload?.boardDate;
  if (!data || data.ok !== true || data.league !== league || !hash(payloadHash)
    || (data.boardDate !== undefined && data.boardDate !== boardDate)
    || data.durable === false || data.persisted === false) invalid();
  const receipt = { version: SAVE_RECEIPT_VERSION, status: 'CONFIRMED', league, boardDate, payloadHash,
    confirmedAt: new Date().toISOString() };
  if (['MLB', 'NPB', 'KBO', 'CPBL', 'NBA'].includes(league)) {
    const history = data.historyTracking;
    if (data.boardDate !== boardDate || data.allRequiredWritesSucceeded !== true
      || history?.configured !== true || !['checked', 'inserted', 'unchanged', 'failed'].every(key => count(history[key]))
      || history.failed !== 0 || history.checked !== history.inserted + history.unchanged + history.failed) invalid();
    receipt.evidenceType = 'MARKET_HISTORY';
    receipt.historyTracking = { configured: true, checked: history.checked, inserted: history.inserted,
      unchanged: history.unchanged, failed: 0 };
    // Capture receipts are additive. Older deployed APIs can still confirm the
    // history write, while new receipts retain only this explicit evidence list.
    const capture = history.captureReceipt;
    if (capture?.configured === true && capture.persisted === true && hash(capture.receiptId)
      && timestamp(capture.persistedAt) && count(capture.gameCount)
      && capture.coverageComplete === false && capture.closingLineVerified === false
      && ['sourceObservedAt', 'pageActivityAt', 'receivedAt'].every(key => capture[key] === null || timestamp(capture[key]))) {
      receipt.historyTracking.captureReceipt = { configured: true, persisted: true, receiptId: capture.receiptId,
        sourceObservedAt: capture.sourceObservedAt === null ? null : iso(capture.sourceObservedAt),
        pageActivityAt: capture.pageActivityAt === null ? null : iso(capture.pageActivityAt),
        receivedAt: capture.receivedAt === null ? null : iso(capture.receivedAt), persistedAt: iso(capture.persistedAt),
        gameCount: capture.gameCount, coverageComplete: false, closingLineVerified: false };
    }
  } else if (['EPL', 'UCL', 'NHL'].includes(league)) {
    const expectedSourceTime = league !== 'NHL' && payload.soccerSourceUpdateKind
      ? payload.pageActivityAt : payload.observedAt;
    if (data.persisted !== true || !hash(data.revision) || !timestamp(data.observedAt)
      || Date.parse(data.observedAt) !== Date.parse(expectedSourceTime)) invalid();
    receipt.evidenceType = league === 'NHL' ? 'NHL_OBSERVATION' : 'SOCCER_OBSERVATION';
    receipt.persisted = true; receipt.revision = data.revision; receipt.observedAt = iso(data.observedAt);
    if (league !== 'NHL') {
      if (!hash(data.observationId) || data.observationId !== data.revision
        || !timestamp(data.receivedAt) || !timestamp(data.firstFetchedAt)
        || data.timeEvidence !== 'SERVER_RECEIPT_RECORDED') invalid();
      receipt.observationId = data.observationId; receipt.receivedAt = iso(data.receivedAt);
      receipt.firstFetchedAt = iso(data.firstFetchedAt); receipt.timeEvidence = 'SERVER_RECEIPT_RECORDED';
    }
  } else invalid();
  return receipt;
}
function localBoardDiagnostic(payload, capture) {
  const games = Array.isArray(payload?.games) ? payload.games : [];
  if (['EPL', 'UCL'].includes(payload?.league)) {
    const openCount = games.filter(game => game.marketStatus !== 'locked' && game.markets?.length).length;
    return { openCount, lockedCount: games.filter(game => game.marketStatus === 'locked').length,
      marketCount: games.reduce((count, game) => count + (game.markets?.length || 0), 0),
      sample: games.flatMap(game => game.markets || []).flatMap(market => market.rawRows || []).join('｜').slice(0, 280) };
  }
  const properties = readerMarketProperties(payload?.league);
  const marketCount = games.reduce((count, game) => count + properties.filter(property => game?.[property]).length, 0);
  const openCount = games.filter(game => game?.marketStatus !== 'locked' && properties.some(property => game?.[property])).length;
  const lockedCount = games.filter(game => game?.marketStatus === 'locked'
    && (payload?.league !== 'NBA' || game.availabilityEvidence === 'EXPLICIT_SOURCE_LOCK')).length;
  const unconfirmedCount = payload?.league === 'NBA' ? games.filter(game => game?.marketStatus === 'locked'
    && game.availabilityEvidence !== 'EXPLICIT_SOURCE_LOCK').length : 0;
  const firstRow = capture?.tables?.[0]?.rows?.[0];
  const sample = [2, 3, 6, 7].map(index => {
    const pair = Array.isArray(firstRow?.cells?.[index]?.pair) ? firstRow.cells[index].pair : [];
    return pair.map(value => String(value || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ');
  });
  return { openCount, lockedCount, marketCount, ...(payload?.league === 'NBA' ? { unconfirmedCount,
    firstHalfRunlineCount: games.filter(game => game.firstHalfRunline).length,
    firstHalfTotalCount: games.filter(game => game.firstHalfTotal).length,
    halfBlockedCount: games.filter(game => game.marketStates?.firstHalfRunline === 'BLOCKED'
      || game.marketStates?.firstHalfTotal === 'BLOCKED').length,
  } : {}),
    sample: sample.join('｜').slice(0, 280) };
}
function soccerIdentityFailureCounts(diagnostics) {
  const keys = ['identityDateFailures', 'identityTimeFailures', 'identityTeamCountFailures',
    'identityUnresolvedTeamFailures', 'identityDuplicateTeamFailures', 'identityHomeMarkerFailures'];
  return Object.fromEntries(keys.filter(key => Object.hasOwn(diagnostics || {}, key))
    .map(key => [key, integer(diagnostics[key], 100000)]));
}
function sanitizeCapture(raw) {
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const league = LEAGUES.includes(input.league) ? input.league : null;
  return {
    version: /^TAI888-DOM-CAPTURE-v2\.[12]\.0$/.test(input.version || '') ? input.version : '', league,
    ...(league === 'NBA' ? {
      nbaSourceUpdatedAt: iso(input.nbaSourceUpdatedAt),
      nbaSourceUpdateKind: ['DOCUMENT_LOAD','NBA_MARKET_CHANGE','NBA_QUOTE_RENDER'].includes(input.nbaSourceUpdateKind)
        ? input.nbaSourceUpdateKind : null,
    } : {}),
    ...(['EPL','UCL'].includes(league) ? {
      soccerSourceUpdatedAt: iso(input.soccerSourceUpdatedAt),
      soccerSourceUpdateKind: ['DOCUMENT_LOAD','SOCCER_QUOTE_RENDER'].includes(input.soccerSourceUpdateKind)
        ? input.soccerSourceUpdateKind : null,
      ...(Array.isArray(input.soccerScopeTimes) ? { soccerScopeTimes: input.soccerScopeTimes.slice(0, 120)
        .filter(item => /^\d\d-\d\d$/.test(item?.day) && ['FT','HT','UNKNOWN'].includes(item.period)
          && ['DOCUMENT_LOAD','SOCCER_QUOTE_RENDER'].includes(item.kind) && Number.isSafeInteger(item.at))
        .map(({ day, period, kind, at }) => ({ day, period, kind, at })) } : {}),
    } : {}),
    ...(['NHL','EPL','UCL'].includes(league) ? { pageLeagueLabel: String(input.pageLeagueLabel || '').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100) } : {}),
    sourceHost: safeHost(`https://${input.sourceHost || ''}`) || safeHost(input.pageUrl), pageUrl: safeUrl(input.pageUrl), frameUrl: safeUrl(input.frameUrl), observedAt: iso(input.observedAt),
    tables: Array.isArray(input.tables) ? input.tables.slice(0, 12) : [],
    diagnostics: { ...(['EPL', 'UCL'].includes(league) ? soccerIdentityFailureCounts(input.diagnostics) : {}), recordCount: integer(input.diagnostics?.recordCount), headerCount: integer(input.diagnostics?.headerCount), candidateRows: integer(input.diagnostics?.candidateRows), gameCount: integer(input.diagnostics?.gameCount, 40), pairedRows: integer(input.diagnostics?.pairedRows, 80), singleRows: integer(input.diagnostics?.singleRows, 80), expectedGameCount: integer(input.diagnostics?.expectedGameCount, 40), rootCount: integer(input.diagnostics?.rootCount), candidateElementCount: integer(input.diagnostics?.candidateElementCount), acceptedRecordCount: integer(input.diagnostics?.acceptedRecordCount), lastMutationAt: iso(input.diagnostics?.lastMutationAt), sawLeagueMarker: input.diagnostics?.sawLeagueMarker === true, wrongPeriodHeader: input.diagnostics?.wrongPeriodHeader === true, skippedAlternativeCount: integer(input.diagnostics?.skippedAlternativeCount, 1000), tableIssues: ['EPL', 'UCL'].includes(league) && Array.isArray(input.diagnostics?.tableIssues) ? [...new Set(input.diagnostics.tableIssues.filter(issue => SOCCER_LAYOUT_ISSUES.has(issue)))].slice(0, 8) : [], conflictingGameKeys: Array.isArray(input.diagnostics?.conflictingGameKeys) && input.diagnostics.conflictingGameKeys.length ? ['redacted-conflict'] : [] },
  };
}

// Layout samples are kept in the downloaded report only. Never copy a
// content-script object wholesale: a malformed page must not turn this into a
// DOM/account-text export or add arbitrary keys to a saved report.
const SOCCER_LAYOUT_ISSUES = new Set([
  'SOCCER_MIXED_LEAGUE_SECTION', 'SOCCER_CARD_HEADERS_MISSING', 'SOCCER_CARD_HEADERS_AMBIGUOUS',
  'SOCCER_CARD_TEAM_IDENTITY_INVALID', 'SOCCER_CARD_QUOTES_AMBIGUOUS', 'SOCCER_TABLE_IDENTITY_INVALID',
  'SOCCER_TABLE_QUOTES_AMBIGUOUS', 'SOCCER_TABLE_HEADERS_AMBIGUOUS', 'SOCCER_HEADING_FOUND_NO_LAYOUT',
  'SOCCER_LAYOUT_UNRECOGNIZED', 'SOCCER_MODULE_MISSING', 'SOCCER_LAYOUT_RECORDS_TRUNCATED',
]);
const SOCCER_DIAGNOSTIC_TEAM_KEYS = new Set([
  '兵工廠', '曼城', '曼聯', '熱刺', '利物浦', '切爾西', '阿斯頓維拉', '伯恩茅斯', '布倫特福德', '布萊頓',
  '伯恩利', '水晶宮', '艾佛頓', '富勒姆', '里茲聯', '萊斯特城', '紐卡索聯', '諾丁漢森林', '桑德蘭',
  '西漢姆聯', '狼隊', '南安普敦', '伊普斯維奇', '謝菲爾德聯', '盧頓', '皇家馬德里', '巴塞隆納',
  '馬德里競技', '畢爾包競技', '比利亞雷亞爾', '皇家社會', '巴黎聖日耳曼', '馬賽', '摩納哥', '里爾',
  '里昂', '拜仁慕尼黑', '多特蒙德', '勒沃庫森', '法蘭克福', 'RB萊比錫', '斯圖加特', '國際米蘭',
  '尤文圖斯', 'AC米蘭', '拿坡里', '亞特蘭大', '羅馬', '拉齊奧', '本菲卡', '波爾圖', '里斯本競技',
  '阿賈克斯', 'PSV恩荷芬', '飛燕諾', '塞爾提克', '格拉斯哥流浪者', '加拉塔薩雷', '費內巴切',
  '布魯日', '哥本哈根', '薩爾斯堡紅牛', '頓內茨克礦工', '奧林匹亞科斯', '布拉格斯拉維亞',
  '布拉格斯巴達', '聖吉羅斯聯', 'Coventry City', 'Hull City', 'Portsmouth',
]);
const SOCCER_DIAGNOSTIC_PRIVATE = /(?:password|passwd|token|cookie|session|secret|authorization|bearer|account|balance|credit|帳號|账号|帳戶|账户|餘額|余额|額度|额度|登入|登录|密碼|密码|[<>=@\\]|https?:|[A-Za-z0-9_-]{24,})/i;
function soccerDiagnosticText(value) {
  if (typeof value !== 'string' || !value || value.length > 100 || /[\u0000-\u001f\u007f]/.test(value) || SOCCER_DIAGNOSTIC_PRIVATE.test(value)) return '';
  return value.replace(/\s+/g, ' ').trim();
}
function soccerDiagnosticHeading(value, league) {
  const text = soccerDiagnosticText(value), registry = globalThis.Tai888LeagueRegistry;
  if (!text || registry?.identify(text) !== league || !registry.standardMarker(text, league)) return '';
  const marker = text.match(registry.leagues?.[league]?.marker);
  if (!marker || marker.index !== 0) return '';
  const suffix = text.slice(marker[0].length).replace(/(?:全場|全场|上半場|上半场|上半|第[一1]半場|第[一1]半场|FULL[ -]?TIME|FIRST\s+HALF|1ST\s+HALF|\bFT\b|\bHT\b|\b1H\b)/gi, '').replace(/[\d\s()（）:：—–-]/g, '');
  return suffix ? '' : text;
}
function soccerDiagnosticLine(value, league) {
  const text = soccerDiagnosticText(value);
  if (!text) return '';
  if (soccerDiagnosticHeading(text, league)) return text;
  const header = text.replace(/(?:全場|全场|上半場|上半场|上半|第[一1]半場|第[一1]半场|FULL[ -]?TIME|FIRST\s+HALF|1ST\s+HALF|\bFT\b|\bHT\b|\b1H\b)/gi, '').replace(/[\s:：()（）-]/g, '');
  if (['時間', '时间', '主客隊伍', '主客队伍', '隊伍', '队伍', '獨贏', '独赢', '讓球', '让球', '讓分', '让分', '大小', '大小盤', '大小盘', '單雙', '单双'].includes(header)) return text;
  if (/^\d{1,2}[/-]\d{1,2}(?:\s+(?:[01]?\d|2[0-3]):[0-5]\d)?$/.test(text) || /^(?:[01]?\d|2[0-3]):[0-5]\d$/.test(text)) return text;
  if (/^[-－—]$/.test(text) || /^[\d.＋+\/－–—−\-\s平大小單单双主客勝胜和]+$/u.test(text) && /\d/.test(text)) return text;
  const team = globalThis.Tai888SoccerTeams?.resolve(text);
  // Unknown unmarked text is never accepted merely because resolve() can
  // create a fallback identity for any name. A home label is explicit sport
  // evidence only when it still has a short human-readable team-name shape.
  if (team && (SOCCER_DIAGNOSTIC_TEAM_KEYS.has(team.key)
    || /[\[［【(（]\s*主\s*[\]］】)）]/u.test(text) && text.length <= 64 && /^[\p{L}\p{M}\s.'’&\-\[\]［］【】()（）]+$/u.test(text))) return text;
  return '';
}
function soccerDiagnosticCoordinate(value) { return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000 ? Math.round(value * 100) / 100 : null; }
function sanitizeSoccerLayout(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !['EPL', 'UCL'].includes(input.league)) return null;
  const league = input.league, label = soccerDiagnosticHeading(input.label, league);
  if (!label) return null;
  const modules = {}, counts = {}, paths = {}, samples = [];
  for (const name of ['registry', 'table', 'card']) modules[name] = input.modules?.[name] === true;
  for (const name of ['records', 'headers', 'markers', 'physicalGroups', 'geometryGroups']) counts[name] = typeof input.counts?.[name] === 'number' ? integer(input.counts[name], 10000) : 0;
  for (const name of ['physical', 'geometry', 'cards']) {
    const path = input.paths?.[name];
    paths[name] = { tableCount: typeof path?.tableCount === 'number' ? integer(path.tableCount, 1000) : 0,
      sawLeagueMarker: path?.sawLeagueMarker === true,
      issues: [...new Set((Array.isArray(path?.issues) ? path.issues : []).filter(issue => SOCCER_LAYOUT_ISSUES.has(issue)))].slice(0, 8) };
  }
  for (const sample of (Array.isArray(input.samples) ? input.samples : []).slice(0, 8)) {
    if (!['TR', 'DIV', 'LI', 'SPAN', 'TABLE', 'TD', 'TH', 'SECTION'].includes(sample?.tag)) continue;
    const top = soccerDiagnosticCoordinate(sample.top), left = soccerDiagnosticCoordinate(sample.left), right = soccerDiagnosticCoordinate(sample.right);
    if (top === null || left === null || right === null || right <= left) continue;
    const cells = [];
    for (const cell of (Array.isArray(sample.cells) ? sample.cells : []).slice(0, 12)) {
      const cellLeft = soccerDiagnosticCoordinate(cell?.left), cellRight = soccerDiagnosticCoordinate(cell?.right);
      if (cellLeft === null || cellRight === null || cellRight <= cellLeft) continue;
      const lines = (Array.isArray(cell?.lines) ? cell.lines : []).slice(0, 4).map(value => soccerDiagnosticLine(value, league)).filter(Boolean);
      if (lines.length) cells.push({ left: cellLeft, right: cellRight, lines });
    }
    if (cells.length) samples.push({ tag: sample.tag, top, left, right, cells });
  }
  return { league, label, modules, counts, paths, samples };
}
function extensionManifestVersion() {
  try { const version = chrome.runtime.getManifest?.()?.version; return typeof version === 'string' && /^\d+(?:\.\d+){1,3}$/.test(version) ? version : null; }
  catch { return null; }
}
async function request(url, options, timeout = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    const text = await response.text();
    try { return { ok: response.ok, status: response.status, data: JSON.parse(text) }; }
    catch { throw new Error(`主系統回傳格式錯誤（${response.status}）`); }
  } finally { clearTimeout(timer); }
}
async function sha(value) { const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(value))); return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join(''); }
function wait(milliseconds) { return new Promise(resolve => setTimeout(resolve, milliseconds)); }

// A large football or NBA document can still be normalizing live rows after it
// emitted the raw SCAN. Only an in-flight request in that same document
// gets one extra wait window. Raw evidence is never a reply or a quote.
const inFlightFrames = new Map();
function noteBoardScanProgress(sender, evidence) {
  const pending = inFlightFrames.get(sender?.documentId);
  if (pending && sender.tab?.id === pending.tabId && sender.frameId === pending.frameId
    && evidence?.readerVersion === VERSION && ['EPL', 'UCL', 'NBA'].includes(evidence.league)
    && Array.isArray(evidence.captureReasons) && evidence.captureReasons.includes('SCAN')) pending.progress = true;
}
async function messageFrame(tabId, frameId, type, documentId) {
  let timer;
  const pending = { tabId, frameId, progress: false };
  if (documentId && ['TAI888_CAPTURE_BASEBALL_TABLE', 'TAI888_READER_RECOVER'].includes(type)) inFlightFrames.set(documentId, pending);
  try {
    return await Promise.race([
      chrome.tabs.sendMessage(tabId, { type }, documentId ? { documentId } : { frameId }),
      new Promise(resolve => {
        timer = setTimeout(() => {
          if (!pending.progress) return resolve(null);
          timer = setTimeout(() => resolve(null), 8_000);
        }, 8_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (documentId && inFlightFrames.get(documentId) === pending) inFlightFrames.delete(documentId);
  }
}

function frameSourceKind(value) {
  if (!value) return 'unknown';
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port
      && (url.hostname === 'tai888.in' || url.hostname.endsWith('.tai888.in'))) return 'tai888';
    if (['data:', 'blob:', 'filesystem:'].includes(url.protocol)
      || (url.protocol === 'about:' && ['blank', 'srcdoc'].includes(url.pathname))) return 'inherited';
    return 'other';
  } catch { return 'unknown'; }
}

// Use the window that actually opened the popup. Ignore tab hints from
// content scripts, and never send browser identifiers to the server.
function popupTarget(message, sender) {
  const target = message.target;
  if (!target || sender?.id !== chrome.runtime.id
    || sender.url !== chrome.runtime.getURL('popup.html')) return null;
  if (!Number.isInteger(target.id) || target.id < 0 || !Number.isInteger(target.windowId) || target.windowId < 0) return null;
  return { id: target.id, windowId: target.windowId };
}

async function activeInWindow(target) {
  if (!target) return focusedReaderTabId();
  try {
    const [tab] = await chrome.tabs.query({ active: true, windowId: target.windowId });
    return tab?.id;
  } catch { return undefined; }
}

// An external wrapper never becomes a trusted source. Only remember a tab
// explicitly selected via R, and only for the lifetime of its top document.
const embeddedKey = id => 'readerEmbeddedDocument:' + id;
chrome.tabs.onRemoved?.addListener(id => {
  chrome.storage.session?.remove(embeddedKey(id)).catch(() => {});
});

// An already authorised child can observe a football table before the popup
// is opened. Keep a session-only pointer, never its DOM, price, or outer URL.
// Every scan must still re-read that exact live document and parse its quotes.
const soccerChildPrefix = 'readerSoccerChild:';
function rememberSoccerChild(sender, league) {
  if (!chrome.storage.session?.getKeys || !['EPL', 'UCL'].includes(league)
    || sender?.id !== chrome.runtime.id || !Number.isInteger(sender.tab?.id) || sender.tab.id < 0
    || !Number.isInteger(sender.frameId) || sender.frameId <= 0 || !sender.documentId
    || frameSourceKind(sender.tab.url) === 'tai888' || frameSourceKind(sender.url) !== 'tai888'
    || sender.origin !== new URL(sender.url).origin) return;
  const { frameId, documentId } = sender;
  chrome.storage.session.set({ [soccerChildPrefix + documentId]: {
    tabId: sender.tab.id, frameId, documentId,
  } }).catch(() => {});
}

async function appendSoccerChildren(tabs, session, names) {
  if (!names.length) return;
  const stored = await session.get(names).catch(() => ({}));
  for (const key of names) {
    const doc = stored[key];
    if (!doc || key !== soccerChildPrefix + doc.documentId) continue;
    const { tabId, frameId, documentId } = doc;
    const current = await chrome.webNavigation.getFrame({ tabId, frameId }).catch(() => null);
    if (!current || current.documentId !== documentId || current.documentLifecycle !== 'active'
      || frameSourceKind(current.url) !== 'tai888') {
      await session.remove(key).catch(() => {});
      continue;
    }
    if (!tabs.has(tabId)) {
      const active = await chrome.tabs.get(tabId).catch(() => null);
      if (!active) continue;
      tabs.set(tabId, { id: tabId, active: active.active, lastAccessed: active.lastAccessed,
        soccerDocuments: new Set() });
    }
    tabs.get(tabId).soccerDocuments?.add(documentId);
  }
}

async function readerSources(target) {
  const tabs = new Map((await chrome.tabs.query({ url: PATTERNS })).map(tab => [tab.id, tab]));
  const session = chrome.storage.session;
  const selected = new Map();
  let soccerKeys = [];
  if (session?.getKeys) {
    const keys = await session.getKeys().catch(() => []);
    soccerKeys = keys.filter(key => key.startsWith(soccerChildPrefix));
    const names = keys.filter(key => key.startsWith(embeddedKey('')));
    if (names.length) {
      const entries = await session.get(names).catch(() => ({}));
      for (const key of names) {
        const id = Number(key.slice(embeddedKey('').length));
        if (Number.isInteger(id) && entries[key]) selected.set(id, entries[key]);
      }
    }
  }
  if (target) selected.set(target.id, null);
  let reason;
  for (const [id, documentId] of selected) {
    if (tabs.has(id)) continue;
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!documentId && (!tab?.active || tab.windowId !== target?.windowId)) continue;
    const frames = tab && await chrome.webNavigation.getAllFrames({ tabId: id }).catch(() => null);
    const top = frames?.find(frame => frame.frameId === 0);
    if (documentId && top?.documentId !== documentId) {
      if (frames || !tab) await session.remove(embeddedKey(id)).catch(() => {});
      continue;
    }
    if (!top?.documentId) continue;
    const children = frames.filter(frame => frame.frameId > 0 && frame.documentId && frameSourceKind(frame.url) === 'tai888');
    if (!children.length) {
      if (target?.id === id) {
        reason = 'NO_SOURCE';
        if (frameSourceKind(top.url) === 'tai888') reason = 'ACCESS';
        else if (top.url?.startsWith('http://') && safeHost(top.url)) reason = 'HTTP';
      }
      continue;
    }
    tabs.set(id, { id, active: tab.active, lastAccessed: tab.lastAccessed, embeddedDocument: top.documentId });
    if (!documentId && session?.getKeys) {
      await session.set({ [embeddedKey(id)]: top.documentId }).catch(() => {});
    }
  }
  await appendSoccerChildren(tabs, session, soccerKeys);
  return { tabs: [...tabs.values()], reason };
}

// Match only an already permitted top-level page. The foreground observation
// is independent of authority selection, freshness, and upload receipts.
async function focusedReaderTabId() {
  try {
    const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true, url: PATTERNS });
    if (!tabs.length) return null;
    if (tabs.length === 1 && tabs[0].active === true && Number.isInteger(tabs[0].id)
      && frameSourceKind(tabs[0].url) === 'tai888') return tabs[0].id;
  } catch {}
  return undefined;
}

function describeForegroundScan(before, after, tabs, scan, reason) {
  if (before === undefined || after === undefined) return { state: 'UNKNOWN' };
  if (before !== after) return { state: 'CHANGED' };
  if (reason) return { state: 'OUTSIDE', reason };
  if (before === null) return { state: 'OUTSIDE' };
  const index = tabs.findIndex(tab => tab.id === before);
  if (index < 0 || !scan) return { state: 'UNKNOWN' };
  const tab = index + 1; // Per-scan ordinal, never a browser ID.
  if (scan.silentTabIds.includes(before)) return { state: 'NO_REPLY', tab };
  const soccer = {};
  for (const league of ['EPL', 'UCL']) {
    const own = scan.candidates.filter(item => item.tabId === before && item.parsed.league === league);
    const games = own.flatMap(item => item.parsed.games || []);
    const heading = own.length || [...(scan.emptyCaptures || []), ...(scan.sections || []), ...(scan.soccerLayouts || [])]
      .some(item => item.tabId === before && item.league === league);
    if (games.some(game => game.markets?.length)) soccer[league] = 'QUOTES';
    else if (games.length) soccer[league] = 'GAMES';
    else soccer[league] = heading ? 'HEADING' : 'NOT_DETECTED';
  }
  return { state: 'SCANNED', tab, soccer };
}

// A successful message alone is insufficient. Reject partial scans, missing
// normalizers, unknown records and even a heading without a usable market.
function emptySoccerReply(answer) {
  const data = answer?.capture, proof = data?.frameEvidence;
  return answer?.ok === true && data?.readerVersion === VERSION
    && data.version === 'TAI888-MULTI-LEAGUE-CAPTURE-v2.2.0'
    && [data.captures, data.sectionDiagnostics, data.soccerLayouts].every(a => Array.isArray(a) && !a.length)
    && proof?.rowModule === true && proof.tableModule === true && proof.cardModule === true
    && proof.recordCount === 0 && proof.physicalGroups === 0 && proof.geometryGroups === 0;
}

async function collectCandidates(tabs) {
  const candidates = [];
  const silentTabIds = [];
  const documents = new Map();
  const partialTabs = [];
  const sections = [], emptyCaptures = [], soccerLayouts = [];
  const frameScan = { attempted: 0, replied: 0, versionMismatch: 0, noReply: 0, rejected: 0,
    enumerationFailures: 0, processingErrors: 0, details: [],
    noReplyBySource: { tai888: 0, inherited: 0, other: 0, unknown: 0 } };
  for (const [tabIndex, tab] of tabs.entries()) {
    let responded = false;
    let anyAnswer = false, sourceFramesReplied = true;
    let topReplied = false, otherSourceMiss = false, scanFailed = false;
    const silentBlanks = [], outcomes = new Map();
    let emptyShell = false, sawRecords = false, emptyTop = false;
    let topDocumentId;
    const candidateStart = candidates.length;
    const missingChildren = [];
    let frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => {
      scanFailed = true;
      frameScan.enumerationFailures++;
      return [{ frameId: 0 }];
    });
    if (tab.soccerDocuments) {
      frames = (frames || []).filter(frame => frame.frameId > 0 && frame.documentLifecycle === 'active'
        && tab.soccerDocuments.has(frame.documentId) && frameSourceKind(frame.url) === 'tai888');
    } else if (tab.embeddedDocument) {
      const samePage = frames?.some(frame => frame.frameId === 0 && frame.documentId === tab.embeddedDocument);
      frames = samePage ? frames.filter(frame => frame.frameId > 0 && frame.documentId
        && frameSourceKind(frame.url) === 'tai888') : [];
    }
    if (!frames?.length) frameScan.enumerationFailures++;
    for (const [frameIndex, frame] of (frames || []).entries()) {
      const level = frame.frameId === 0 ? 'top' : 'child';
      const sourceKind = frameSourceKind(frame.url);
      const detail = { tab: tabIndex + 1, frame: frameIndex + 1, level, sourceKind, outcome: 'noReply' };
      frameScan.attempted++;
      try {
        const answer = await messageFrame(tab.id, frame.frameId, 'TAI888_CAPTURE_BASEBALL_TABLE', frame.documentId);
        if (answer) {
          anyAnswer = true;
          if (answer.ok !== true) detail.outcome = 'rejected';
          else if (answer.capture?.readerVersion !== VERSION) detail.outcome = 'versionMismatch';
          else {
            detail.outcome = 'replied';
            if (level === 'top' && sourceKind === 'tai888') emptyTop = emptySoccerReply(answer);
            const evidence = answer.capture.frameEvidence;
            if (evidence?.rowModule === true) {
              if (evidence.recordCount > 0) sawRecords = true;
              if (level === 'top' && sourceKind === 'tai888' && evidence.recordCount === 0) {
                emptyShell = true;
                topDocumentId = frame.documentId;
              }
            }
            if (evidence) detail.evidence = {
              rowModule: evidence.rowModule === true, tableModule: evidence.tableModule === true,
              cardModule: evidence.cardModule === true,
              ...(evidence.rowModule === true ? { recordCount: integer(evidence.recordCount),
                physicalGroups: integer(evidence.physicalGroups), geometryGroups: integer(evidence.geometryGroups) } : {}),
            };
          }
        }
        // Legacy content may not have direct pre-normalization storage. Preserve
        // its returned sport cells before version, parse or authority rejection.
        if(answer?.capture?.seenCaptureVersion!=='READER-SEEN-CAPTURE-v1') {
          const raws=Array.isArray(answer?.capture?.captures)?answer.capture.captures:answer?.capture?[answer.capture]:[];
          for(const raw of raws) if(LEAGUES.includes(raw?.league)&&Array.isArray(raw.tables)) {
            const evidence={version:raw.version,league:raw.league,readerVersion:answer.capture.readerVersion,
              sourceHost:raw.sourceHost,pageUrl:raw.pageUrl,observedAt:raw.observedAt,
              ...(raw.pageActivityAt?{pageActivityAt:raw.pageActivityAt}:{}),
              captureReasons:['BEFORE_SELECTION','SOURCE_PARTIAL'],completeCapture:false,
              tables:raw.tables.map(table=>({...(typeof table.sectionTitle==='string'?{sectionTitle:table.sectionTitle}:{}),
                ...(Array.isArray(table.headers)?{headers:table.headers}:{}),
                rows:(table.rows||[]).map(row=>({marketLocked:row.marketLocked===true,
                  cells:(row.cells||[]).map(cell=>({pair:Array.isArray(cell.pair)?cell.pair:[]}))}))}))};
            await getSeenOutbox().enqueue(evidence);
          }
        }
        if (answer?.capture?.readerVersion !== VERSION) continue;
        responded = responded || answer?.ok === true;
        if (answer?.ok === true) for (const input of (Array.isArray(answer.capture.soccerLayouts) ? answer.capture.soccerLayouts : []).slice(0, 2)) {
          const layout = sanitizeSoccerLayout(input);
          if (layout) soccerLayouts.push({ tabId: tab.id, frameId: frame.frameId, ...layout });
        }
        for (const item of (Array.isArray(answer?.capture?.sectionDiagnostics) ? answer.capture.sectionDiagnostics : []).slice(0, 24)) {
          if (!LEAGUES.includes(item?.league) || typeof item.label !== 'string' || !/^(?:聯盟|联盟)\s*[:：]?/.test(item.label)
            || item.label.length > 100 || /[<>\u0000-\u001f]/.test(item.label)) continue;
          sections.push({ tabId: tab.id, frameId: frame.frameId, league: item.league, label: item.label, accepted: item.accepted === true });
        }
        const rawCaptures = Array.isArray(answer?.capture?.captures) ? answer.capture.captures : answer?.capture ? [answer.capture] : [];
        for (const rawCapture of rawCaptures) {
          if (tab.soccerDocuments && !['EPL', 'UCL'].includes(rawCapture?.league)) continue;
          const capture = sanitizeCapture(rawCapture);
          if (answer?.ok && capture.league && !capture.tables.length) emptyCaptures.push({ tabId: tab.id, frameId: frame.frameId, league: capture.league, diagnostics: capture.diagnostics });
          if (answer?.ok && capture.league && capture.tables.length) candidates.push({ tabId: tab.id, frameId: frame.frameId, active: Boolean(tab.active), lastAccessed: Number(tab.lastAccessed || 0), capture, parsed: parseTai888Capture(capture, new Date()) });
        }
      } catch {
        if (detail.outcome !== 'noReply') { frameScan.processingErrors++; scanFailed = true; }
      } finally {
        if (level === 'top' && sourceKind === 'tai888' && detail.outcome === 'replied') topReplied = true;
        if (['tai888', 'inherited'].includes(sourceKind) && detail.outcome !== 'replied') {
          sourceFramesReplied = false;
          if (level === 'child' && frame.url === 'about:blank' && frame.documentId && detail.outcome === 'noReply')
            silentBlanks.push(frame.documentId);
          else otherSourceMiss = true;
        }
        frameScan[detail.outcome]++;
        if (detail.outcome === 'noReply') {
          frameScan.noReplyBySource[sourceKind]++;
          if (level === 'child' && sourceKind === 'tai888') missingChildren.push(frame);
        }
        outcomes.set(frame.frameId, detail.outcome);
        // Save space for real source documents when tracking frames fill
        // the diagnostic budget. Never export document IDs or frame URLs.
        if (frameScan.details.length < 24) frameScan.details.push(detail);
        else if (sourceKind === 'tai888' || sourceKind === 'inherited') {
          const index = frameScan.details.findLastIndex(row => row.sourceKind === 'other');
          if (index >= 0) frameScan.details.splice(index, 1, detail);
        }
      }
    }
    documents.set(tab.id, { frames, outcomes, anyAnswer, sourceFramesReplied, topReplied, otherSourceMiss, emptyTop,
      silentBlanks, scanFailed: scanFailed || !frames?.length });
    if (!responded) silentTabIds.push(tab.id);
    if (emptyShell && !sawRecords && candidates.length === candidateStart && missingChildren.length
      && frameSourceKind(tab.url) === 'tai888') partialTabs.push({ tabId: tab.id, topDocumentId, missingChildren });
  }
  frameScan.soccer = {};
  for (const league of ['EPL', 'UCL']) {
    const layouts = soccerLayouts.filter(layout => layout.league === league);
    const observed = sections.filter(section => section.league === league);
    frameScan.soccer[league] = { acceptedHeadings: observed.filter(section => section.accepted).length,
      rejectedHeadings: observed.filter(section => !section.accepted).length, layouts: layouts.length };
    for (const name of ['physical', 'geometry', 'cards']) {
      const paths = layouts.map(layout => layout.paths[name]);
      frameScan.soccer[league][name] = { markers: paths.filter(path => path.sawLeagueMarker).length,
        tables: paths.reduce((sum, path) => sum + path.tableCount, 0),
        issues: [...new Set(paths.flatMap(path => path.issues))] };
    }
  }
  return { candidates, silentTabIds, partialTabs, documents, sections, emptyCaptures, soccerLayouts, frameScan };
}

function diagnosticTableText(value, league) {
  const text = soccerDiagnosticText(value);
  if (!text) return '';
  if (soccerDiagnosticHeading(text, league)) return text;
  const header = text.replace(/(?:全場|全场|上半場|上半场|上半|前\s*(?:5|五)|FULL[ -]?TIME|FIRST\s+HALF|1ST\s+HALF|\bFT\b|\bHT\b|\b1H\b)/gi, '').replace(/[\s:：()（）-]/g, '');
  if (!header && /(?:全場|全场|上半|前\s*(?:5|五)|FULL[ -]?TIME|FIRST\s+HALF|1ST\s+HALF|\bFT\b|\bHT\b|\b1H\b)/i.test(text)) return text;
  return ['時間', '时间', '開賽', '开赛', '開賽時間', '开赛时间', '主客隊伍', '主客队伍', '隊伍', '队伍', '獨贏', '独赢', '讓球', '让球', '讓分', '让分', '大小', '大小盤', '大小盘', '單雙', '单双'].includes(header) ? text : '';
}
function diagnosticCellText(value, league) {
  const text = soccerDiagnosticText(value);
  if (!text) return '';
  if (['EPL', 'UCL'].includes(league)) return /^(?:主[勝胜]|客[勝胜]|和|大|小)\s*[-－—]$/.test(text) ? text : soccerDiagnosticLine(value, league);
  if (/^[A-Z][A-Z0-9]{1,11}\s*-\s*[\p{L}\p{M}\d\s.'’&\-\[\]［］【】()（）]+$/u.test(text)) return text;
  return /^(?:\d{1,2}[/-]\d{1,2}|(?:[01]?\d|2[0-3]):[0-5]\d)$/.test(text)
    || /^[-－—]$/.test(text) || /^[\d.＋+\/－–—−\-\s平大小單单双主客勝胜和]+$/u.test(text) && /\d/.test(text) ? text : '';
}
function diagnosticTables(capture) {
  let replayComplete = true;
  const text = (value, clean) => {
    const result = clean(value);
    if (String(value ?? '') !== result) replayComplete = false;
    return result;
  };
  const source = Array.isArray(capture.tables) ? capture.tables : [];
  if (source.length > 12) replayComplete = false;
  const tables = source.slice(0, 12).map(table => {
    const headers = Array.isArray(table.headers) ? table.headers : [];
    const rows = Array.isArray(table.rows) ? table.rows : [];
    if (headers.length > 12 || rows.length > 100) replayComplete = false;
    return {
      ...(typeof table.sectionTitle === 'string' ? { sectionTitle: text(table.sectionTitle, value => diagnosticTableText(value, capture.league)) } : {}),
      headers: headers.slice(0, 12).map(value => text(value, value => diagnosticTableText(value, capture.league))),
      ...(table.periodEvidenceTruncated === true ? { periodEvidenceTruncated: true } : {}),
      rows: rows.slice(0, 100).map(row => {
        const cells = Array.isArray(row.cells) ? row.cells : [];
        if (cells.length > 12 || row.text || row.teamEvidence || row.marketEvidence) replayComplete = false;
        return { marketLocked: row.marketLocked === true, cells: cells.slice(0, 12).map(cell => {
          const pair = Array.isArray(cell.pair) ? cell.pair : [];
          if (pair.length > 3 || !Array.isArray(cell.pair)) replayComplete = false;
          return { pair: pair.slice(0, 3).map(value => text(value, value => diagnosticCellText(value, capture.league))) };
        }) };
      }),
    };
  });
  return { tables, replayComplete };
}
// This is the same cross-source decision used before a sync, not a claim that
// any upload succeeded. Never serialize selector candidates or raw page data.
function diagnosticAuthority(candidates, now) {
  const authority = {};
  for (const league of LEAGUES) {
    const own = candidates.filter(candidate => candidate.parsed.league === league);
    if (!own.length) continue;
    const selection = ['EPL', 'UCL'].includes(league)
      ? selectAuthoritativeSoccerBoards(own, { now, league })
      : selectAuthoritativeBoard(own, { now, league, dateScoped: true });
    const browserId = value => Number.isInteger(value) && value >= 0 ? value : null;
    const boardDate = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : null;
    const period = value => ['FT', 'HT', 'UNKNOWN'].includes(value) ? value : null;
    const scope = row => ({ boardDate: boardDate(row.boardDate), period: period(row.period),
      authorityTabId: browserId(row.authorityTabId) });
    authority[league] = { ok: selection.ok === true, error: selection.error || '',
      boardDate: boardDate(selection.boardDate), period: period(selection.period),
      authorityTabId: browserId(selection.authorityTabId),
      conflictingTabIds: (selection.conflictingTabIds || []).slice(0, 40).map(browserId).filter(value => value !== null),
      conflictingFrameIds: (selection.conflictingFrameIds || []).slice(0, 40).map(browserId).filter(value => value !== null),
      scopes: (selection.scopeSelections || selection.selections || []).slice(0, 120).map(scope),
    };
  }
  return authority;
}
async function readerDiagnostics(target) {
  const focusedBefore = await activeInWindow(target);
  const { tabs, reason } = await readerSources(target);
  const scan = await collectCandidates(tabs);
  const foreground = describeForegroundScan(focusedBefore, await activeInWindow(target), tabs, scan, reason);
  const now = Date.now();
  const boards = scan.candidates.map(candidate => {
    const selection = selectAuthoritativeBoard([candidate], { now, league: candidate.parsed.league });
    const tableEvidence = diagnosticTables(candidate.capture);
    const pageLeagueLabel = diagnosticTableText(candidate.capture.pageLeagueLabel, candidate.parsed.league);
    if (['NHL', 'EPL', 'UCL'].includes(candidate.parsed.league)
      && String(candidate.capture.pageLeagueLabel || '') !== pageLeagueLabel) tableEvidence.replayComplete = false;
    return {
      tabId: candidate.tabId, frameId: candidate.frameId, league: candidate.parsed.league,
      active: candidate.active === true, lastAccessed: integer(candidate.lastAccessed, Number.MAX_SAFE_INTEGER),
      captureVersion: candidate.capture.version, sourceHost: candidate.capture.sourceHost,
      observedAt: candidate.capture.observedAt,
      ...(['NHL', 'EPL', 'UCL'].includes(candidate.parsed.league)
        ? { pageLeagueLabel } : {}),
      error: selection.error || '', issues: selection.assessed.flatMap(row => row.issues || []),
      diagnostics: candidate.capture.diagnostics,
      ...tableEvidence,
    };
  });
  return { ok: true, report: { readerVersion: VERSION, extensionManifestVersion: extensionManifestVersion(), createdAt: new Date(now).toISOString(), foreground, silentTabIds: scan.silentTabIds, frameScan: scan.frameScan, sections: scan.sections, emptyCaptures: scan.emptyCaptures, soccerLayouts: scan.soccerLayouts, boards, authority: diagnosticAuthority(scan.candidates, now) } };
}

async function recoverTabs(tabs, tabIds, { force = false, partialTabs = [] } = {}) {
  const targets = new Set(tabIds);
  let requested = false;
  for (const tab of tabs) {
    if (tab.embeddedDocument || tab.soccerDocuments) continue;
    const partial = partialTabs.find(item => item.tabId === tab.id);
    if (!targets.has(tab.id) && !partial) continue;
    const last = Number(recoveryCooldownByTab.get(tab.id) || 0);
    if ((!force || partial) && Date.now() - last < RECOVERY_COOLDOWN_MS) continue;
    recoveryCooldownByTab.set(tab.id, Date.now());
    if (partial) {
      const replies = await Promise.all(partial.missingChildren.filter(frame => frame.documentId).map(frame =>
        messageFrame(tab.id, frame.frameId, 'TAI888_READER_RECOVER', frame.documentId).catch(() => null)));
      requested ||= replies.some(answer => answer?.ok && answer.capture?.readerVersion === VERSION);
      continue;
    }
    const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id }).catch(() => [{ frameId: 0 }]);
    for (const frame of frames || []) try {
      // A large board can report SCAN progress before the full capture.
      // Bind the retry to the enumerated document just like the initial read.
      const answer = await messageFrame(tab.id, frame.frameId, 'TAI888_READER_RECOVER', frame.documentId);
      requested ||= answer?.ok === true && answer.capture?.readerVersion === VERSION;
    } catch {}
  }
  if (requested) await wait(1600);
  return requested;
}

// The extension can repair its own background source only after that exact
// document produced a verified NBA upload. A silent tab count has no league.
const NBA_DOCUMENT_RECEIPT = 'nbaDocumentRecoveryV1';
const NBA_REJECTED_DOCUMENT = 'nbaRejectedDocumentV1';
const NBA_DOCUMENT_MAX_AGE = 30 * 60_000;

async function readerDocumentKey(tab, frames, boardFrameId) {
  if (!tab || frameSourceKind(tab.url) !== 'tai888' || !Array.isArray(frames) || !frames.length
    || !frames.every(frame => Number.isInteger(frame.frameId) && frame.documentId && frame.url)
    || !frames.some(frame => frame.frameId === 0 && frameSourceKind(frame.url) === 'tai888')
    || !frames.some(frame => frame.frameId === boardFrameId && frameSourceKind(frame.url) === 'tai888')) return null;
  // Raw frame URLs (including private query strings) never enter storage or
  // diagnostics. A new document, SPA URL or changed frame tree breaks the link.
  const identity = frames.map(frame => [frame.frameId, frame.parentFrameId, frame.documentId, frame.url])
    .sort((a, b) => a[0] - b[0]);
  return sha(JSON.stringify([tab.id, tab.url, boardFrameId, identity]));
}

function onlyNbaInTab(scan, tabId) {
  return ![...scan.candidates, ...scan.sections, ...scan.emptyCaptures, ...scan.soccerLayouts]
    .some(item => item.tabId === tabId && (item.parsed?.league || item.league) !== 'NBA');
}

// Only an explicit repair may use a rejection. It is never a save receipt
// and cannot authorize a background reload or advance the source clock.
async function rememberRejectedNbaSource(tabs, scan, sources, payload) {
  const store = chrome.storage.session;
  const source = sources.find(item => item.sourcePayload.boardDate === payload.boardDate);
  if (!store || !source) return;
  const { tabId, frameId } = source.selected.candidate;
  const document = scan.documents.get(tabId);
  if (!document?.sourceFramesReplied || !onlyNbaInTab(scan, tabId)) return;
  const key = await readerDocumentKey(tabs.find(tab => tab.id === tabId), document.frames, frameId);
  if (key) await store.set({ [NBA_REJECTED_DOCUMENT]: {
    tabId, frameId, key, boardDate: payload.boardDate, sourceTime: payload.nbaSourceUpdatedAt,
  } });
}

// A reload changes document identity. The old receipt can never authenticate
// the replacement or its prices. Track only the actual navigation initiated
// here, with a short-lived, one-use retry for a still-silent background tab.
const NBA_RELOAD_WATCH = 'nbaReloadWatchV1';
const NBA_WATCH_LIMIT = 4 * 60_000;
async function planNbaCheck(when) {
  if (!Number.isFinite(when) || when <= Date.now() || !chrome.alarms?.get) return;
  const existing = await chrome.alarms.get(NBA_CHECK_ALARM);
  if (!existing || existing.scheduledTime > when) await chrome.alarms.create(NBA_CHECK_ALARM, { when });
}

async function watchNbaReload(tab, frameId, at) {
  const store = chrome.storage.session;
  const canTrack = chrome.webNavigation?.onCommitted && chrome.tabs.onActivated;
  if (!canTrack || frameId !== 0) return;
  await store.set({ [NBA_RELOAD_WATCH]: {
    tabId: tab.id, urlHash: await sha(tab.url), at, background: tab.active === false,
    lastAccessed: tab.lastAccessed ?? null, retryAt: null,
  } });
}

// Never persist the address. Ignore a new URL, redirect, user navigation,
// tab switch, same-document navigation, or any subsequent replacement.
let nbaWatchChanges = Promise.resolve();
function updateNbaWatch(event, commit = false) {
  if (event.frameId != null && event.frameId !== 0) return;
  nbaWatchChanges = nbaWatchChanges.then(async () => {
    const store = chrome.storage.session;
    if (!store) return;
    const saved = (await store.get(NBA_RELOAD_WATCH))[NBA_RELOAD_WATCH];
    if (!saved || saved.tabId !== event.tabId || event.timeStamp < saved.at) return;
    if (commit && !saved.documentHash && !saved.retryAt && event.documentId && event.transitionType === 'reload'
      && !event.transitionQualifiers?.length && frameSourceKind(event.url) === 'tai888'
      && event.timeStamp >= saved.at && event.timeStamp <= saved.at + 60_000
      && await sha(event.url) === saved.urlHash) {
      await store.set({ [NBA_RELOAD_WATCH]: { ...saved, documentHash: await sha(event.documentId) } });
      return;
    }
    if (!saved.retryAt || !commit) await store.remove(NBA_RELOAD_WATCH);
  }).catch(() => {});
  return nbaWatchChanges;
}
chrome.webNavigation?.onCommitted?.addListener(e => updateNbaWatch(e, true));
chrome.webNavigation?.onHistoryStateUpdated?.addListener(e => updateNbaWatch(e));
chrome.webNavigation?.onReferenceFragmentUpdated?.addListener(e => updateNbaWatch(e));
chrome.tabs.onActivated?.addListener(e => updateNbaWatch(e));
chrome.tabs.onRemoved?.addListener(tabId => updateNbaWatch({tabId}));

async function pendingNbaRecovery(tabs, scan, now) {
  const store = chrome.storage.session;
  await nbaWatchChanges;
  const watch = (await store.get(NBA_RELOAD_WATCH))[NBA_RELOAD_WATCH];
  if (!watch) return;
  const tab = tabs.find(t => t.id === watch.tabId);
  const doc = scan.documents?.get(watch.tabId);
  const miss = doc?.outcomes?.get(0);
  const sameTab = async t => t?.id === watch.tabId && frameSourceKind(t.url) === 'tai888'
    && !t.pendingUrl && !t.discarded && !t.frozen && await sha(t.url) === watch.urlHash;
  const clear = async status => { await store.remove(NBA_RELOAD_WATCH); return status; };
  // A scan can overlap our own pending navigation, before Chrome publishes
  // the new document. Keep the watch briefly, but grant no reload authority.
  if (tab?.status === 'loading' && now >= watch.at && now - watch.at < 60_000
    && !tab.discarded && !tab.frozen && await sha(tab.url) === watch.urlHash
    && (!tab.pendingUrl || await sha(tab.pendingUrl) === watch.urlHash)) return 'RELOAD_PENDING';
  if (now < watch.at || now - watch.at > NBA_WATCH_LIMIT || !tab || !doc || tab.embeddedDocument
    || tab.soccerDocuments || !await sameTab(tab) || !onlyNbaInTab(scan, tab.id)) return clear('SOURCE_CHANGED');
  if (scan.candidates.some(row => row.parsed.league === 'NBA')) return;
  if (miss === 'versionMismatch' || miss === 'rejected')
    return clear(miss === 'versionMismatch' ? 'VERSION_MISMATCH' : 'REJECTED');
  if (watch.retryAt) return now - watch.retryAt < RECOVERY_COOLDOWN_MS ? 'RELOAD_PENDING' : 'RETRY_EXHAUSTED';
  if (miss === 'replied') return clear('UNCONFIRMED');
  // During normal loading and for two distinct scans, wait for the content
  // listener. Missing a response never supplies a price or an idle signal.
  if (doc.scanFailed || miss !== 'noReply' || tab.status !== 'complete') return 'RELOAD_PENDING';
  if (!watch.documentHash) return now - watch.at < 60_000 ? 'RELOAD_PENDING' : clear('UNCONFIRMED');
  const bound = async frames => {
    const top = frames?.find(f => f.frameId === 0);
    return top?.documentId && top.url === tab.url && (!top.documentLifecycle || top.documentLifecycle === 'active')
      && await sha(top.documentId) === watch.documentHash
      && frames.every(f => f.frameId === 0 || frameSourceKind(f.url) === 'other');
  };
  if (!await bound(doc.frames) || doc.anyAnswer || scan.sections.some(x=>x.tabId===tab.id)
    || scan.emptyCaptures.some(x=>x.tabId===tab.id)) return clear('UNCONFIRMED');
  const unattended = t => watch.background && t.active === false && t.status === 'complete'
    && (t.lastAccessed ?? null) === watch.lastAccessed;
  if (!unattended(tab)) return clear('PROTECTED');
  if (watch.firstMiss == null) {
    await store.set({ [NBA_RELOAD_WATCH]: { ...watch, firstMiss: now } });
    await planNbaCheck(now + RECOVERY_COOLDOWN_MS).catch(() => {});
    return 'RELOAD_PENDING';
  }
  if (now - watch.firstMiss < RECOVERY_COOLDOWN_MS) return 'RELOAD_PENDING';
  // An unavailable listener may have come back since the scan. Prefer a
  // normal capture then. No second reload of a responding, selected or
  // newly navigated document, even if a previous read timed out.
  const top = doc.frames.find(f => f.frameId === 0);
  const pong = await messageFrame(tab.id, 0, 'TAI888_READER_PING', top.documentId).catch(() => null);
  if (pong) {
    scheduleBoardRead('frame-ready', null);
    return clear('WAITING');
  }
  await nbaWatchChanges;
  const active = (await store.get(NBA_RELOAD_WATCH))[NBA_RELOAD_WATCH];
  if (active?.at !== watch.at || active?.documentHash !== watch.documentHash || active.retryAt) return 'SOURCE_CHANGED';
  await store.set({ [NBA_RELOAD_WATCH]: { ...watch, retryAt: now } });
  const liveFrames = await chrome.webNavigation.getAllFrames({tabId:tab.id});
  const liveTab = await chrome.tabs.get(tab.id);
  if (!await sameTab(liveTab) || !unattended(liveTab) || !await bound(liveFrames)
    || (await chrome.storage.local.get('autoEnabled')).autoEnabled === false) return clear('PROTECTED');
  await chrome.tabs.reload(tab.id, {bypassCache:true});
  await planNbaCheck(Date.now()+30_000).catch(()=>{});
  return 'RETRY_REQUESTED';
}

function quietNbaBlanks(doc, frameId) {
  return frameId === 0 && doc?.topReplied && !doc.otherSourceMiss
    && doc.silentBlanks.length > 0 && doc.frames.every(f => f.frameId === 0
      || (f.url === 'about:blank' && doc.silentBlanks.includes(f.documentId)));
}

async function rememberNbaDocument(tabs, scan, sources, now = Date.now()) {
  const store = chrome.storage.session;
  if (!store || !sources.length) return;
  const { tabId, frameId } = sources[0].selected.candidate;
  const complete = scan.documents?.get(tabId);
  const blanks = quietNbaBlanks(complete, frameId);
  if ((!complete?.sourceFramesReplied && !blanks) || complete.scanFailed || !onlyNbaInTab(scan, tabId)
    || !sources.every(({ selected }) => selected.candidate.tabId === tabId && selected.candidate.frameId === frameId)) return;
  const key = await readerDocumentKey(tabs.find(tab => tab.id === tabId), complete.frames, frameId);
  if (!key) return;
  const old = (await store.get(NBA_DOCUMENT_RECEIPT))[NBA_DOCUMENT_RECEIPT];
  await store.set({ [NBA_DOCUMENT_RECEIPT]: { tabId, frameId, key, confirmedAt: now, firstMiss: null,
    blanks, attemptedAt: old?.key === key ? old.attemptedAt : null } });
  await store.remove(NBA_RELOAD_WATCH);
}

// Only an otherwise valid NBA document with expired quote evidence qualifies.
// Never try to fix a conflict, parsing error, mixed tab or an active user by reload.
function staleNbaDocument(scan, saved, now) {
  const sources = scan.candidates.filter(row => row.parsed?.league === 'NBA');
  if (!sources.length || !sources.every(row => row.tabId === saved.tabId && row.frameId === saved.frameId
    && row.capture.nbaSourceUpdatedAt)) return false;
  const result = selectAuthoritativeBoard(sources, { league: 'NBA', now });
  return !result.ok && result.assessed?.length > 0 && result.assessed.every(row =>
    row.issues.length === 1 && row.issues[0] === 'stale-nba-source-update');
}

// A selected tab can be an idle display. Every document must independently
// confirm inactivity; silence, an unrelated frame or old content code veto it.
async function unattendedNbaTab(tab, frames, early = false, blanks = false) {
  if (blanks) frames = frames.filter(f => f.frameId === 0);
  if (!frames.length || frames.some(frame => !frame.documentId ||
    !['tai888', 'inherited'].includes(frameSourceKind(frame.url)))) return false;
  const replies = await Promise.all(frames.map(frame =>
    messageFrame(tab.id, frame.frameId, 'TAI888_NBA_IDLE_CHECK', frame.documentId).catch(() => null)));
  return replies.every(reply => reply?.ok === true && reply.readerVersion === VERSION
    && (!blanks || reply.noVisibleChild === true)
    && (early ? reply.canRenewBackground === true : reply.unattended === true));
}

async function repairSilentNbaDocument(tabs, scan, now = Date.now(), early = false) {
  const store = chrome.storage.session;
  if (!store) return 'NO_RECEIPT';
  const saved = (await store.get(NBA_DOCUMENT_RECEIPT))[NBA_DOCUMENT_RECEIPT];
  if (!saved) return !early && await pendingNbaRecovery(tabs, scan, now) || 'NO_RECEIPT';
  const tab = tabs.find(item => item.id === saved.tabId), document = scan.documents?.get(saved.tabId);
  if (tab && (!document || document.scanFailed)) return 'UNCONFIRMED';
  const key = await readerDocumentKey(tab, document?.frames, saved.frameId);
  if (!key || key !== saved.key || now < saved.confirmedAt || now - saved.confirmedAt > NBA_DOCUMENT_MAX_AGE
    || !onlyNbaInTab(scan, saved.tabId)) {
    await store.remove(NBA_DOCUMENT_RECEIPT);
    return !early && await pendingNbaRecovery(tabs, scan, now) || 'SOURCE_CHANGED';
  }
  if (saved.attemptedAt != null) return 'ATTEMPTED';
  // A responsive menu says nothing about the price frame. Distinguish no
  // reply from an answer which explicitly no longer contains this market.
  const answers = document.frames.filter(f=>['tai888','inherited'].includes(frameSourceKind(f.url)))
    .map(f=>document.outcomes?.get(f.frameId));
  if (answers.includes('versionMismatch') || answers.includes('rejected')) {
    await store.remove(NBA_DOCUMENT_RECEIPT);
    return answers.includes('versionMismatch') ? 'VERSION_MISMATCH' : 'REJECTED';
  }
  const silent = document.outcomes?.get(saved.frameId) === 'noReply';
  if (!silent && !scan.candidates.some(item=>item.tabId === saved.tabId
    && item.frameId === saved.frameId && item.parsed.league === 'NBA')) {
    await store.remove(NBA_DOCUMENT_RECEIPT);
    return 'SOURCE_CHANGED';
  }
  const blanks = saved.blanks && quietNbaBlanks(document, saved.frameId);
  const responsive = document.sourceFramesReplied || blanks;
  if (early) {
    if (tab.active !== false || !responsive) return 'NOT_ELIGIBLE';
    const candidates = scan.candidates.filter(item => item.parsed?.league === 'NBA');
    if (!candidates.length || candidates.some(row => row.tabId !== saved.tabId || row.frameId !== saved.frameId))
      return 'NOT_ELIGIBLE';
    const check = selectAuthoritativeBoard(candidates, { league: 'NBA', now });
    if (!check.ok || !check.assessed?.length || !check.assessed.every(row => row.ok
      && row.pageActivityTime + NBA_SOURCE_TTL_MS <= now + NBA_RELOAD_LEAD_MS)) return 'NOT_ELIGIBLE';
  }
  const stale = responsive && staleNbaDocument(scan, saved, now);
  const selected = tab.active === true && (stale || silent);
  if ((tab.active !== false && !selected) || tab.status !== 'complete' || tab.discarded || tab.frozen || tab.pendingUrl
    || (!early && !stale && (!silent || scan.candidates.some(item => item.parsed.league === 'NBA')
      || scan.sections.some(row=>row.tabId===tab.id) || scan.emptyCaptures.some(row=>row.tabId===tab.id)))) {
    if (saved.firstMiss != null) await store.set({ [NBA_DOCUMENT_RECEIPT]: { ...saved, firstMiss: null } });
    return 'NOT_ELIGIBLE';
  }
  if (!early && !stale && saved.firstMiss == null) {
    await store.set({ [NBA_DOCUMENT_RECEIPT]: { ...saved, firstMiss: now } });
    await planNbaCheck(now + RECOVERY_COOLDOWN_MS).catch(()=>{});
    return 'WAITING';
  }
  if (!early && !stale && now - saved.firstMiss < RECOVERY_COOLDOWN_MS) return 'WAITING';
  if ((selected || early || blanks || saved.blanks)
    && !await unattendedNbaTab(tab, document.frames, early, blanks)) return 'PROTECTED';
  const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
  if (await readerDocumentKey(tab, frames, saved.frameId) !== key) return 'SOURCE_CHANGED';
  const current = await chrome.tabs.get(tab.id);
  if (current.id !== tab.id || current.url !== tab.url || current.active !== tab.active
    || current.discarded || current.status !== 'complete' || current.pendingUrl) return 'SOURCE_CHANGED';
  if ((await chrome.storage.local.get('autoEnabled')).autoEnabled === false) return 'PROTECTED';
  await store.set({ [NBA_DOCUMENT_RECEIPT]: { ...saved, attemptedAt: now } });
  await watchNbaReload(tab, saved.frameId, now);
  const finalTab = await chrome.tabs.get(tab.id);
  if (finalTab.url !== tab.url || finalTab.active !== tab.active || finalTab.status !== 'complete'
    || finalTab.pendingUrl || finalTab.discarded || finalTab.frozen
    || await readerDocumentKey(finalTab, await chrome.webNavigation.getAllFrames({tabId:tab.id}), saved.frameId) !== key) {
    await store.remove(NBA_RELOAD_WATCH);
    return 'SOURCE_CHANGED';
  }
  try { await chrome.tabs.reload(tab.id, { bypassCache: true }); }
  catch { await store.remove(NBA_RELOAD_WATCH); return 'FAILED'; }
  await planNbaCheck(Date.now()+30_000).catch(()=>{});
  return 'REQUESTED';
}

// Only a standalone, top-level football document may renew itself. Blank
// tracking frames often cannot answer. They must already have been silent at
// the verified save, and the top document must still veto any visible child.
function standaloneSoccerPage(tab, scan) {
  const doc = scan.documents?.get(tab.id);
  if (!doc?.topReplied || doc.scanFailed || doc.otherSourceMiss || !doc.frames?.length
    || tab.status !== 'complete' || tab.discarded || tab.frozen || tab.pendingUrl || tab.soccerDocuments || tab.embeddedDocument
    || typeof tab.active !== 'boolean' || frameSourceKind(tab.url) !== 'tai888') return false;
  if (doc.frames.some(frame => !frame.documentId || frame.documentLifecycle && frame.documentLifecycle !== 'active'
    || frame.frameId !== 0 && frameSourceKind(frame.url) !== 'other' && frame.url !== 'about:blank')) return false;
  if (scan.emptyCaptures.some(item => item.tabId === tab.id)) return false;
  return ![...scan.candidates, ...scan.sections, ...scan.soccerLayouts].some(item =>
    item.tabId === tab.id && (item.frameId !== 0 || !['EPL','UCL'].includes(item.parsed?.league || item.league)));
}

// The ordinary heartbeat can arrive almost a minute past the first safe
// check. Wake once at the earliest confirmed board's due time. Chrome's
// selected tab may also be an unattended display in a separate window.
// An alarm only asks for a scan. All document, idle and receipt checks run
// again, even if the browser slept or the user has since switched tabs.
async function planSoccerCheck(when) {
  if (!Number.isFinite(when) || when <= Date.now() || !chrome.alarms?.get) return;
  const existing = await chrome.alarms.get(SOCCER_CHECK_ALARM);
  if (!existing || existing.scheduledTime > when)
    await chrome.alarms.create(SOCCER_CHECK_ALARM, { when });
}

// The last valid football page may go completely silent. Do not infer its
// league from the other tabs or from the count of missing replies. Store a
// short-lived grant for that particular background document, never its URL,
// prices, fixture names or an authority to submit data.
const SOCCER_WATCH = 'soccerTabWatchV1:';
const SOCCER_WATCH_MS = 4 * 60_000;
const soccerTrackingEnabled = () => !!(chrome.webNavigation?.onCommitted?.addListener && chrome.tabs.onActivated?.addListener);
let soccerWatchEvents = Promise.resolve();

function updateSoccerWatch(event, commit = false) {
  if (event.frameId != null && event.frameId !== 0) return;
  soccerWatchEvents = soccerWatchEvents.then(async () => {
    const store = chrome.storage.session;
    if (!store) return;
    const name = SOCCER_WATCH + event.tabId;
    const old = (await store.get(name))[name];
    if (!old || event.timeStamp < old.at) return;
    // Only the very next same-address reload can be our replacement.
    if (commit && old.phase === 'loading' && event.transitionType === 'reload'
      && !event.transitionQualifiers?.length && event.documentId && event.timeStamp >= old.at
      && event.timeStamp <= old.at + 60_000 && frameSourceKind(event.url) === 'tai888'
      && await sha(event.url) === old.urlHash && await sha(event.documentId) !== old.documentKey) {
      await store.set({ [name]: { ...old, phase: 'replacement', documentKey: await sha(event.documentId) } });
    } else if (!commit || old.phase !== 'spent') await store.remove(name);
  }).catch(() => {});
  return soccerWatchEvents;
}
chrome.webNavigation?.onCommitted?.addListener(e => updateSoccerWatch(e, true));
chrome.webNavigation?.onHistoryStateUpdated?.addListener(e => updateSoccerWatch(e));
chrome.webNavigation?.onReferenceFragmentUpdated?.addListener(e => updateSoccerWatch(e));
chrome.tabs.onActivated?.addListener(e => updateSoccerWatch(e));
chrome.tabs.onRemoved?.addListener(tabId => updateSoccerWatch({tabId}));
chrome.tabs.onDetached?.addListener(tabId => updateSoccerWatch({tabId}));

async function setSoccerWatch(tab, saved, leagues, phase, now) {
  if (!soccerTrackingEnabled() || tab.active !== false) return;
  const name = SOCCER_WATCH + tab.id;
  await chrome.storage.session.set({ [name]: { phase, at: now, leagues, key: saved.key,
    documentKey: saved.documentKey, scope: saved.scope, windowId: tab.windowId,
    lastAccessed: tab.lastAccessed, urlHash: await sha(tab.url) } });
}

async function requestSoccerReload(tab, saved, leagues, emptyGuard = null) {
  const name = SOCCER_WATCH + tab.id;
  const store = chrome.storage.session;
  const now = Date.now();
  const veto = async () => {
    await store.remove(name);
    await store.set({ ['soccerDocumentRecoveryV1:' + tab.id]: saved });
    return 'PROTECTED';
  };
  try {
    // A replying but empty page has no authority to reload its replacement.
    // Keep the original watch until the final idle and navigation veto.
    if (!emptyGuard) await setSoccerWatch(tab, saved, leagues, 'loading', now);
    else if (!await emptyGuard()) return await veto();
    const frames = await chrome.webNavigation.getAllFrames({tabId:tab.id});
    if (await readerDocumentKey(tab, frames, 0) !== saved.key
      || (await chrome.storage.local.get('autoEnabled')).autoEnabled === false) return await veto();
    if (emptyGuard) await store.remove(name);
    const current = await chrome.tabs.get(tab.id);
    if (!sameSoccerTab(tab, current)) return await veto();
    await chrome.tabs.reload(tab.id, { bypassCache: true });
  } catch {
    await store.remove(name);
    return 'FAILED';
  }
  if (soccerTrackingEnabled() && !tab.active) await planSoccerCheck(Date.now()+30_000).catch(()=>{});
  return 'REQUESTED';
}

function sameSoccerTab(tab, current) {
  return current?.id === tab.id && current.url === tab.url && current.active === tab.active
    && current.windowId === tab.windowId && current.lastAccessed === tab.lastAccessed
    && current.status === 'complete' && !current.discarded && !current.frozen && !current.pendingUrl;
}

// A known silent source and its verified replacement each get at most one
// attempt. An activation, a competing source, a different sport or a new
// source frame invalidates the grant. A healthy sibling cannot be reloaded.
async function recoverWatchedSoccerPage(tab, scan, watch, now, empty) {
  const store = chrome.storage.session, name = SOCCER_WATCH + tab.id;
  const clear = async code => { await store.remove(name); return code; };
  const doc = scan.documents?.get(tab.id);
  if (now < watch.at || now - watch.at > SOCCER_WATCH_MS || tab.embeddedDocument || tab.soccerDocuments
    || frameSourceKind(tab.url) !== 'tai888' || await sha(tab.url) !== watch.urlHash
    || tab.windowId !== watch.windowId || tab.active !== false || tab.lastAccessed !== watch.lastAccessed
    || tab.frozen || tab.discarded || (tab.pendingUrl && await sha(tab.pendingUrl) !== watch.urlHash))
    return clear('PROTECTED');
  if (watch.leagues.some(l => scan.candidates.some(c => c.parsed.league === l)
      || [...scan.sections,...scan.soccerLayouts,...scan.emptyCaptures].some(s=>s.league===l))
      || [...scan.candidates,...scan.sections,...scan.soccerLayouts,...scan.emptyCaptures].some(s=>s.tabId===tab.id))
    return clear('UNCONFIRMED');
  if (watch.phase === 'spent') return 'RETRY_EXHAUSTED';
  if (watch.phase === 'loading') return now - watch.at < 60_000 ? 'RELOAD_PENDING' : clear('UNCONFIRMED');
  if (!doc || doc.scanFailed || tab.pendingUrl || tab.status !== 'complete') return 'RELOAD_PENDING';
  const top = doc.frames.find(f => f.frameId === 0);
  if ((empty ? !doc.emptyTop || watch.phase !== 'original' : doc.anyAnswer || doc.outcomes?.get(0) !== 'noReply')
    || !top?.documentId
    || top.url !== tab.url || (top.documentLifecycle && top.documentLifecycle !== 'active')
    || await sha(top.documentId) !== watch.documentKey) return clear('UNCONFIRMED');
  const key = await readerDocumentKey(tab, doc.frames, 0);
  const original = watch.phase === 'original';
  const receiptName = 'soccerDocumentRecoveryV1:' + tab.id;
  const saved = (await store.get(receiptName))[receiptName];
  if (!key || !saved || saved.key !== watch.key || saved.scope !== watch.scope
    || (original ? (key !== watch.key || saved.attempted || watch.documentKey !== saved.documentKey)
      : (!saved.attempted || watch.phase !== 'replacement' ||
         doc.frames.some(f=>f.frameId !== 0 && frameSourceKind(f.url) !== 'other'))))
    return clear('UNCONFIRMED');
  // Require a live background-idle reply for an empty page. Unlike a
  // completely silent source, it can veto this operation at every step.
  const emptyGuard = async () => {
    const idle = await messageFrame(tab.id, 0, 'TAI888_SOCCER_IDLE_CHECK', top.documentId).catch(()=>null);
    if (idle?.ok !== true || idle.readerVersion !== VERSION || idle.canRenewBackground !== true
      || !sameSoccerTab(tab, await chrome.tabs.get(tab.id))) return false;
    await soccerWatchEvents;
    const current = (await store.get(name))[name];
    return current?.phase === 'original' && current.at === watch.at && current.documentKey === watch.documentKey
      && Date.now() >= watch.at && Date.now() - watch.at <= SOCCER_WATCH_MS;
  };
  const first = watch.firstMiss == null || Boolean(watch.emptyMiss) !== empty;
  if (empty) {
    if (!await emptyGuard()) return clear('PROTECTED');
    if (first || now - watch.firstMiss >= RECOVERY_COOLDOWN_MS) {
      // Ask the listener to reattach its observer before counting a miss.
      // A late render cancels the attempt and goes through normal selection.
      const type = first ? 'TAI888_READER_RECOVER' : 'TAI888_CAPTURE_BASEBALL_TABLE';
      const reply = await messageFrame(tab.id, 0, type, top.documentId).catch(()=>null);
      if (!emptySoccerReply(reply)) {
        if (reply?.ok && reply.capture?.readerVersion === VERSION) scheduleBoardRead('frame-ready', null);
        return clear('UNCONFIRMED');
      }
    }
  }
  if (first) {
    await soccerWatchEvents;
    const stillWatching = (await store.get(name))[name];
    if (!stillWatching || stillWatching.at !== watch.at || stillWatching.phase !== watch.phase) return 'PROTECTED';
    await store.set({ [name]: { ...watch, firstMiss: now, missKey: key, emptyMiss: empty } });
    await planSoccerCheck(now + RECOVERY_COOLDOWN_MS).catch(()=>{});
    return 'WAITING';
  }
  if (key !== watch.missKey) return clear('UNCONFIRMED');
  if (now - watch.firstMiss < RECOVERY_COOLDOWN_MS) return 'WAITING';
  if (!empty && await messageFrame(tab.id, 0, 'TAI888_READER_PING', top.documentId).catch(()=>null)) {
    scheduleBoardRead('frame-ready', null);
    return clear('WAITING');
  }
  const live = await chrome.webNavigation.getAllFrames({tabId:tab.id});
  if (await readerDocumentKey(tab,live,0) !== key || !sameSoccerTab(tab,await chrome.tabs.get(tab.id))
    || (await chrome.storage.local.get('autoEnabled')).autoEnabled === false) return clear('PROTECTED');
  await soccerWatchEvents;
  const current = (await store.get(name))[name];
  if (current?.phase !== watch.phase || current.at !== watch.at || current.documentKey !== watch.documentKey)
    return 'PROTECTED';
  if (original) {
    await store.set({ [receiptName]: { ...saved, attempted: true } });
    return requestSoccerReload(tab,saved,watch.leagues,empty ? emptyGuard : null);
  }
  await store.set({ [name]: { ...watch, phase:'spent' } });
  if (await readerDocumentKey(tab,await chrome.webNavigation.getAllFrames({tabId:tab.id}),0) !== key
    || (await chrome.storage.local.get('autoEnabled')).autoEnabled === false
    || !sameSoccerTab(tab,await chrome.tabs.get(tab.id)))
    return clear('PROTECTED');
  await chrome.tabs.reload(tab.id, {bypassCache:true});
  if (soccerTrackingEnabled() && !tab.active) await planSoccerCheck(Date.now()+30_000).catch(()=>{});
  return 'RETRY_REQUESTED';
}

async function checkSoccerWatches(tabs, scan, statuses, automatic) {
  const store = chrome.storage.session;
  if (!store || !soccerTrackingEnabled()) return;
  await soccerWatchEvents;
  const watches = await store.get(tabs.map(tab=>SOCCER_WATCH + tab.id));
  for (const tab of tabs) {
    const name = SOCCER_WATCH + tab.id, watch = watches[name];
    if (!watch) continue;
    const doc = scan.documents.get(tab.id);
    if (watch.phase === 'loading' && tab.status === 'loading' && Date.now()-watch.at < 60_000
      && (!tab.pendingUrl || await sha(tab.pendingUrl) === watch.urlHash)) continue;
    const empty = automatic && watch.phase === 'original' && doc?.emptyTop === true
      && standaloneSoccerPage(tab,scan) && watch.leagues.every(l=>statuses[l]?.state === 'missing')
      && [...doc.outcomes].every(([id,outcome])=>id===0 || outcome==='noReply');
    if (!empty && (doc?.topReplied || doc?.anyAnswer || !automatic)) {
      // A fresh, fully acknowledged page can renew its grant below.
      // A deduplicated heartbeat never turns a different page into a source.
      if (watch.phase !== 'original' || !standaloneSoccerPage(tab,scan)
        || !watch.leagues.every(l=>statuses[l]?.ok && scan.candidates.some(c=>c.tabId===tab.id && c.parsed.league===l))
        || watch.firstMiss != null || await readerDocumentKey(tab, doc.frames, 0) !== watch.key)
        await store.remove(name);
      continue;
    }
    const code = await recoverWatchedSoccerPage(tab,scan,watch,Date.now(),empty).catch(()=>'FAILED');
    for (const league of watch.leagues) {
      const status = statuses[league];
      if (!['missing','disconnected'].includes(status?.state) || status.sourceRecovery) continue;
      status.sourceRecovery = code;
      status.message = LABELS[league] + (empty ? '原分頁有回應，但盤面空白。' : '分頁未回應。') + ({
        WAITING: '將再次核對原分頁。', REQUESTED: '已要求重整原分頁。',
        RELOAD_PENDING: '正在確認重整結果。', RETRY_REQUESTED: '已再次要求重整。',
        RETRY_EXHAUSTED: '自動重試後仍未恢復，請到原分頁檢查登入及盤口。'
      }[code] || '未能安全重整，請在原分頁檢查盤口。');
    }
  }
}

async function renewSoccerPage(tab, scan, rows, statuses, confirmed, automatic, now) {
  const store = chrome.storage.session;
  const leagues = [...new Set(rows.map(row => row.parsed.league))].sort();
  if (!store || !standaloneSoccerPage(tab, scan) || rows.length !== leagues.length
    || leagues.some(league => !statuses[league]?.ok && statuses[league]?.diagnosticCode !== 'stale-soccer-source-update'))
    return 'NOT_ELIGIBLE';
  // Never reload one side of an unresolved duplicate, or a source whose
  // valid dates were withheld because a peer, a POST or a receipt failed.
  for (const row of rows) {
    const league = row.parsed.league;
    const days = new Set(row.parsed.games.map(game => game.boardDate));
    if (scan.candidates.some(other => other.tabId !== tab.id && other.parsed.league === league
      && other.parsed.games.some(game => days.has(game.boardDate)))
      || statuses[league].dateErrors?.some(item => item.diagnosticCode !== 'stale-soccer-source-update')
      || assessBoardCandidate(row, now).issues.some(issue => issue !== 'stale-soccer-source-update')) return 'NOT_ELIGIBLE';
  }
  const doc = scan.documents.get(tab.id);
  const key = await readerDocumentKey(tab, doc.frames, 0);
  if (!key) return 'SOURCE_CHANGED';
  const name = 'soccerDocumentRecoveryV1:' + tab.id;
  let saved = (await store.get(name))[name];
  // A single-page navigation may replace the fixtures without changing the
  // URL. Match the stored board independently of any line or water movement.
  const scope = await sha(JSON.stringify(rows.flatMap(({ parsed }) => parsed.games.map(game =>
    [parsed.league, game.boardDate, game.boardTime, game.awayCode, game.homeCode,
      [...(game.periodsCovered || [])].sort()])).sort()));
  // A heartbeat or a partial ACK cannot arm a new page. Keep the one-shot
  // spent until a different top document produces its own verified receipt.
  const top = doc.frames.find(frame => frame.frameId === 0);
  const documentKey = await sha(top.documentId);
  if (rows.every(row => confirmed.has(row))) {
    saved = { key, scope, documentKey, confirmedAt: now,
      attempted: saved?.documentKey === documentKey && saved.attempted === true };
    await store.set({ [name]: saved });
    // Silence itself is never evidence of an idle page. Require an explicit
    // idle reply from the same document while it can still answer.
    if (!saved.attempted && tab.active === false && soccerTrackingEnabled()) {
      const idle = await messageFrame(tab.id, 0, 'TAI888_SOCCER_IDLE_CHECK', top.documentId).catch(()=>null);
      if (idle?.ok === true && idle.readerVersion === VERSION && idle.canRenewBackground === true
        && sameSoccerTab(tab,await chrome.tabs.get(tab.id)))
        await setSoccerWatch(tab,saved,leagues,'original',now);
      else await store.remove(SOCCER_WATCH + tab.id);
    }
  }
  if (!saved) return 'NO_RECEIPT';
  if (saved.key !== key || saved.scope !== scope || saved.documentKey !== documentKey
    || !Number.isFinite(saved.confirmedAt) || now < saved.confirmedAt || now - saved.confirmedAt > SOCCER_DOCUMENT_MAX_AGE)
    return 'SOURCE_CHANGED';
  if (saved.attempted) return 'ATTEMPTED';
  const oldest = Math.min(...rows.map(row => Date.parse(row.capture.soccerSourceUpdatedAt || '')));
  if (Number.isFinite(oldest) && oldest <= now && now - oldest < SOCCER_RELOAD_AFTER_MS)
    await planSoccerCheck(oldest + SOCCER_RELOAD_AFTER_MS).catch(() => {});
  if (!automatic || !Number.isFinite(oldest) || now - oldest < SOCCER_RELOAD_AFTER_MS) return 'NOT_ELIGIBLE';
  const protection = async () => {
    const idle = await messageFrame(tab.id, 0, 'TAI888_SOCCER_IDLE_CHECK', top.documentId).catch(() => null);
    if (idle?.ok !== true || idle.readerVersion !== VERSION) return 'PROTECTED_CHECK';
    if (tab.active ? idle.unattended === true : idle.canRenewBackground === true) return null;
    const code = 'PROTECTED_' + idle.protectedReason;
    return Object.hasOwn(SOCCER_BLOCK_LABELS, code) ? code : 'PROTECTED';
  };
  const unchanged = async () => {
    const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
    if (await readerDocumentKey(tab, frames, 0) !== key) return false;
    const current = await chrome.tabs.get(tab.id);
    return sameSoccerTab(tab, current);
  };
  const initialBlock = await protection();
  if (initialBlock) return initialBlock;
  if (!await unchanged()) return 'SOURCE_CHANGED';
  // The user can return to a tab or open a form while Chrome checks the
  // document tree. Recheck the same document after the session write, and
  // don't spend its one attempt if the navigation was vetoed.
  await store.set({ [name]: { ...saved, attempted: true } });
  const finalBlock = await protection();
  if (finalBlock || !await unchanged().catch(() => false)) {
    await store.set({ [name]: saved });
    return finalBlock || 'SOURCE_CHANGED';
  }
  return requestSoccerReload(tab,saved,leagues);
}

const SOCCER_BLOCK_LABELS = {
  PROTECTED_RECENT: '最近 3 分鐘有操作或剛開啟分頁',
  PROTECTED_EDITED: '此頁曾編輯表單',
  PROTECTED_FIELD: '頁面有可輸入欄位',
  PROTECTED_DIALOG: '有對話視窗開啟',
  PROTECTED_FRAME: '有顯示中或使用中的子畫面',
  PROTECTED_BUSY: '頁面載入中、全螢幕或子母畫面',
  PROTECTED_CHECK: '尚未收到分頁的閒置確認',
};

async function pair(password, deviceName) {
  const current = await chrome.storage.local.get('deviceId'); const deviceId = current.deviceId || crypto.randomUUID();
  await chrome.storage.local.set({ deviceId });
  const response = await request(`${ORIGIN}/api/reader/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Reader-Version': VERSION }, body: JSON.stringify({ deviceId, deviceName: String(deviceName || 'Tai888 Reader PC').slice(0, 80), password: String(password || '') }) }, 20000);
  const data = response.data; if (!response.ok || !data.ok) throw new Error(data.error || `配對失敗（${response.status}）`);
  await chrome.storage.local.set({ readerToken: data.token, pairedAt: Date.now(), autoEnabled: true, pairError: '', readerStatuses: {}, lastSuccessfulPayloadHashes: {}, lastSuccessfulSyncAts: {} });
  await ensureAlarm();
  try { return { ok: true, paired: true, syncOk: true, message: data.message, sync: await syncNow('paired') }; } catch (error) { return { ok: true, paired: true, syncOk: false, message: `配對完成，但首次讀盤未成功：${error.message}` }; }
}
async function syncFromPopup(target) {
  // A manual request may wait behind a heartbeat. Bind the eventual scan to
  // the page that opened the popup without changing market-source priority.
  return syncNow('manual', null, { id: target ? target.id : await focusedReaderTabId(), target });
}

async function syncNow(reason, preferredTabId = null, foregroundRequest) {
  if (running) {
    if (!pendingRerun) {
      let resolve;
      const result = new Promise(done => { resolve = done; });
      pendingRerun = { reason, preferredTabId, foregroundRequest, result, resolve };
    } else if (reason === 'manual' || pendingRerun.reason !== 'manual') {
      if (foregroundRequest) {
        const previous = pendingRerun.foregroundRequest;
        pendingRerun.foregroundRequest = previous && (previous.changed || previous.id !== foregroundRequest.id)
          ? { changed: true } : foregroundRequest;
      }
      pendingRerun.reason = reason;
      if (reason === 'manual' || preferredTabId != null) pendingRerun.preferredTabId = preferredTabId;
    }
    return pendingRerun.result;
  }
  running = performSync(reason, preferredTabId, foregroundRequest).finally(() => {
    running = null;
    if (pendingRerun) {
      const next = pendingRerun;
      pendingRerun = null;
      next.resolve(syncNow(next.reason, next.preferredTabId, next.foregroundRequest));
    }
  });
  return running;
}

async function performSync(reason, preferredTabId, foregroundRequest) {
  const context = { tabCount: 0, silentTabCount: 0, leagues: {}, authority: {} };
  let exceptionCode = '';
  try {
    const result = await performSyncAttempt(reason, preferredTabId, context, foregroundRequest);
    return context.foreground ? { ...result, foreground: context.foreground } : result;
  }
  catch (error) { exceptionCode = syncExceptionCode(error); throw error; }
  finally {
    // The historical outbox does not need any open source tab. Its endpoint
    // cannot advance live-board authority, analysis, freshness or live ACKs.
    try { await getMarketOutbox().flush(); } catch {}
    try {await getSeenOutbox().flush({force:reason==='manual'});}catch {await getSeenOutbox().failure('SEEN_FLUSH_FAILED','delivery');}
    // Diagnostics use an independent endpoint and never authorize a failed
    // board. Do not let diagnostic/storage/network failure break market sync.
    try {
      const stored = await chrome.storage.local.get(['readerToken', 'readerStatuses', 'deviceId', 'pairedAt', 'autoEnabled']);
      if (stored.deviceId && stored.pairedAt && !(reason !== 'manual' && context.skipped)) {
        const leagues = {};
        for (const league of LEAGUES) {
          const status = stored.readerStatuses?.[league];
          if (status) leagues[league] = { state: status.state, errorCode: status.diagnosticCode || '',
            ...(status.sourceRecovery ? { sourceRecovery: status.sourceRecovery } : {}),
            ...(['EPL','UCL'].includes(league) && status.sourceRecovery && ['missing','disconnected'].includes(status.state)
              ? { recoveryLeague: league } : {}),
            issues: status.diagnosticIssues || [], rawGameCount: status.rawGameCount || 0,
            marketCount: status.marketCount || 0, boards: context.leagues[league] || [],
            ...(status.conflictRecovery ? { conflictRecovery: status.conflictRecovery } : {}),
            ...(context.authority[league] ? { authority: context.authority[league] } : {}) };
        }
        await getDiagnosticOutbox().enqueue({ schema: DIAGNOSTIC_SCHEMA, reportId: crypto.randomUUID(),
          readerVersion: VERSION, extensionManifestVersion: extensionManifestVersion(),
          createdAt: new Date().toISOString(), autoEnabled: stored.autoEnabled !== false, syncTrigger: reason, tabCount: context.tabCount,
          silentTabCount: context.silentTabCount, exceptionCode, leagues, frameScan: context.frameScan, foreground: context.foreground,
          seenCaptureDelivery:await getSeenOutbox().status() });
        await getDiagnosticOutbox().flush();
      }
    } catch {}
  }
}

async function performSyncAttempt(reason, preferredTabId, context, foregroundRequest) {
  const stored = await chrome.storage.local.get(['readerToken', 'deviceId', 'autoEnabled', 'readerStatuses', 'lastSuccessfulPayloadHashes', 'lastSuccessfulSyncAts']);
  if (!stored.readerToken) throw new Error('尚未配對，請先輸入一次 Reader 配對密碼。');
  if (reason !== 'manual' && stored.autoEnabled === false) { context.skipped = true; return { ok: true, skipped: true, message: '自動同步已關閉' }; }
  const manual = reason === 'manual';
  const target = foregroundRequest?.target;
  const focusedBefore = manual ? await activeInWindow(target) : undefined;
  const { tabs, reason: outsideReason } = await readerSources(target);
  const focusChanged = foregroundRequest && (foregroundRequest.changed || foregroundRequest.id !== focusedBefore);
  context.tabCount = tabs.length;
  if (!tabs.length) {
    if (manual) context.foreground = focusChanged ? { state: 'CHANGED' } : describeForegroundScan(focusedBefore, await activeInWindow(target), tabs, null, outsideReason);
    const message = '找不到 Tai888 分頁，請確認網站存取權限，並開啟 tai888.in 的「讓分＆大小」頁。';
    await chrome.storage.local.set({ readerStatuses: Object.fromEntries(LEAGUES.map(league => [league, { ok: false, state: 'missing', league, message, readerVersion: VERSION }])) });
    return { ok: false, message };
  }
  let scan = await collectCandidates(tabs);
  if ((scan.silentTabIds.length || scan.partialTabs?.length) && await recoverTabs(tabs, scan.silentTabIds,
    { force: reason === 'manual', partialTabs: scan.partialTabs })) scan = await collectCandidates(tabs);
  const nbaRecovery = !manual && await repairSilentNbaDocument(tabs, scan).catch(() => 'FAILED');
  if (manual) context.foreground = focusChanged ? { state: 'CHANGED' } : describeForegroundScan(focusedBefore, await activeInWindow(target), tabs, scan, outsideReason);
  context.silentTabCount = scan.silentTabIds.length;
  context.frameScan = scan.frameScan;
  if (reason === 'manual' && scan.silentTabIds.length) {
    let reloaded = 0;
    for (const tabId of scan.silentTabIds) {
      if (tabs.some(tab => tab.id === tabId && (tab.embeddedDocument || tab.soccerDocuments))) continue;
      if (preferredTabId != null && tabId !== preferredTabId) continue;
      try { await chrome.tabs.reload(tabId); reloaded += 1; } catch {}
    }
    if (reloaded && !scan.candidates.length) {
      const message = `已更新 ${reloaded} 個分頁內的 Reader 程式，頁面載入後會自動重新讀取。`;
      await chrome.storage.local.set({ readerStatuses: Object.fromEntries(LEAGUES.map(league => [league, { ok: false, state: 'idle', league, message, readerVersion: VERSION }])) });
      return { ok: false, message };
    }
  }
  let candidates = scan.candidates;
  const confirmedSoccerPages = new Set(), singleStaleSoccerPages = new Set();
  const statuses = { ...(stored.readerStatuses || {}) }; const hashes = { ...(stored.lastSuccessfulPayloadHashes || {}) }; const times = { ...(stored.lastSuccessfulSyncAts || {}) }; const results = [];
  for (const league of LEAGUES) {
    const own = candidates.filter(item => item.parsed.league === league);
    if (!own.length) {
      const disconnected = scan.silentTabIds.length > 0;
      const empty = scan.emptyCaptures.some(item => item.league === league);
      const rejected = scan.sections.find(item => item.league === league && !item.accepted);
      const partial = scan.partialTabs?.length && ['EPL', 'UCL'].includes(league);
      statuses[league] = { ok: false, state: empty || rejected ? 'error' : disconnected ? 'disconnected' : 'missing', league,
        ...(league === 'NBA' && !empty && !rejected && nbaRecovery ?
          { sourceRecovery: nbaRecovery === 'NO_RECEIPT' && disconnected ? 'UNCONFIRMED' : nbaRecovery } : {}),
        diagnosticCode: empty ? 'no-parsed-games' : rejected ? 'no-board-table' : '',
        message: empty ? `${LABELS[league]}已偵測到聯盟標題，但無法組成賽事列；診斷將自動回傳，不代表未開盤`
          : rejected ? `${LABELS[league]}已看到盤面，但區段未通過辨識；診斷將自動回傳`
          : disconnected ? `${LABELS[league]} Reader 未連線，無法連上頁面讀取程式；請按「修復讀取」或在該分頁按 F5`
          : partial ? `尚未讀到${LABELS[league]}；有 Tai888 子框架未回應，可在顯示該聯盟的分頁按「修復讀取」。`
          : `未偵測到${LABELS[league]}標準盤；請確認該聯盟分頁已開啟（不能據此判定未開盤）`, readerVersion: VERSION };
      context.leagues[league] = scan.emptyCaptures.filter(item => item.league === league).map(item => ({ diagnostics: item.diagnostics, parsedGameCount: 0, issues: ['no-parsed-games'] }));
      continue;
    }
    const soccer = ['EPL', 'UCL'].includes(league);
    const selection = soccer ? selectAuthoritativeSoccerBoards(own, { now: Date.now(), preferredTabId, league })
      : selectAuthoritativeBoard(own, { now: Date.now(), preferredTabId, league, dateScoped: true });
    context.leagues[league] = (selection.assessed || []).map(item => ({ diagnostics: item.candidate?.capture?.diagnostics,
      parsedGameCount: item.candidate?.parsed?.games?.length || 0, issues: item.issues || [] }));
    if (selection.diagnosticEvidence) context.authority[league] = selection.diagnosticEvidence;
    // A league-level diagnostic can describe only one expired source. Do
    // not let a fresh date or the order of tabs decide the reported action.
    if (soccer) {
      const expired = selection.assessed?.filter(item => item.issues.includes('stale-soccer-source-update'));
      if (expired?.length === 1) singleStaleSoccerPages.add(expired[0].candidate);
    }
    const withheld = [];
    let dateRecovery;
    if (soccer) for (const conflict of selection.conflicts || []) {
      const recovery = await recoverSoccerConflict(conflict, {
        league, tabs, scan, storage: chrome.storage.local, reload: id => chrome.tabs.reload(id), manual: reason === 'manual',
      }).catch(() => null);
      dateRecovery ??= recovery;
      withheld.push({ boardDate: conflict.boardDate, periodsCovered: [conflict.period],
        diagnosticCode: conflict.error, error: '分頁盤口不同，已暫停該日同步' });
    }
    if (!selection.ok) {
      const conflictRecovery = selection.conflicts?.length ? dateRecovery : soccer ? await recoverSoccerConflict(selection, {
        league, tabs, scan, storage: chrome.storage.local, reload: id => chrome.tabs.reload(id), manual: reason === 'manual',
      }).catch(() => null) : league === 'NBA' ? await recoverNbaConflict(selection, {
        tabs, storage: chrome.storage.local, reload: id => chrome.tabs.reload(id), manual: reason === 'manual',
      }).catch(() => null) : null;
      const detail = selection.error === 'conflicting-duplicate-rows'
        ? '同場盤口重複且數字不一致，已停止上傳；請重新整理 Tai888 分頁後再同步'
        : selection.error === 'conflicting-duplicate-frames'
        ? '同一分頁內盤口不一致，已停止同步；請重新整理該 Tai888 分頁後再同步'
        : selection.error === 'conflicting-duplicate-tabs'
          ? '同聯盟分頁盤口不一致，已停止同步；請只保留正確盤日的分頁後再同步'
          : selection.assessed?.flatMap(item => item.issues || []).slice(0, 3).join('、');
      const sourceIssue = selection.assessed?.[0]?.issues?.[0];
      const onlySourceIssue = selection.error === 'no-complete-tab'
        && (league === 'NBA' && ['stale-nba-source-update','missing-nba-source-update','future-nba-source-update'].includes(sourceIssue)
          || soccer && ['stale-soccer-source-update','missing-soccer-source-update','future-soccer-source-update'].includes(sourceIssue))
        && selection.assessed.every(item => item.issues.length === 1 && item.issues[0] === sourceIssue);
      statuses[league] = { ok: false, state: 'error', league, diagnosticCode: onlySourceIssue ? sourceIssue : selection.error,
        ...(onlySourceIssue && sourceIssue === 'stale-nba-source-update' && nbaRecovery ? { sourceRecovery: nbaRecovery } : {}),
        diagnosticIssues: selection.assessed?.flatMap(item => item.issues || []),
        ...(conflictRecovery ? { conflictRecovery } : {}),
        message: conflictRecovery?.state === 'WAITING_FOR_MATCH'
          ? `${LABELS[league]}分頁盤口不同，已暫停同步並保留原頁。Reader 會自動重讀，也可只保留一個正確的同日同時段分頁，再按「立即同步」。`
          : conflictRecovery?.state === 'REQUESTED'
          ? `${LABELS[league]}來源盤口衝突，已要求重新整理 ${conflictRecovery.refreshedTabCount} 個來源；載入後自動重讀，核對一致前不採用衝突盤口。`
          : conflictRecovery?.state === 'ALREADY_ATTEMPTED'
          ? `${LABELS[league]}來源盤口仍不一致；已嘗試重新整理，已停止上傳並自動回報來源差異。${league === 'NBA' ? '冷卻後會在有限次數內重試。' : '請只保留一個相同日期與期間的標準盤來源。'}`
          : conflictRecovery?.state === 'EXHAUSTED'
          ? `NBA 來源盤口仍不一致，已達本次衝突的自動重整上限；已停止上傳並回報差異，請只保留一個正確的 NBA 標準盤來源。`
          : onlySourceIssue && sourceIssue === 'stale-nba-source-update' && nbaRecovery === 'REQUESTED'
          ? 'NBA 原盤未確認更新，已要求重整。等待新盤確認後才恢復上傳。'
          : league === 'NBA' && selection.assessed?.some(item => item.issues.some(issue => issue.endsWith('-nba-source-update')))
          ? 'NBA 原盤未確認更新，已暫停上傳。請在原盤分頁按「修復讀取」或重新整理，再同步。'
          : soccer && selection.assessed?.some(item => item.issues.some(issue => issue.endsWith('-soccer-source-update')))
          ? `${LABELS[league]}原盤${sourceIssue === 'stale-soccer-source-update' ? '已達 3 分鐘未確認更新' : '更新時間無法確認'}，暫停上傳。請重新整理 Tai888 足球分頁後再同步。`
          : `${LABELS[league]}已讀取，但檢查未通過${detail ? `：${detail}` : ''}`, readerVersion: VERSION };
      continue;
    }
    if (soccer) {
      const dates = [...new Set(selection.scopeSelections.map(scope => scope.boardDate))];
      let pending;
      try {
        pending = await unresolvedSoccerPeers(selection, league, tabs, scan, chrome.storage.local, dates);
      }
      catch {
        statuses[league] = { ok: false, state: 'error', league, diagnosticCode: 'soccer-conflict-peer-pending',
          readerVersion: VERSION, message: `${LABELS[league]}分頁狀態暫時無法核對，等待下次同步。` };
        continue;
      }
      if (pending.length === dates.length && pending.length) {
        statuses[league] = { ok: false, state: 'error', league, diagnosticCode: 'soccer-conflict-peer-pending',
          readerVersion: VERSION, conflictRecovery: pending[0].status,
          message: `${LABELS[league]}｜${pending[0].message}。請確認該頁或關閉重複的同日同時段分頁，再按「立即同步」。` };
        continue;
      }
      for (const item of pending) {
        dateRecovery ??= item.status;
        withheld.push({ boardDate: item.boardDate, periodsCovered: [item.period],
          diagnosticCode: 'soccer-conflict-peer-pending', error: item.message });
      }
    }
    const sources = (soccer ? selection.selections : selection.selections || [{ selected: selection.selected }]).map(({ selected, sourceScopes, boardDates }) => {
      // Comparison projections must never replace the captured evidence sent to
      // the server. Each dated upload retains its intact original raw frame.
      const sourcePayload = soccer ? { ...selected.candidate.parsed } : selected.candidate.parsed;
      Object.assign(sourcePayload, { league, readerVersion: VERSION, deviceId: stored.deviceId, pageActivityAt: selected.pageActivityAt, expectedGameCount: selected.expectedGameCount, detectedGameCount: selected.detectedGameCount });
      if (soccer) sourcePayload.soccerSourceUpdateKind = selected.candidate.capture?.soccerSourceUpdateKind;
      if (league === 'NBA') Object.assign(sourcePayload, {
        nbaSourceUpdatedAt: selected.pageActivityAt, nbaSourceUpdateKind: selected.candidate.capture.nbaSourceUpdateKind,
      });
      return { selected, sourcePayload, boardDates: !soccer && Array.isArray(boardDates) ? boardDates : null,
        sourceScopes: soccer && Array.isArray(sourceScopes) ? sourceScopes : [] };
    });
    const { selected, sourcePayload } = sources[0];
    // A frame can win authority for only some dated periods. Keep its complete
    // raw source for reparse, but remove every unselected date and period so a
    // full frame cannot overwrite a different scope's chosen source receipt.
    const payloads = sources.flatMap(source => readerPayloadsByDate(source.sourcePayload,
      soccer ? { soccerScopes: source.sourceScopes } : {}).filter(payload =>
      soccer ? !withheld.some(item => item.boardDate === payload.boardDate)
        : source.boardDates === null || source.boardDates.includes(payload.boardDate)));
    if (soccer && !payloads.length) {
      statuses[league] = { ok: false, state: 'error', league, diagnosticCode: 'soccer-authority-date-missing',
        message: `${LABELS[league]}來源盤日尚未通過核對，已停止上傳`, readerVersion: VERSION };
      continue;
    }
    const accepted = [], failures = [], confirmedSoccerScopes = [];
    if (soccer) for (const { boardDate, period } of selection.expiredScopes || []) {
      const issue = { boardDate, periodsCovered: [period], diagnosticCode: 'stale-soccer-source-update',
        error: '部分盤口已達 3 分鐘未確認更新，請重新整理 Tai888 足球分頁' };
      failures.push(issue);
      results.push({ league, ...issue, ok: false });
    }
    for (const payload of payloads) {
      const periodsCovered = soccer ? (payload.periodsCovered?.length ? payload.periodsCovered : ['UNKNOWN']) : null;
      const periodKey = soccer ? periodsCovered.join('+') : '';
      const baseSyncKey = `${league}:${payload.boardDate}`;
      const syncKey = soccer && periodKey !== 'UNKNOWN' ? `${baseSyncKey}:${periodKey}` : baseSyncKey;
      let archiveSave = null;
      try {
        const payloadHash = await sha(canonicalReaderPayload(payload)); payload.payloadHash = payloadHash;
        const checkedAt = Date.now();
        if (shouldSkipSuccessfulPayload({ reason, payloadHash, lastSuccessfulPayloadHash: hashes[syncKey], lastSuccessfulSyncAt: times[syncKey], now: checkedAt })) {
          // A skipped day still contributes to the aggregate only if its
          // previously acknowledged receipt is available.
          const receipt = stored.readerStatuses?.[league]?.dateStatuses?.find(item => item.boardDate === payload.boardDate
            && (!soccer || (item.periodsCovered?.length ? item.periodsCovered.join('+') : 'UNKNOWN') === periodKey));
          if (readerSaveReceiptMatches(receipt?.saveReceipt, league, payload.boardDate, payloadHash)
            && !needsNbaSourceRefresh(payload, receipt, checkedAt)
            && !needsSoccerSourceRefresh(payload, receipt, checkedAt)) {
            accepted.push(receipt); results.push({ league, boardDate: payload.boardDate, ...(soccer ? { periodsCovered } : {}), ok: true, skipped: true }); continue;
          }
        }
        // Save selected evidence locally before the live POST can fail. A
        // quota/archive outage remains visible in its own delivery status and
        // does not change the existing live-board acceptance contract.
        if (league !== 'NHL') archiveSave = await getMarketOutbox().enqueue(payload, stored.deviceId);
        // Still try the live durable save when local storage fails: the server
        // may rescue this observation. Never hide the missing local backup.
        const archiveWarning = archiveSave && archiveSave.queued !== true ? '本機歷史補傳備份未確認' : '';
        const endpoint = ['EPL','UCL'].includes(league) ? '/api/soccer/reader' : league === 'NHL' ? '/api/nhl/reader' : league === 'NBA' ? '/api/nba/reader' : '/api/reader/ingest';
        const wirePayload = league === 'NHL' ? nhlReaderEvidencePayload(payload) : payload;
        const response = await request(`${ORIGIN}${endpoint}`, { method: 'POST', headers: { Authorization: `Bearer ${stored.readerToken}`, 'Content-Type': 'application/json', 'X-Reader-Version': VERSION, 'X-Device-Id': stored.deviceId }, body: JSON.stringify(wirePayload) });
        const data = response.data;
        if (response.status === 401) {
          await chrome.storage.local.remove('readerToken');
          throw Object.assign(new Error('Reader 配對已過期，請重新配對'), { status: 401 });
        }
        if (league === 'NBA' && response.status === 409 && NBA_TIME_REJECTIONS.has(data.code)) {
          await rememberRejectedNbaSource(tabs, scan, sources, payload).catch(() => {});
          const detail = data.code === 'NBA_READER_REPLAY' ? '原盤時間倒退或重播'
            : data.code === 'NBA_READER_SUPERSEDED' ? '伺服器已有更新的原盤' : '原盤時間超出有效範圍';
          throw Object.assign(new Error(`${detail}，已保留原紀錄。請在 NBA 原盤分頁按「修復讀取」。`),
            { status: response.status, code: data.code });
        }
        if (!response.ok || !data.ok) throw Object.assign(new Error(data.error || `同步失敗（${response.status}）`), { status: response.status });
        const saveReceipt = confirmedReaderSaveReceipt(data, payload, payloadHash);
        if (soccer) confirmedSoccerScopes.push(...periodsCovered.map(period =>
          `${SOCCER_CONFLICT_RECOVERY_PREFIX}${league}:${payload.boardDate}:${period}`));
        if (league === 'NBA') {
          try { await chrome.storage.local.remove(NBA_CONFLICT_RECOVERY_KEY); } catch {}
          try {
            const rejected = (await chrome.storage.session?.get(NBA_REJECTED_DOCUMENT))?.[NBA_REJECTED_DOCUMENT];
            if (rejected?.boardDate === payload.boardDate) await chrome.storage.session.remove(NBA_REJECTED_DOCUMENT);
          } catch {}
        }
        const now = Date.now(); hashes[syncKey] = payloadHash; times[syncKey] = now;
        accepted.push({ boardDate: payload.boardDate, ...(soccer ? { periodsCovered } : {}), archiveQueued: archiveSave?.queued ?? null, ...(archiveWarning ? { archiveWarning } : {}), lastSyncAt: now, saveReceipt, rawGameCount: data.rawGameCount, matchedGameCount: integer(data.matchedGameCount, 40), unopenedGameCount: integer(data.unopenedGameCount, 40),
          ...(league === 'NBA' ? { nbaSourceUpdatedAt: payload.nbaSourceUpdatedAt } : {}),
          ...(league === 'NBA' && ['openGameCount', 'lockedGameCount', 'unconfirmedGameCount'].every(key => Number.isSafeInteger(data[key]) && data[key] >= 0 && data[key] <= 40)
            ? { openGameCount: data.openGameCount, lockedGameCount: data.lockedGameCount, unconfirmedGameCount: data.unconfirmedGameCount } : {}),
          marketCount: integer(data.marketCount, 160), directionCount: integer(data.directionCount, 320), partialGameCount: integer(data.partialGameCount, 40), executable: soccer ? false : data.executable === true });
        results.push({ league, boardDate: payload.boardDate, ...(soccer ? { periodsCovered } : {}), ok: true, ...(archiveWarning ? { archiveWarning } : {}), message: data.message });
      } catch (error) { if (archiveSave && archiveSave.queued !== true) error.message += '；本機歷史補傳備份也未確認，不能視為已保存'; failures.push({ boardDate: payload.boardDate, ...(soccer ? { periodsCovered } : {}), error: error.message, diagnosticCode: syncExceptionCode(error) }); results.push({ league, boardDate: payload.boardDate, ...(soccer ? { periodsCovered } : {}), ok: false, error: error.message }); }
    }
    for (const item of withheld) {
      failures.push(item);
      results.push({ league, ...item, ok: false });
    }
    const archiveWarnings = accepted.filter(item => item.archiveWarning).map(item => ({ boardDate: item.boardDate, warning: item.archiveWarning }));
    const sum = key => accepted.reduce((count, item) => count + Number(item[key] || 0), 0);
    const skippedAlternativeCount = soccer ? sources.reduce((count, source) => count + integer(source.selected.candidate.capture.diagnostics?.skippedAlternativeCount, 1000), 0) : 0;
    statuses[league] = { ok: failures.length === 0, state: failures.length ? 'error' : 'synced', league,
      diagnosticCode: failures[0]?.diagnosticCode || '', diagnosticIssues: failures.map(item => item.diagnosticCode),
      executable: ['NBA', 'NHL', 'EPL', 'UCL'].includes(league) ? accepted.some(item => item.executable) : sum('matchedGameCount') > 0,
      captureOnly: ['NBA', 'NHL', 'EPL', 'UCL'].includes(league), message: failures.length ? failures.map(item => `${item.boardDate}${soccer ? `（${item.periodsCovered.join('/')}）` : ''}：${item.error}`).join('；') : soccer ? `已同步 ${accepted.length} 筆盤面紀錄（${new Set(accepted.map(item => item.boardDate)).size} 個日期）` : `已同步 ${accepted.length} 個日期`,
      ...(soccer ? { gameCountBasis: 'BOARD_RECORDS_NOT_UNIQUE_GAMES', uniqueGameCount: new Set(payloads.flatMap(payload => payload.games).map(game => [game.boardDate,game.boardTime,game.awayCode,game.homeCode].join('|'))).size, periodsCovered: [...new Set(accepted.flatMap(item => item.periodsCovered || []))] } : {}),
      ...(skippedAlternativeCount ? { skippedAlternativeCount } : {}),
      ...(archiveWarnings.length ? { archiveWarnings } : {}),
      lastSyncAt: accepted.length ? Math.min(...accepted.map(item => item.lastSyncAt)) : 0, lastAttemptAt: Date.now(),
      rawGameCount: sum('rawGameCount'), matchedGameCount: sum('matchedGameCount'), unopenedGameCount: sum('unopenedGameCount'), marketCount: sum('marketCount'), directionCount: sum('directionCount'), partialGameCount: sum('partialGameCount'),
      ...(league === 'NBA' && accepted.length && accepted.every(item => ['openGameCount', 'lockedGameCount', 'unconfirmedGameCount'].every(key => Number.isSafeInteger(item[key])))
        ? { openGameCount: sum('openGameCount'), lockedGameCount: sum('lockedGameCount'), unconfirmedGameCount: sum('unconfirmedGameCount') } : {}),
      localDiagnostic: localBoardDiagnostic(soccer ? { league, games: payloads.flatMap(payload => payload.games) } : sourcePayload, selected.candidate.capture),
      boardDate: soccer ? accepted[0]?.boardDate || null : sourcePayload.boardDate,
      boardDates: soccer ? [...new Set(accepted.map(item => item.boardDate))] : payloads.map(item => item.boardDate), dateStatuses: accepted, dateErrors: failures, readerVersion: VERSION };
    if (withheld.length) {
      if (dateRecovery) statuses[league].conflictRecovery = dateRecovery;
      const saved = [...new Set(accepted.map(item => item.boardDate))];
      const prefix = saved.length ? `已收到 ${saved.join('、')} 的保存回條。\n` : '';
      statuses[league].message = prefix + statuses[league].message + '。請只保留一個正確的同日同時段分頁，再按「立即同步」。';
    }
    if (league === 'NBA') {
      // Count only selected dates, including those from other authorised frames.
      statuses.NBA.localDiagnostic = localBoardDiagnostic({ league, games: payloads.flatMap(payload => payload.games) }, selected.candidate.capture);
    }
    if (archiveWarnings.length) statuses[league].message += '；本機歷史補傳備份未確認，即時保存回條已另外核對';
    if (skippedAlternativeCount) statuses[league].message += `；略過 ${skippedAlternativeCount} 組無法核對的盤口，已保留其餘有效盤口`;
    // Only a fully accepted live scan closes this league's incident. Partial
    // saves, failed ACKs and another league's success cannot rearm recovery.
    if (league === 'NBA' && !failures.length && accepted.length && results.some(result =>
      result.league === 'NBA' && result.ok && !result.skipped)) await rememberNbaDocument(tabs, scan, sources).catch(() => {});
    // Only after all live receipts (including deduplicated dates) were verified.
    // The original timestamps remain in force until the new document arrives.
    if (league === 'NBA' && !manual && !failures.length && accepted.length && accepted.length === payloads.length
      && sources.length) {
      const due = Math.max(...sources.map(({selected}) => selected.pageActivityTime + NBA_SOURCE_TTL_MS - NBA_RELOAD_LEAD_MS));
      if (due <= Date.now()) await repairSilentNbaDocument(tabs, scan, Date.now(), true).catch(() => {});
      else await planNbaCheck(due).catch(() => {});
    }
    if (soccer && !failures.length && accepted.length === payloads.length) {
      for (const { selected, sourceScopes } of sources) {
        if (sourceScopes.some(scope => results.some(result => result.league === league && result.ok
          && !result.skipped && result.boardDate === scope.boardDate
          && scope.periodsCovered.every(period => result.periodsCovered.includes(period)))))
          confirmedSoccerPages.add(selected.candidate);
      }
    }
    if (soccer && accepted.length && failures.length === withheld.length && confirmedSoccerScopes.length) {
      const cleared = [...new Set(confirmedSoccerScopes)];
      try { await chrome.storage.session?.remove?.(cleared); } catch {}
      try { await chrome.storage.local.remove(cleared); } catch {}
    }

  }
  // Decide after both leagues and every dated upload have finished. A
  // requested navigation never marks the old source as current or saved.
  if (chrome.storage.session && stored.autoEnabled !== false)
    await checkSoccerWatches(tabs,scan,statuses,!manual).catch(()=>{});
  if (chrome.storage.session && stored.autoEnabled !== false) for (const tab of tabs) {
    const rows = candidates.filter(row => row.tabId === tab.id && ['EPL','UCL'].includes(row.parsed.league));
    if (!rows.length) continue;
    const recovery = await renewSoccerPage(tab, scan, rows, statuses, confirmedSoccerPages, !manual, Date.now())
      .catch(() => 'FAILED');
    for (const row of rows) {
      const status = statuses[row.parsed.league];
      if (manual || status?.diagnosticCode !== 'stale-soccer-source-update' || !singleStaleSoccerPages.has(row)) continue;
      status.sourceRecovery = recovery;
      if (recovery === 'REQUESTED') status.message = '足球原盤已逾時，已要求重整。收到新盤後才恢復同步。';
      if (recovery === 'PROTECTED') status.message = '足球原盤已逾時。為避免中斷操作，請在泰8足球頁完成操作後按「修復讀取」。';
      if (Object.hasOwn(SOCCER_BLOCK_LABELS, recovery)) status.message =
        '足球原盤已逾時。' + SOCCER_BLOCK_LABELS[recovery] + '，暫停自動重整。' +
        (recovery === 'PROTECTED_RECENT' ? '閒置滿 3 分鐘後再自動檢查。' : '確認無未完成操作後，在足球頁按「修復讀取」。');
    }
  }
  await chrome.storage.local.set({ readerStatuses: statuses, lastSuccessfulPayloadHashes: hashes, lastSuccessfulSyncAts: times, pairError: '' });
  const successes = LEAGUES.filter(league => statuses[league]?.ok === true && statuses[league]?.state === 'synced').length;
  const partial = ['EPL', 'UCL'].filter(league => statuses[league]?.ok === false && statuses[league]?.dateStatuses?.length).length;
  return { ok: successes > 0, results, message: `全部分頁共同步 ${successes} 個聯盟` + (partial ? `，另有 ${partial} 個聯盟部分同步` : '') };
}
async function readerStatus() { const stored = await chrome.storage.local.get(['readerToken', 'deviceId', 'autoEnabled', 'readerStatuses', 'pairError', 'pairedAt', 'diagnosticDelivery', 'marketArchiveDelivery']); return { ok: true, paired: Boolean(stored.readerToken), deviceId: stored.deviceId || null, autoEnabled: stored.autoEnabled !== false, pairedAt: stored.pairedAt || null, statuses: stored.readerStatuses || {}, diagnosticDelivery: stored.diagnosticDelivery || null, marketArchiveDelivery: stored.marketArchiveDelivery || null,seenCaptureDelivery:await getSeenOutbox().status(), error: stored.pairError || '', readerVersion: VERSION }; }

// A foreground tab may have failed its very first upload. For an explicit
// repair, identify the current document independently of past successes.
async function nbaRepairSource(tab, scan) {
  const document = scan.documents?.get(tab.id);
  if (!document?.sourceFramesReplied || !scan.candidates.length || tab.active !== true
    || tab.status !== 'complete' || tab.pendingUrl || tab.discarded || !onlyNbaInTab(scan, tab.id)) return null;
  const { frameId } = scan.candidates[0];
  if (!scan.candidates.every(row => row.tabId === tab.id && row.frameId === frameId && row.parsed?.league === 'NBA')) return null;
  const key = await readerDocumentKey(tab, document.frames, frameId);
  if (!key) return null;
  const current = { key, tabId: tab.id, frameId };
  if (staleNbaDocument(scan, current, Date.now())) return current;
  const selection = selectAuthoritativeBoard(scan.candidates, { league: 'NBA', now: Date.now() });
  if (!selection.ok) return null;
  const rejected = (await chrome.storage.session?.get(NBA_REJECTED_DOCUMENT))?.[NBA_REJECTED_DOCUMENT];
  if (rejected?.key === key && rejected.tabId === tab.id && rejected.frameId === frameId) {
    if (selection.selections?.some(({ boardDate, selected }) =>
      boardDate === rejected.boardDate && selected.pageActivityAt === rejected.sourceTime)) return current;
  }
  // A missing half alone still requires a recent successful upload of this document.
  const saved = (await chrome.storage.session?.get(NBA_DOCUMENT_RECEIPT))?.[NBA_DOCUMENT_RECEIPT];
  const age = Date.now() - saved?.confirmedAt;
  if (saved?.tabId !== tab.id || !Number.isFinite(age) || age < 0 || age > NBA_DOCUMENT_MAX_AGE) return null;
  if (!scan.candidates.every(({ tabId, frameId, parsed }) => tabId === tab.id && frameId === saved.frameId
      && parsed?.league === 'NBA' && parsed.games?.length && parsed.games.every(game =>
        game.marketStatus === 'open' && game.fullRunline && game.fullTotal && !game.firstHalfRunline && !game.firstHalfTotal
        && game.marketStates?.firstHalfRunline === 'UNAVAILABLE' && game.marketStates?.firstHalfTotal === 'UNAVAILABLE'))) return null;
  return key === saved.key ? saved : null;
}

// A responsive but frozen soccer page should not turn an explicit repair
// into another scan of the same DOM. Preserve unrelated and mixed tabs.
async function soccerRepairSource(tab, scan) {
  const document = scan.documents?.get(tab.id);
  if (!scan.candidates.length || tab.active !== true || tab.status !== 'complete' || tab.pendingUrl || tab.discarded
    || (!document?.sourceFramesReplied && !standaloneSoccerPage(tab, scan))) return null;
  const { frameId } = scan.candidates[0];
  if (!scan.candidates.every(row => row.tabId === tab.id && row.frameId === frameId)
    || [...scan.candidates, ...scan.sections, ...scan.emptyCaptures, ...scan.soccerLayouts]
      .some(item => !['EPL','UCL'].includes(item.parsed?.league || item.league))) return null;
  const checks = scan.candidates.map(candidate => assessBoardCandidate(candidate, Date.now()));
  if (!checks.some(row => row.issues.includes('stale-soccer-source-update'))
    || checks.some(row => row.issues.some(issue => issue !== 'stale-soccer-source-update'))) return null;
  const key = await readerDocumentKey(tab, document.frames, frameId);
  return key ? { key, frameId } : null;
}

// Only the explicit repair action may reload a partially responsive tab.
let lastRepairReload = {};
async function repairReader(target) {
  if (running) await running.catch(() => {});
  const repairTabQuery = { active: true, url: PATTERNS, ...(target ? { windowId: target.windowId } : { lastFocusedWindow: true }) };
  const [tab] = await chrome.tabs.query(repairTabQuery);
  if (!tab || (target && target.id !== tab.id) || frameSourceKind(tab.url) !== 'tai888') return { ok: false, message: '請在要修復的 Tai888 盤口分頁開啟 Reader。' };
  const scan = await collectCandidates([tab]);
  const partial = scan.partialTabs[0];
  const responsive = !partial && !scan.silentTabIds.length;
  const nbaSource = responsive && await nbaRepairSource(tab, scan);
  const source = nbaSource || responsive && await soccerRepairSource(tab, scan);
  if (responsive && !source) return syncNow('manual', tab.id);
  if (partial) {
    const live = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
    const sameShell = partial.topDocumentId && live?.some(frame => frame.frameId === 0 && frame.documentId === partial.topDocumentId
      && frameSourceKind(frame.url) === 'tai888');
    const sameChild = live?.some(frame => frame.documentId && frameSourceKind(frame.url) === 'tai888'
      && partial.missingChildren.some(child => child.frameId === frame.frameId && child.documentId === frame.documentId));
    if (!sameShell || !sameChild) return { ok: false, message: '無法確認原分頁框架，請等畫面載入後再同步。' };
  }
  const sport = nbaSource ? 'NBA' : '足球';
  if (source) {
    const live = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
    if (await readerDocumentKey(tab, live, source.frameId) !== source.key)
      return { ok: false, message: `${sport} 來源已切換，請先重新同步。` };
  }
  const [current] = await chrome.tabs.query(repairTabQuery);
  if (source && (current?.active !== true || current.pendingUrl || current.discarded || current.status !== 'complete'))
    return { ok: false, message: `請回到原 ${sport} 盤口分頁再修復。` };
  if (current?.id !== tab.id || current.url !== tab.url) return { ok: false, message: '盤口分頁已切換，請在目前要修復的分頁再按一次。' };
  if (lastRepairReload.tabId === tab.id && Date.now() - lastRepairReload.at < RECOVERY_COOLDOWN_MS) {
    return { ok: true, message: '已要求重新整理這個分頁，請等待盤面載入後再同步。' };
  }
  lastRepairReload = { tabId: tab.id, at: Date.now() };
  try { await chrome.tabs.reload(tab.id); }
  catch { lastRepairReload = {}; return { ok: false, message: '這個盤口分頁無法重新整理，請在原分頁按 F5。' }; }
  return { ok: true, message: '已重新整理目前的盤口分頁，載入完成後會再讀取。' };
}
