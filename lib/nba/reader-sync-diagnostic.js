const messages = {
  'conflicting-duplicate-tabs': '不同 NBA 分頁的盤口不一致，Reader 已停止上傳。請只保留一個正確盤日的 NBA 標準盤分頁，再同步。',
  'conflicting-duplicate-frames': '同一分頁內的 NBA 盤口不一致。請重新整理該分頁，再同步。',
  'conflicting-duplicate-rows': '同場 NBA 盤口重複且數字不一致。請重新整理 NBA 標準盤，再同步。',
  TIMEOUT: 'NBA 盤口上傳逾時，請檢查 Reader 同步狀態。',
  NETWORK_ERROR: 'NBA 盤口上傳連線失敗，請檢查 Reader 同步狀態。',
};

// Historical evidence explains why a visible board stopped updating. It never
// changes quote freshness, analysis eligibility, or model/scoring rules.
export function nbaReaderSyncFailure(reports, { observedAt, sourceDeviceId, now = Date.now() } = {}) {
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
    return [{ code: row.errorCode, at: new Date(at).toISOString(), message: messages[row.errorCode] }];
  });
  return failures.sort((a, b) => b.at.localeCompare(a.at))[0] || null;
}
