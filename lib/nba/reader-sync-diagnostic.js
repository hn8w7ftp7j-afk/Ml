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
};

// Page numbers are local to a single report. Count only separate full boards
// for the same day, never frames, split FT/HT tabs or mixed-date sources.
/**
 * @typedef {{ pageIndex: number, dates: string[], periods: string[] }} SourcePage
 * @typedef {{ state: string, errorCode?: string, sourceRecovery?: string, sourcePages?: SourcePage[] | null }} RecoveryRow
 * @param {RecoveryRow} row
 * @param {string} [boardDate]
 */
export function nbaRecoveryMessage(row, boardDate) {
  const code = row?.sourceRecovery;
  if (row?.state !== 'error' || row.errorCode !== 'stale-nba-source-update'
    || typeof code !== 'string' || !Object.hasOwn(recoveryMessages, code)) return '';
  const reason = recoveryMessages[code];
  if (!['NO_RECEIPT', 'SOURCE_CHANGED', 'NOT_ELIGIBLE'].includes(code)) return reason;
  const sources = row.sourcePages;
  const pages = new Set();
  for (const page of Array.isArray(sources) ? sources : []) {
    if (Number.isInteger(page?.pageIndex) && page.pageIndex > 0 && boardDate
      && Array.isArray(page.dates) && page.dates.length === 1 && page.dates[0] === boardDate
      && Array.isArray(page.periods) && page.periods.includes('FT') && page.periods.includes('HT')) pages.add(page.pageIndex);
  }
  const hint = pages.size > 1 ? '同日有多個分頁，請在配對電腦只保留一個正確的美籃標準盤，' : '請在配對電腦開啟美籃標準盤，';
  return reason + hint + '按 Reader「修復讀取」，載入後按「立即同步一次」。';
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
    if (sourceDeviceId) {
      // Buffered diagnostics can arrive after a newer quote. Use the capture
      // clock as well as the server receipt before describing its source.
      const captured = Date.parse(report.payload?.createdAt || '');
      if (!Number.isFinite(captured) || captured <= observed || captured > now + 5000 || captured > at + 5000) return [];
      if (row?.state === 'disconnected' && row.rawGameCount === 0 && row.marketCount === 0
        && Number.isInteger(report.payload.silentTabCount) && report.payload.silentTabCount > 0) {
        return [{ code: 'reader-source-unresponsive', at: new Date(captured).toISOString(),
          message: '這台 Reader 掃描到 NBA 0 場，有來源分頁未回應。請在配對電腦開啟 NBA 讓分與大小盤，點「修復讀取」，再按「立即同步一次」。' }];
      }
    }
    if (row?.state !== 'error' || !Object.hasOwn(messages, row.errorCode)) return [];
    const dated = boardDate && Array.isArray(row.sourceDates) && row.sourceDates.length > 0;
    if (dated && !row.sourceDates.includes(boardDate)) return [];
    // Device-wide history may include other NBA dates. Only attribute a
    // recovery to a specific board if its date was in the affected sources.
    const recovery = dated && sourceDeviceId && nbaRecoveryMessage(row, boardDate);
    if (recovery) {
      return [{ code: row.errorCode, at: new Date(at).toISOString(), sourceRecovery: row.sourceRecovery,
        message: 'NBA 原盤已超過 3 分鐘沒有確認更新。' + recovery }];
    }
    return [{ code: row.errorCode, at: new Date(at).toISOString(), message: messages[row.errorCode] }];
  });
  return failures.sort((a, b) => b.at.localeCompare(a.at))[0] || null;
}
