import { NBA_AUTHORITY_DIAGNOSTICS_VERSION, NBA_DIAGNOSTIC_TEAM_CODES } from './nba-authority-diagnostics.js';

// Shared browser/server allow-list. Never upload arbitrary page text, URLs,
// raw DOM, credentials, or server error messages as diagnostic evidence.
export const DIAGNOSTIC_SCHEMA = 'READER-DIAGNOSTICS-v1';
export const DIAGNOSTIC_LEAGUES = Object.freeze(['MLB', 'NPB', 'KBO', 'CPBL', 'NBA', 'NHL', 'EPL', 'UCL']);
const STATES = new Set(['synced', 'error', 'disconnected', 'missing', 'idle']);
const COMMON_RECOVERY = new Set(['NO_RECEIPT','SOURCE_CHANGED','ATTEMPTED','NOT_ELIGIBLE','PROTECTED','REQUESTED','FAILED']);
const NBA_RECOVERY = new Set([...COMMON_RECOVERY, 'WAITING', 'RELOAD_PENDING', 'RETRY_REQUESTED',
  'RETRY_EXHAUSTED', 'UNCONFIRMED', 'VERSION_MISMATCH', 'REJECTED']);
const SOCCER_RECOVERY = new Set([...COMMON_RECOVERY, 'PROTECTED_RECENT','PROTECTED_EDITED','PROTECTED_FIELD',
  'PROTECTED_DIALOG','PROTECTED_FRAME','PROTECTED_BUSY','PROTECTED_CHECK']);
const SOCCER_SILENT_RECOVERY = new Set(['WAITING','RELOAD_PENDING','REQUESTED','RETRY_REQUESTED',
  'RETRY_EXHAUSTED','PROTECTED','UNCONFIRMED','FAILED']);
const CODES = new Set(['unknown-league', 'no-board-candidates', 'conflicting-duplicate-rows',
  'conflicting-duplicate-frames', 'conflicting-duplicate-tabs', 'soccer-conflict-peer-pending', 'no-complete-tab',
  'soccer-authority-source-missing', 'invalid-source-host', 'no-board-table',
  'missing-expected-game-count', 'missing-detected-game-count', 'no-parsed-games',
  'conflicting-normalized-rows', 'board-date-mismatch', 'missing-observed-time',
  'stale-observation', 'future-market-activity', 'invalid-away-code', 'invalid-home-code',
  'stale-nba-source-update', 'missing-nba-source-update', 'future-nba-source-update',
  'stale-soccer-source-update', 'missing-soccer-source-update', 'future-soccer-source-update',
  'NBA_READER_REPLAY', 'NBA_READER_SUPERSEDED', 'NBA_READER_ACTIVITY_EXPIRED',
  'same-team', 'invalid-date', 'invalid-time', 'missing-explicit-lock', 'locked-game-has-market',
  'locked-game-period-evidence-missing', 'soccer-contract-evidence-invalid',
  'nhl-market-evidence-missing', 'nhl-capture-cannot-execute', 'duplicate-game',
  'unrecognized-issue', 'NETWORK_ERROR', 'TIMEOUT', 'INVALID_RESPONSE', 'SYNC_EXCEPTION']);
const SOCCER_CODES = new Set(['SOCCER_MIXED_LEAGUE_SECTION', 'SOCCER_CARD_HEADERS_MISSING',
  'SOCCER_CARD_HEADERS_AMBIGUOUS', 'SOCCER_CARD_TEAM_IDENTITY_INVALID', 'SOCCER_CARD_QUOTES_AMBIGUOUS',
  'SOCCER_TABLE_IDENTITY_INVALID', 'SOCCER_TABLE_QUOTES_AMBIGUOUS', 'SOCCER_TABLE_HEADERS_AMBIGUOUS',
  'SOCCER_HEADING_FOUND_NO_LAYOUT', 'SOCCER_LAYOUT_UNRECOGNIZED', 'SOCCER_MODULE_MISSING',
  'SOCCER_LAYOUT_RECORDS_TRUNCATED', 'SOCCER_LEAGUE_HEADER_UNCONFIRMED',
  'SOCCER_SECTION_LEAGUE_MISMATCH', 'SOCCER_GAME_IDENTITY_INVALID', 'SOCCER_CONTRACT_PRICE_CONFLICT']);
const COUNT_KEYS = ['recordCount', 'headerCount', 'candidateRows', 'gameCount', 'pairedRows',
  'singleRows', 'expectedGameCount', 'rootCount', 'candidateElementCount', 'acceptedRecordCount', 'skippedAlternativeCount'];
export const diagnosticCount = value => Number.isInteger(value) && value >= 0 && value <= 100000 ? value : 0;
export function diagnosticCode(value) {
  if (typeof value !== 'string' || value.length > 200) return 'unrecognized-issue';
  if (value.startsWith('duplicate-game:')) return 'duplicate-game';
  if (value === 'parser:wrong-period-header:NBA:first-five') return value;
  if (value.startsWith('parser:conflicting-duplicate:')) return 'parser:conflicting-duplicate';
  if (value === 'parser:conflicting-duplicate' || value === 'parser:conflicting-normalized-rows') return value;
  if (CODES.has(value) || /^HTTP_[1-5]\d{2}$/.test(value)) return value;
  if (/^(?:direction-count|board-date-count):\d{1,3}$/.test(value)
    || /^(?:expected-\d{1,3}|raw-detected-\d{1,3})-parsed-\d{1,3}$/.test(value)) return value;
  if (/^game-\d{1,3}:/.test(value)) return `${value.split(':')[0]}:${diagnosticCode(value.slice(value.indexOf(':') + 1))}`;
  if (/^(?:full|first-half|first5)-(?:runline|total):(?:missing|ambiguous-side|invalid-line|invalid-away-water|invalid-home-water|invalid-over-water|invalid-under-water)$/.test(value)) return value;
  if (/^(?:table|parser):/.test(value)) {
    const [prefix, code] = value.split(':');
    if (SOCCER_CODES.has(code)) return `${prefix}:${code}`;
    if (code === 'SOCCER_MARKET_UNRECOGNIZED') return `${prefix}:${code}`;
  }
  return 'unrecognized-issue';
}
const codes = values => [...new Set((Array.isArray(values) ? values : []).slice(0, 16).map(diagnosticCode))];
const version = value => typeof value === 'string' && /^\d{1,3}(?:\.\d{1,3}){1,3}$/.test(value) ? value : null;
export const diagnosticIdValid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
function counts(input, league) {
  const soccerKeys = ['identityDateFailures', 'identityTimeFailures', 'identityTeamCountFailures',
    'identityUnresolvedTeamFailures', 'identityDuplicateTeamFailures', 'identityHomeMarkerFailures'];
  const identityCounts = ['EPL', 'UCL'].includes(league) ? Object.fromEntries(soccerKeys
    .filter(key => Object.hasOwn(input || {}, key)).map(key => [key, diagnosticCount(input[key])])) : {};
  return { ...Object.fromEntries(COUNT_KEYS.map(key => [key, diagnosticCount(input?.[key])])), ...identityCounts,
    sawLeagueMarker: input?.sawLeagueMarker === true, wrongPeriodHeader: input?.wrongPeriodHeader === true };
}
const AUTHORITY_VERSION = 'SOCCER-AUTHORITY-DIAGNOSTICS-v1';
const PERIODS = ['FT', 'HT', 'UNKNOWN'];
const PAIR_COUNTS = ['sharedGames', 'leftOnlyGames', 'rightOnlyGames', 'sharedContracts', 'changedContracts', 'leftOnlyContracts', 'rightOnlyContracts', 'stateDifferences'];
const DIFFERENCES = ['PRICE', 'STATE', 'GAME_ONLY_LEFT', 'GAME_ONLY_RIGHT', 'CONTRACT_ONLY_LEFT', 'CONTRACT_ONLY_RIGHT'];
const dateValid = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(`${value}T00:00:00Z`)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const sourceValid = value => Number.isInteger(value) && value >= 1 && value <= 4;
const pairValid = value => sourceValid(value?.leftSource) && sourceValid(value?.rightSource)
  && value.leftSource < value.rightSource && PERIODS.includes(value.period);
function authorityValue(field, value) {
  if (!['awayWater', 'homeWater', 'overWater', 'underWater', 'drawWater', 'line', 'lineSide', 'marketStatus'].includes(field)) return false;
  if (value === null) return true;
  if (['awayWater', 'homeWater', 'overWater', 'underWater', 'drawWater'].includes(field)) return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1000;
  if (field === 'line') return typeof value === 'string' && /^(?:\d{1,3}(?:\.\d{1,3})?)(?:平|[+-]\d{1,3})?$/.test(value);
  if (field === 'lineSide') return ['home', 'away'].includes(value);
  if (field === 'marketStatus') return ['open', 'locked'].includes(value);
  return false;
}
// Both the installed Reader and the API run this allow-list. These values are
// diagnostic observations and never authorize a market or a score.
function authorityEvidence(input, league) {
  const expectedVersion = league === 'NBA' ? NBA_AUTHORITY_DIAGNOSTICS_VERSION : AUTHORITY_VERSION;
  const teamCodeValid = league === 'NBA' ? value => NBA_DIAGNOSTIC_TEAM_CODES.includes(value) : value => /^S[0-9A-F]{8}$/.test(value);
  if (input?.version !== expectedVersion) return null;
  const sources = (Array.isArray(input.sources) ? input.sources : []).slice(0, 4).filter(row => sourceValid(row?.index)).map(row => ({
    index: row.index, dates: [...new Set((Array.isArray(row.dates) ? row.dates : []).slice(0, 40).filter(dateValid))],
    periods: PERIODS.filter(period => Array.isArray(row.periods) && row.periods.includes(period)),
    ...Object.fromEntries(['gameCount', 'marketCount', 'invalidGameCount', 'invalidMarketCount'].map(key => [key, diagnosticCount(row[key])])),
    ...(['NBA', 'EPL', 'UCL'].includes(league) && sourceValid(row.pageIndex) && sourceValid(row.frameIndex)
      ? { pageIndex: row.pageIndex, frameIndex: row.frameIndex,
        ...(typeof row.active === 'boolean' ? { active: row.active } : {}) } : {}),
  }));
  const pairIdentity = row => ({ leftSource: row.leftSource, rightSource: row.rightSource, period: row.period });
  const pairs = (Array.isArray(input.pairs) ? input.pairs : []).slice(0, 18).filter(pairValid).map(row => ({
    ...pairIdentity(row), ...Object.fromEntries(PAIR_COUNTS.map(key => [key, diagnosticCount(row[key])])),
  }));
  const differences = (Array.isArray(input.differences) ? input.differences : []).slice(0, 8)
    .filter(row => pairValid(row) && DIFFERENCES.includes(row.type) && dateValid(row.date)
      && typeof row.time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(row.time)
      && typeof row.awayCode === 'string' && typeof row.homeCode === 'string'
      && teamCodeValid(row.awayCode) && teamCodeValid(row.homeCode))
    .map(row => ({ ...pairIdentity(row), type: row.type, date: row.date, time: row.time, awayCode: row.awayCode, homeCode: row.homeCode,
      ...(['HANDICAP', 'TOTAL', 'MONEYLINE'].includes(row.marketKind) ? { marketKind: row.marketKind } : {}),
      ...(typeof row.line === 'string' && authorityValue('line', row.line) ? { line: row.line } : {}),
      ...(['home', 'away'].includes(row.lineSide) ? { lineSide: row.lineSide } : {}),
      fields: (Array.isArray(row.fields) ? row.fields : []).slice(0, 5)
        .filter(item => typeof item?.field === 'string' && authorityValue(item.field, item.left) && authorityValue(item.field, item.right))
        .map(item => ({ field: item.field, left: item.left, right: item.right })),
    }));
  return { version: expectedVersion, sourceCount: diagnosticCount(input.sourceCount), sources, pairs, differences,
    differenceCount: diagnosticCount(input.differenceCount), sourcesTruncated: input.sourcesTruncated === true,
    detailsTruncated: input.detailsTruncated === true, differencesTruncated: input.differencesTruncated === true };
}
const SEEN_CODES=new Set(['SEEN_EVIDENCE_INVALID','SEEN_EVIDENCE_UNKNOWN_FIELD','SEEN_SOURCE_INVALID',
  'SEEN_PRIVATE_TEXT_BLOCKED','SEEN_ROWS_INVALID','SEEN_ROW_TOO_LARGE','SEEN_CAPTURE_TOO_LARGE',
  'SEEN_FRAGMENT_TOO_LARGE','SEEN_STORAGE_UNAVAILABLE','SEEN_PAIR_REQUIRED','SEEN_LOCAL_CONFLICT',
  'SEEN_LOCAL_READBACK_FAILED','SEEN_LOCAL_SAVE_FAILED','SEEN_LOCAL_HASH_MISMATCH','SEEN_INVALID_RECEIPT',
  'SEEN_ACK_READBACK_FAILED','SEEN_ACK_CONFLICT','SEEN_RETRY_SAVE_FAILED','SEEN_UPLOAD_FAILED',
  'SEEN_DEVICE_MISMATCH','SEEN_FLUSH_FAILED','SEEN_SAVE_FAILED','SEEN_CAPTURE_FAILED',
  'SEEN_TEXT_TOO_LARGE','SEEN_VERSION_INVALID','SEEN_TIME_INVALID','SEEN_REASONS_INVALID',
  'SEEN_HEADER_TOO_LARGE','SEEN_CELL_TOO_LARGE','SEEN_PAIR_TOO_LARGE','SEEN_DIAGNOSTICS_INVALID']);
export function sanitizeSeenCaptureDelivery(input) {
  if(!input||!['error','pending','sent'].includes(input.state))return null;
  const count=value=>Number.isSafeInteger(value)&&value>=0&&value<=1e12?value:null;
  const time=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
  return {state:input.state,pendingCount:count(input.pendingCount),pendingBytes:count(input.pendingBytes),
    failedCaptureCount:count(input.failedCaptureCount),savedCaptureCount:count(input.savedCaptureCount),
    ...(['UNIDENTIFIED_CAPTURE','EXACT_FRAGMENTS','NONE'].includes(input.captureFailureScope)
      ?{captureFailureScope:input.captureFailureScope,captureFailureAt:time(input.captureFailureAt)}:{}),
    code:input.code?(SEEN_CODES.has(input.code)?input.code:'SEEN_SAVE_FAILED'):'',
    lastPersistedAt:time(input.lastPersistedAt),updatedAt:time(input.updatedAt)};
}
function sanitizeConflictRecovery(input, league) {
  const nba = league === 'NBA';
  const expectedVersion = nba ? 'NBA-CONFLICT-RECOVERY-v1' : 'SOCCER-CONFLICT-RECOVERY-v1';
  if (input?.version !== expectedVersion
    || !(nba ? ['REQUESTED', 'ALREADY_ATTEMPTED', 'EXHAUSTED', 'FAILED'] : ['REQUESTED', 'ALREADY_ATTEMPTED', 'FAILED', 'WAITING_FOR_MATCH']).includes(input.state)
    || (input.state === 'WAITING_FOR_MATCH' && (input.refreshedTabCount !== 0 || input.attemptedTabCount < 2))
    || !Number.isInteger(input.attemptedTabCount) || input.attemptedTabCount < 1 || input.attemptedTabCount > 100000
    || !Number.isInteger(input.refreshedTabCount) || input.refreshedTabCount < 0 || input.refreshedTabCount > input.attemptedTabCount
    || typeof input.attemptedAt !== 'string' || !Number.isFinite(Date.parse(input.attemptedAt))) return null;
  if (nba && (!Number.isInteger(input.attemptCount) || input.attemptCount < 1 || input.attemptCount > 100000
    || input.maxAutomaticAttempts !== 3)) return null;
  return { version: expectedVersion, state: input.state,
    attemptedAt: new Date(input.attemptedAt).toISOString(), attemptedTabCount: input.attemptedTabCount,
    refreshedTabCount: input.refreshedTabCount,
    ...(nba ? { attemptCount: input.attemptCount, maxAutomaticAttempts: input.maxAutomaticAttempts } : {}) };
}
// Reports retain source categories only, never frame URLs, hosts or browser identifiers.
const FRAME_SOURCE_KINDS = ['tai888', 'inherited', 'other', 'unknown'];
function sanitizeFrameScan(scan) {
  if (!scan || !Array.isArray(scan.details)) return null;
  const countsFor = (object, keys) => Object.fromEntries(keys.map(key => [key, diagnosticCount(object?.[key])]));
  const counters = countsFor(scan, ['attempted', 'replied', 'versionMismatch', 'noReply', 'rejected', 'enumerationFailures', 'processingErrors']);
  const outcomes = ['replied', 'versionMismatch', 'noReply', 'rejected'];
  const details = scan.details.slice(0, 24).filter(item => outcomes.includes(item?.outcome)).map(item => ({
    ...countsFor(item, ['tab', 'frame']), outcome: item.outcome,
    ...(['top', 'child'].includes(item.level) ? { level: item.level } : {}),
    ...(FRAME_SOURCE_KINDS.includes(item.sourceKind) ? { sourceKind: item.sourceKind } : {}),
    ...(item.outcome === 'replied' && item.evidence ? { evidence: {
      rowModule: item.evidence.rowModule === true, tableModule: item.evidence.tableModule === true,
      cardModule: item.evidence.cardModule === true,
      ...(item.evidence.rowModule === true ? countsFor(item.evidence, ['recordCount', 'physicalGroups', 'geometryGroups']) : {}),
    } } : {}),
  }));
  const soccer = {};
  for (const league of ['EPL', 'UCL']) {
    const layout = scan.soccer?.[league];
    if (!layout) continue;
    soccer[league] = countsFor(layout, ['acceptedHeadings', 'rejectedHeadings', 'layouts']);
    for (const name of ['physical', 'geometry', 'cards']) {
      const path = layout[name];
      const issues = Array.isArray(path?.issues) ? path.issues.slice(0, 16).filter(issue => SOCCER_CODES.has(issue)) : [];
      soccer[league][name] = { ...countsFor(path, ['markers', 'tables']), issues: [...new Set(issues)] };
    }
  }
  // Older Readers do not classify frames. Only preserve a complete breakdown
  // of this scan; omitted details beyond the per-report limit still count.
  const sourceCounts = scan.noReplyBySource;
  const hasBreakdown = scan.noReply === counters.noReply
    && FRAME_SOURCE_KINDS.every(key => sourceCounts?.[key] === diagnosticCount(sourceCounts?.[key]))
    && FRAME_SOURCE_KINDS.reduce((total, key) => total + sourceCounts[key], 0) === scan.noReply;
  return { ...counters, ...(hasBreakdown ? { noReplyBySource: countsFor(sourceCounts, FRAME_SOURCE_KINDS) } : {}),
    details, soccer };
}
function sanitizeForeground(input, tabCount) {
  if (input?.state === 'OUTSIDE' && ['NO_SOURCE', 'ACCESS', 'HTTP'].includes(input.reason)) {
    return { state: 'OUTSIDE', reason: input.reason };
  }
  if (['OUTSIDE', 'UNKNOWN', 'CHANGED'].includes(input?.state)) return { state: input.state };
  if (!Number.isSafeInteger(input?.tab) || input.tab < 1 || input.tab > tabCount) return null;
  if (input.state === 'NO_REPLY') return { state: input.state, tab: input.tab };
  const allowed = ['QUOTES', 'GAMES', 'HEADING', 'NOT_DETECTED'];
  if (input.state !== 'SCANNED' || !['EPL', 'UCL'].every(league => allowed.includes(input.soccer?.[league]))) return null;
  return { state: input.state, tab: input.tab, soccer: { EPL: input.soccer.EPL, UCL: input.soccer.UCL } };
}
export function sanitizeDiagnosticReport(input) {
  const created = typeof input?.createdAt === 'string' ? Date.parse(input.createdAt) : NaN;
  if (input?.schema !== DIAGNOSTIC_SCHEMA || !diagnosticIdValid(input?.reportId)
    || !version(input?.readerVersion) || !Number.isFinite(created)) throw Object.assign(new Error('診斷格式錯誤'), { status: 400 });
  const identity = { schema: DIAGNOSTIC_SCHEMA, reportId: input.reportId, readerVersion: version(input.readerVersion),
    extensionManifestVersion: version(input.extensionManifestVersion), createdAt: new Date(created).toISOString() };
  if (input.syncTrigger === 'auto-setting' && typeof input.autoEnabled === 'boolean') {
    // A preference change does not observe tabs, market data or league status.
    return { ...identity, syncTrigger: 'auto-setting', autoEnabled: input.autoEnabled, leagues: {} };
  }
  const leagues = {};
  for (const league of DIAGNOSTIC_LEAGUES) {
    const row = input?.leagues?.[league];
    if (!row || !STATES.has(row.state)) continue;
    const authority = ['NBA', 'EPL', 'UCL'].includes(league) ? authorityEvidence(row.authority, league) : null;
    const conflictRecovery = ['NBA', 'EPL', 'UCL'].includes(league) ? sanitizeConflictRecovery(row.conflictRecovery, league) : null;
    // Check explicit counts before sanitizing. Invalid or absent counts also
    // serialize as zero but are not evidence of a zero-game recovery attempt.
    const nbaScope = league === 'NBA' && row.recoveryLeague == null && (row.state === 'error' && row.errorCode === 'stale-nba-source-update'
      || ['disconnected','missing'].includes(row.state) && row.rawGameCount === 0 && row.marketCount === 0);
    // A silent tab count is not league evidence. The worker must explicitly
    // bind a failed read to the league of the previously confirmed source.
    const soccer = league === 'EPL' || league === 'UCL';
    const soccerScope = soccer && row.state === 'error' && row.errorCode === 'stale-soccer-source-update';
    const silentSoccer = soccer && row.recoveryLeague === league && !row.errorCode
      && !input.exceptionCode && input.autoEnabled !== false
      && ['disconnected','missing'].includes(row.state) && row.rawGameCount === 0 && row.marketCount === 0
      && (row.boards == null || Array.isArray(row.boards) && !row.boards.length)
      && SOCCER_SILENT_RECOVERY.has(row.sourceRecovery);
    const sourceRecovery = (nbaScope && NBA_RECOVERY.has(row.sourceRecovery)
      || soccerScope && SOCCER_RECOVERY.has(row.sourceRecovery) || silentSoccer) ? row.sourceRecovery : null;
    leagues[league] = { state: row.state, errorCode: row.errorCode ? diagnosticCode(row.errorCode) : '',
      ...(sourceRecovery ? { sourceRecovery } : {}),
      ...(silentSoccer ? { recoveryLeague: league } : {}),
      issues: codes(row.issues), rawGameCount: diagnosticCount(row.rawGameCount), marketCount: diagnosticCount(row.marketCount),
      boards: (Array.isArray(row.boards) ? row.boards : []).slice(0, 2).map(board => ({
        diagnostics: counts(board?.diagnostics, league), parsedGameCount: diagnosticCount(board?.parsedGameCount),
        issues: codes(board?.issues),
      })), ...(authority ? { authority } : {}), ...(conflictRecovery ? { conflictRecovery } : {}) };
  }
  const frameScan = sanitizeFrameScan(input.frameScan);
  const foreground = input.syncTrigger === 'manual' ? sanitizeForeground(input.foreground, diagnosticCount(input.tabCount)) : null;
  const seenCaptureDelivery=sanitizeSeenCaptureDelivery(input.seenCaptureDelivery);
  return { ...identity,
    silentTabCount: diagnosticCount(input.silentTabCount), tabCount: diagnosticCount(input.tabCount),
    exceptionCode: input.exceptionCode ? diagnosticCode(input.exceptionCode) : '', leagues,
    ...(seenCaptureDelivery?{seenCaptureDelivery}:{}),
    ...(frameScan ? { frameScan } : {}), ...(foreground ? { foreground } : {}),
    ...(typeof input.autoEnabled === 'boolean' ? { autoEnabled: input.autoEnabled } : {}),
    ...(['alarm', 'tab-loaded', 'mutation', 'frame-ready', 'paired', 'manual'].includes(input.syncTrigger)
      ? { syncTrigger: input.syncTrigger } : {}) };
}
