'use client';
import { useEffect, useState } from 'react';
import { nbaRecoveryMessage } from '../../lib/nba/reader-sync-diagnostic.js';
import { soccerRecoveryMessage } from '../../lib/soccer/reader-recovery-message.js';

const leagues = ['MLB', 'NPB', 'KBO', 'CPBL', 'NBA', 'EPL', 'UCL'];
const states = { synced: '盤口已同步', error: '未通過', disconnected: '讀取程式未連線', missing: '未偵測盤面', idle: '等待重新讀取' };
const reasons = { 'no-complete-tab': '盤面檢查未通過', 'no-parsed-games': '看到標題但無法組成賽事',
  'no-board-table': '無法辨識盤面區段', 'conflicting-duplicate-rows': '同場盤口資料衝突',
  'conflicting-duplicate-frames': '同頁框架盤口衝突', 'soccer-conflict-peer-pending': '原本衝突的足球分頁尚未全部回應',
  'conflicting-duplicate-tabs': '不同分頁盤口衝突',
  'stale-nba-source-update': 'NBA 原盤超過 3 分鐘未確認更新',
  'stale-soccer-source-update': '足球原盤超過 3 分鐘未確認更新',
  'missing-nba-source-update': '缺少 NBA 原盤更新時間',
  'future-nba-source-update': 'NBA 原盤更新時間超前',
  NBA_READER_REPLAY: 'NBA 盤口時間倒退或重播',
  NBA_READER_SUPERSEDED: '已有更新的 NBA 盤口',
  NBA_READER_ACTIVITY_EXPIRED: 'NBA 原盤時間超出有效範圍',
  NETWORK_ERROR: '上傳連線失敗', TIMEOUT: '上傳逾時', SYNC_EXCEPTION: '同步程式例外' };
const periods = { FT: '全場', HT: '上半場', UNKNOWN: '期間待確認' };
const syncTriggers = { 'auto-setting': '變更同步設定', alarm: '定時同步', 'tab-loaded': '盤面分頁載入',
  mutation: '盤面內容變動', 'frame-ready': '盤面框架就緒', paired: '完成配對', manual: 'Reader 視窗要求同步' };
const differenceTypes = { PRICE: '水位不同', STATE: '開盤／鎖盤不同', GAME_ONLY_LEFT: '只有前一盤面有此場', GAME_ONLY_RIGHT: '只有後一盤面有此場', CONTRACT_ONLY_LEFT: '只有前一盤面有此盤', CONTRACT_ONLY_RIGHT: '只有後一盤面有此盤' };
const fields = { awayWater: '客隊水位', homeWater: '主隊水位', overWater: '大球水位', underWater: '小球水位', drawWater: '和局水位', line: '盤線', lineSide: '讓球方', marketStatus: '盤口狀態' };
const values = { home: '主隊', away: '客隊', open: '開盤', locked: '鎖盤' };
const display = value => value === null ? '無此盤' : values[value] || String(value);
function downloadDiagnostic(record) {
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `Tai888-Reader-${record.report_id}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export default function ReaderDiagnosticsPage() {
  const [league, setLeague] = useState(''), [device, setDevice] = useState(''), [deviceQuery, setDeviceQuery] = useState('');
  const [reload, setReload] = useState(0), [reports, setReports] = useState([]), [error, setError] = useState(''), [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    const params = new URLSearchParams({ league, deviceId: deviceQuery });
    fetch(`/api/reader/diagnostics?${params}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => { const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || '查詢失敗'); return data; })
      .then(data => setReports(data.reports || []))
      .catch(cause => { if (cause.name !== 'AbortError') { setReports([]); setError(cause.message); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [league, deviceQuery, reload]);
  const panel = { background: '#142234', border: '1px solid #33465c', borderRadius: 12, padding: 16, marginBottom: 14 };
  return <main style={{ maxWidth: 1080, margin: '0 auto', padding: '24px 16px', color: '#e5edf8', minHeight: '100vh', background: '#0a1320' }}>
    <a href="/" style={{ color: '#8ac8ff' }}>返回分析首頁</a>
    <h1>Reader 自動診斷</h1>
    <p>盤口未通過也會回傳原因。以下為已收到的紀錄，保留 14 天；電腦離線或 Reader 未啟動時，無法即時收到。</p>
    <form style={{ ...panel, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'end' }} onSubmit={event => { event.preventDefault(); setDeviceQuery(device.trim()); setReload(value => value + 1); }}>
      <label>聯盟<br /><select value={league} onChange={event => setLeague(event.target.value)} style={{ padding: 10 }}><option value="">全部（含裝置設定）</option>{leagues.map(id => <option key={id}>{id}</option>)}</select></label>
      <label style={{ flex: '1 1 220px' }}>裝置識別碼（可留空）<br /><input style={{ padding: 10, width: '100%', boxSizing: 'border-box' }} value={device} onChange={event => setDevice(event.target.value)} maxLength={100} /></label>
      <button type="submit" style={{ padding: '10px 18px' }} disabled={loading}>重新查詢</button>
    </form>
    <div role="status">{loading ? '讀取診斷中…' : error || (!reports.length ? '目前沒有符合條件的診斷紀錄。尚不能判定 Reader 正常。' : `最近 ${reports.length} 筆回報`)}</div>
    {!loading && reports.map(record => <article key={record.report_id} style={panel}>
      <h2 style={{ fontSize: 18 }}>Reader {record.payload.readerVersion}｜{new Date(record.received_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}</h2>
      <p style={{ overflowWrap: 'anywhere', fontSize: 13 }}>裝置：{record.device_id}<br />回報：{record.report_id}<br />電腦記錄時間：{new Date(record.payload.createdAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}
        {typeof record.payload.autoEnabled === 'boolean' && <><br />自動同步{record.payload.autoEnabled ? '已開啟' : '已暫停'}</>}
        {syncTriggers[record.payload.syncTrigger] && <>｜{syncTriggers[record.payload.syncTrigger]}</>}
        {record.payload.syncTrigger !== 'auto-setting' && <><br />分頁 {record.payload.tabCount}，未連線 {record.payload.silentTabCount}</>}
      </p>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <a href={`/api/reader/diagnostics?reportId=${encodeURIComponent(record.report_id)}`}>開啟本筆完整 JSON</a>
        <button type="button" onClick={() => downloadDiagnostic(record)}>下載本筆診斷檔</button>
        <a href={`/api/reader/diagnostics?deviceId=${encodeURIComponent(record.device_id)}`}>這台裝置最近 30 筆 JSON</a>
      </div>
      {record.payload.exceptionCode && <p>同步例外：{reasons[record.payload.exceptionCode] || record.payload.exceptionCode}</p>}
      {Object.entries(record.payload.leagues || {}).filter(([id]) => !league || id === league).map(([id, row]) => <section key={id} style={{ borderTop: '1px solid #33465c', paddingTop: 10, marginTop: 10 }}>
        <strong>{id}｜{(id === 'NBA' && row.state === 'disconnected' || row.recoveryLeague === id) && row.rawGameCount === 0 && row.marketCount === 0
          ? '未讀到場次' : row.state === 'synced' && record.computedCoverage?.[id]?.status === 'PARTIAL' ? '已同步部分盤口｜缺漏待查' : states[row.state] || row.state}</strong>
        {record.computedCoverage?.[id]?.status === 'PARTIAL' && <div role="note">
          <p>自動回報已收到，但盤面有未讀到的場次或市場，不能視為完整同步。</p>
          {record.computedCoverage[id].sourceGaps.map(gap => <p key={gap.sourceIndex}>盤面 {gap.sourceIndex}：標題 {gap.expected} 場，解析 {gap.parsed} 場，{gap.missing} 場未讀到。不同盤面的缺額可能重疊。</p>)}
          {record.computedCoverage[id].missingMarketCount > 0 && <p>已解析場次另有 {record.computedCoverage[id].missingMarketCount} 個市場未收到有效盤口，可能包含鎖盤；不能據此判定莊家未開盤。</p>}
        </div>}
        {row.errorCode && <p>{reasons[row.errorCode] || row.errorCode}</p>}
        {id === 'NBA' && (row.sourceRecovery || row.state === 'disconnected')
          && <p>{nbaRecoveryMessage(row, undefined, record.payload)}</p>}
        {['EPL','UCL'].includes(id) && row.sourceRecovery && !record.payload.exceptionCode
          && <p>{soccerRecoveryMessage(id, row)}</p>}
        {row.conflictRecovery?.state === 'WAITING_FOR_MATCH'
          ? <p>保留原頁並等待重新核對｜涉及 {row.conflictRecovery.attemptedTabCount} 個分頁。若仍未同步，請只保留一個正確的同日同時段分頁，再按「立即同步」。</p>
          : row.conflictRecovery && <p>自動修復：{row.conflictRecovery.state === 'REQUESTED' ? '已要求重新整理，等待新盤面核對' : row.conflictRecovery.state === 'ALREADY_ATTEMPTED' ? '本次衝突已嘗試修復，仍待來源一致' : row.conflictRecovery.state === 'EXHAUSTED' ? '已達自動重整上限，仍待來源一致' : '來源重新整理請求未成功'}{id === 'NBA' && <>｜已嘗試 {row.conflictRecovery.attemptCount} 次，自動重整上限 {row.conflictRecovery.maxAutomaticAttempts} 次</>}｜已接受重新整理請求 {row.conflictRecovery.refreshedTabCount}／{row.conflictRecovery.attemptedTabCount} 個分頁｜{new Date(row.conflictRecovery.attemptedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}</p>}
        {row.authority && <details>
          <summary>{id === 'NBA' ? 'NBA 盤面差異明細' : '足球盤面差異明細'}</summary>
          {row.authority.sources.map(source => <p key={source.index}>盤面 {source.index}：{source.pageIndex && <>分頁 {source.pageIndex}／框架 {source.frameIndex}{source.active ? '（目前使用中）' : ''}｜</>}{source.dates.join('、') || '日期無有效證據'}｜{source.periods.map(period => periods[period]).join('、') || '期間無有效證據'}｜{source.gameCount} 場</p>)}
          {row.authority.sources.some(source => source.pageIndex) && <p>分頁與框架編號僅供本筆回報比對；相同分頁編號代表同一頁，未回傳瀏覽器識別碼或網址。</p>}
          {row.authority.differences.map((difference, index) => <p key={index}>
            盤面 {difference.leftSource}／{difference.rightSource}：{difference.date} {difference.time}{id === 'NBA' && <>｜{difference.awayCode} @ {difference.homeCode}</>}｜{periods[difference.period]}｜{differenceTypes[difference.type]}
            {difference.line !== undefined && <>｜盤線 {difference.line}</>}
            {difference.fields.map((field, fieldIndex) => <span key={fieldIndex}>；{fields[field.field]} {display(field.left)} → {display(field.right)}</span>)}
          </p>)}
          {!row.authority.differences.length && <p>已保存來源範圍；這份摘要尚未定位到單筆差異。</p>}
          {(row.authority.sourcesTruncated || row.authority.detailsTruncated || row.authority.differencesTruncated) && <p>僅列部分來源或差異，不能視為完整盤面。</p>}
        </details>}
        {id === 'NBA' && row.errorCode === 'conflicting-duplicate-tabs' && !row.authority && <p>此紀錄尚未保存 NBA 盤面差異，無法判定是盤日、賽事或價格不同；更新電腦 Reader 2.1.46 後會自動回傳明細。</p>}
        {['EPL', 'UCL'].includes(id) && row.errorCode === 'conflicting-duplicate-tabs' && !row.authority && <p>此版本尚未回傳盤面差異明細；需更新電腦 Reader 2.1.43 後同步。舊紀錄無法補回未曾回傳的資料。</p>}
        {row.issues?.length > 0 && <p style={{ overflowWrap: 'anywhere' }}>{row.issues.join('、')}</p>}
        {row.boards?.map((board, index) => <div key={index} style={{ fontSize: 13, marginTop: 8, overflowWrap: 'anywhere' }}>
          盤面 {index + 1}：預期 {board.diagnostics.expectedGameCount} 場／偵測 {board.diagnostics.gameCount} 場／解析 {board.parsedGameCount} 場；候選列 {board.diagnostics.candidateRows}／配對列 {board.diagnostics.pairedRows}
          {board.issues?.length > 0 && <div>檢查原因：{board.issues.join('、')}</div>}
        </div>)}
      </section>)}
    </article>)}
  </main>;
}
