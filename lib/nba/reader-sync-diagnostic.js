/** @type {Record<string, string>} */
const messages = {
  'conflicting-duplicate-tabs': '不同 NBA 分頁的盤口不一致，Reader 已停止上傳。請只保留一個正確盤日的 NBA 標準盤分頁，再同步。',
  'conflicting-duplicate-frames': '同一分頁內的 NBA 盤口不一致。請重新整理該分頁，再同步。',
  'conflicting-duplicate-rows': '同場 NBA 盤口重複且數字不一致。請重新整理 NBA 標準盤，再同步。',
  'stale-nba-source-update': 'NBA 原盤已超過 3 分鐘沒有確認更新。在 Tai888 美籃標準盤開啟 Reader，按「修復讀取」。',
  'missing-nba-source-update': 'Reader 無法確認 NBA 原盤的更新時間或來源。請重新整理 NBA 標準盤，再同步。',
  'future-nba-source-update': 'NBA 原盤更新時間超前。請確認配對電腦的時間設定，再重新整理盤面並同步。',
  NBA_READER_REPLAY: 'NBA 盤口的擷取時間或來源更新時間未通過先後順序核對，網站保留原有盤口。請重新整理 NBA 標準盤，再同步。',
  NBA_READER_SUPERSEDED: '儲存時 NBA 盤口來源已更新。請重新讀取最新盤口。',
  NBA_READER_ACTIVITY_EXPIRED: 'NBA 原盤更新時間已過期或超前。請確認配對電腦的時間設定，重新整理 NBA 標準盤後再同步。',
  HTTP_409: '網站拒絕了這次 NBA 同步（HTTP 409）。請重新整理 NBA 標準盤，再同步。',
  'no-complete-tab': 'Reader 未找到通過檢查的 NBA 盤面。請確認已開啟 NBA 標準盤，重新整理後再同步。',
  TIMEOUT: 'NBA 盤口上傳逾時，請檢查 Reader 同步狀態。',
  NETWORK_ERROR: 'NBA 盤口上傳連線失敗，請檢查 Reader 同步狀態。',
};

/** @type {Record<string, string>} */
const recoveryMessages = {
  NO_RECEIPT: 'Reader 沒有可用的同步紀錄，無法自動重整。',
  SOURCE_CHANGED: 'Reader 無法確認原本的盤面仍有效，已停止自動重整。',
  NOT_ELIGIBLE: '這次盤面不符合自動重整條件。',
  REQUESTED: 'Reader 已要求自動重整，等待新盤確認。',
  ATTEMPTED: '這個分頁已用過一次自動重整。請在美籃標準盤按「修復讀取」。',
  PROTECTED: 'Reader 無法確認分頁閒置，已略過自動重整。請在美籃標準盤按「修復讀取」。',
  FAILED: '自動重整未成功。請在美籃標準盤按「修復讀取」。',
  WAITING: '上次核對的 NBA 來源首次未回應，Reader 會在下次掃描時再確認。',
  RELOAD_PENDING: '已要求重整，尚未收到同一分頁的新盤口。',
  RETRY_REQUESTED: 'Reader 已再次要求重整，等待新盤確認。',
  RETRY_EXHAUSTED: '已達自動重試上限，請確認配對電腦上的美籃標準盤並按「修復讀取」。',
  UNCONFIRMED: '有來源分頁未回應，無法確認是否為 NBA 分頁。',
  VERSION_MISMATCH: '來源分頁與 Reader 版本不同。請重新整理配對電腦上的盤口分頁。',
  REJECTED: '讀取程式有回應，但未能取得有效盤面。請在美籃標準盤按「修復讀取」。',
};

function versionHint(version) {
  if (typeof version !== 'string' || !/^\d{1,3}(?:\.\d{1,3}){1,3}$/.test(version)) return '';
  const [major, minor, patch = 0] = version.split('.').map(Number);
  if (major > 2 || major === 2 && (minor > 1 || minor === 1 && patch >= 95)) return '';
  return `這次回報來自 Reader ${version}。請將 2.1.95 以上版本解壓覆蓋原資料夾，在擴充功能頁重新載入，再重新整理美籃標準盤。`;
}

const zeroGames = row => ['disconnected','missing'].includes(row?.state)
  && row.rawGameCount === 0 && row.marketCount === 0;
const recoveryCode = row => typeof row?.sourceRecovery === 'string' && Object.hasOwn(recoveryMessages, row.sourceRecovery)
  ? row.sourceRecovery : '';

// Page numbers are local to a single report. Count only separate full boards
// for the same day, never frames, split FT/HT tabs or mixed-date sources.
/**
 * @typedef {{ pageIndex: number, dates: string[], periods: string[] }} SourcePage
 * @typedef {{ state: string, errorCode?: string, sourceRecovery?: string, sourcePages?: SourcePage[] | null, rawGameCount?: number, marketCount?: number }} RecoveryRow
 * @param {RecoveryRow} row
 * @param {string} [boardDate]
 * @param {{readerVersion?: string, silentTabCount?: number}} [report]
 */
export function nbaRecoveryMessage(row, boardDate, report = {}) {
  const code = recoveryCode(row);
  if (zeroGames(row)) {
    // Older versions counted all silent tabs, including other sports and
    // outdated content scripts. Do not assign one of those tabs to NBA.
    const reason = code ? recoveryMessages[code]
      : report.silentTabCount > 0 ? '有分頁未完整回應，無法確認是否為 NBA 分頁。'
      : '尚未確認原因，無法判斷是否開盤。';
    const action = versionHint(report.readerVersion) || (!code || ['UNCONFIRMED','NO_RECEIPT','SOURCE_CHANGED','NOT_ELIGIBLE'].includes(code)
      ? '請在配對電腦確認美籃標準盤，按「修復讀取」再按「立即同步一次」。' : '');
    return '這台 Reader 掃描到 NBA 0 場。' + reason + action;
  }
  if (row?.state !== 'error' || row.errorCode !== 'stale-nba-source-update' || !code) return '';
  const reason = recoveryMessages[code];
  if (!['NO_RECEIPT', 'SOURCE_CHANGED', 'NOT_ELIGIBLE'].includes(code)) return reason + versionHint(report.readerVersion);
  const sources = row.sourcePages;
  const pages = new Set();
  for (const page of Array.isArray(sources) ? sources : []) {
    if (Number.isInteger(page?.pageIndex) && page.pageIndex > 0 && boardDate
      && Array.isArray(page.dates) && page.dates.length === 1 && page.dates[0] === boardDate
      && Array.isArray(page.periods) && page.periods.includes('FT') && page.periods.includes('HT')) pages.add(page.pageIndex);
  }
  const hint = pages.size > 1 ? '同日有多個分頁，請在配對電腦只保留一個正確的美籃標準盤，' : '請在配對電腦開啟美籃標準盤，';
  return reason + hint + '按 Reader「修復讀取」，載入後按「立即同步一次」。' + versionHint(report.readerVersion);
}

// Historical evidence explains why a visible board stopped updating. It never
// changes quote freshness, analysis eligibility, or model/scoring rules.
/**
 * @param {unknown} reports Raw diagnostic rows validated below.
 * @param {{ observedAt?: string, boardDate?: string, sourceDeviceId?: string, now?: number }} [options]
 */
export function nbaReaderSyncFailure(reports, { observedAt, boardDate, sourceDeviceId, now = Date.now() } = {}) {
  const observed = Date.parse(observedAt || '');
  if (!Array.isArray(reports) || !Number.isFinite(observed)) return null;
  const failures = reports.flatMap(report => {
    if (sourceDeviceId && report?.device_id !== sourceDeviceId) return [];
    const at = Date.parse(report?.received_at || '');
    const row = report?.payload?.leagues?.NBA;
    if (!Number.isFinite(at) || at <= observed || at > now + 5000 || now - at > 86400000) return [];
    const dated = boardDate && Array.isArray(row?.sourceDates) && row.sourceDates.length > 0;
    if (dated && !row.sourceDates.includes(boardDate)) return [];
    if (sourceDeviceId) {
      // Buffered diagnostics can arrive after a newer quote. Use the capture
      // clock as well as the server receipt before describing its source.
      const captured = Date.parse(report.payload?.createdAt || '');
      if (!Number.isFinite(captured) || captured <= observed || captured > now + 5000 || captured > at + 5000) return [];
      const recovery = recoveryCode(row);
      if (zeroGames(row) && (recovery || row.state === 'disconnected'
        && Number.isInteger(report.payload.silentTabCount) && report.payload.silentTabCount > 0)) {
        return [{ code: recovery ? 'reader-zero-games' : 'reader-source-unresponsive', at: new Date(captured).toISOString(),
          ...(recovery ? { sourceRecovery: recovery } : {}), message: nbaRecoveryMessage(row, boardDate, report.payload) }];
      }
    }
    if (row?.state !== 'error' || !Object.hasOwn(messages, row.errorCode)) return [];
    // Device-wide history may include other NBA dates. Only attribute a
    // recovery to a specific board if its date was in the affected sources.
    const recovery = dated && sourceDeviceId && nbaRecoveryMessage(row, boardDate, report.payload);
    if (recovery) {
      return [{ code: row.errorCode, at: new Date(at).toISOString(), sourceRecovery: row.sourceRecovery,
        message: 'NBA 原盤已超過 3 分鐘沒有確認更新。' + recovery }];
    }
    return [{ code: row.errorCode, at: new Date(at).toISOString(), message: messages[row.errorCode] }];
  });
  return failures.sort((a, b) => b.at.localeCompare(a.at))[0] || null;
}
