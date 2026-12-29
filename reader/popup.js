const byId = id => document.getElementById(id);
const pairPanel = byId('pairPanel'), statusPanel = byId('statusPanel'), password = byId('password'), deviceName = byId('deviceName');
const pairButton = byId('pair'), syncButton = byId('sync'), unpairButton = byId('unpair'), autoToggle = byId('auto');
const message = byId('message'), state = byId('state'), dot = byId('dot'), leagueGrid = byId('leagueGrid');
const LEAGUES = [['MLB', '美棒'], ['NPB', '日棒'], ['KBO', '韓棒'], ['CPBL', '中職'], ['NBA', '美籃'], ['NHL', '冰球'], ['EPL', '英超'], ['UCL', '歐冠']];
const STALE_MS = 180000;
async function send(payload) {
  let timer;
  try {
    // The worker's last focused window can differ from the window owning R.
    // Only send numeric identifiers to this extension, never a tab URL/title.
    if (['SYNC_NOW', 'GET_READER_DIAGNOSTICS', 'REPAIR_READER'].includes(payload.type) && chrome.tabs?.query) {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
      if (active) payload.target = { id: active.id, windowId: active.windowId };
    }
    const result = await Promise.race([
      chrome.runtime.sendMessage(payload),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Reader 背景程式未回應，請到擴充功能頁重新載入 Reader。')), payload.type === 'GET_READER_STATUS' ? 8000 : 240000); }),
    ]);
    if (!result) throw new Error('Reader 未回傳狀態，請重新載入擴充功能。');
    return result;
  } finally { clearTimeout(timer); }
}
byId('repair').addEventListener('click', async () => {
  const button = byId('repair'); button.disabled = true;
  try { const result = await send({ type: 'REPAIR_READER' }); await refresh(); show(result.message || result.error || '修復未完成', result.ok ? 'ok' : 'error'); }
  catch (error) { show(error.message, 'error'); }
  finally { button.disabled = false; }
});
byId('diagnostics').addEventListener('click', async () => {
  const button = byId('diagnostics'); button.disabled = true;
  try {
    const result = await send({ type: 'GET_READER_DIAGNOSTICS' });
    if (!result?.ok) throw new Error(result?.error || '診斷讀取失敗');
    const url = URL.createObjectURL(new Blob([JSON.stringify(result.report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = 'Tai888-Reader-diagnostics.json';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    show('診斷已下載，僅包含盤口與讀取狀態，不含配對密碼、Cookie 或 Token。');
  } catch (error) { show(error.message, 'error'); }
  finally { button.disabled = false; }
});

pairButton.addEventListener('click', async () => {
  if (!password.value) return show('請輸入配對密碼。', 'error');
  pairButton.disabled = true;
  try { const result = await send({ type: 'PAIR_READER', password: password.value, deviceName: deviceName.value }); if (!result?.ok) throw new Error(result?.error || '配對失敗'); password.value = ''; await refresh(); show(result.message || '配對完成', result.syncOk === false ? 'error' : 'ok'); }
  catch (error) { show(error.message, 'error'); } finally { pairButton.disabled = false; }
});
syncButton.addEventListener('click', async () => {
  syncButton.disabled = true; syncButton.textContent = '正在檢查各聯盟…'; show('依聯盟分開讀取，不會互相覆蓋。');
  try { const result = await send({ type: 'SYNC_NOW' }); await refresh(); showSyncResult(result); }
  catch (error) { show(error.message, 'error'); } finally { syncButton.disabled = false; syncButton.textContent = '立即同步'; }
});
autoToggle.addEventListener('change', async () => {
  autoToggle.disabled = true;
  try {
    const result = await send({ type: 'SET_AUTO_ENABLED', enabled: autoToggle.checked });
    if (!result.ok) throw new Error(result.error || '無法確認自動同步設定。');
    show(result.enabled ? '自動同步已開啟。' : '自動同步已暫停。', result.enabled ? 'ok' : '');
  } catch (error) {
    await refresh().catch(() => {});
    show(error.message, 'error');
  } finally { autoToggle.disabled = false; }
});
unpairButton.addEventListener('click', async () => { await chrome.storage.local.remove(['readerToken', 'pairedAt', 'readerStatuses', 'pairError', 'lastSuccessfulPayloadHashes', 'lastSuccessfulSyncAts', 'diagnosticOutbox', 'diagnosticDelivery', 'diagnosticLastSignature', 'diagnosticLastQueuedAt']); await refresh(); show('已移除裝置配對。'); });

function renderSeenCaptureDelivery(delivery) {
  const element=byId('seenCaptureDelivery');if(!element)return;
  const count=value=>Number.isSafeInteger(value)&&value>=0?String(value):'未確認';
  const failureTime=typeof delivery?.captureFailureAt==='string'&&Number.isFinite(Date.parse(delivery.captureFailureAt))
    ?new Date(delivery.captureFailureAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}):'未確認';
  const problem=delivery?.captureFailureScope==='UNIDENTIFIED_CAPTURE'
    ?`｜先前有無法對應來源的保存失敗（${failureTime}），當次是否已補存仍未確認`
    :delivery?.state==='error'?'｜保存或補傳異常，請查看後台診斷':
    delivery?.code==='SEEN_PAIR_REQUIRED'?'｜等待配對後補傳':'';
  element.textContent=`已看過原盤：本機待傳 ${count(delivery?.pendingCount)} 片｜伺服器回條 ${count(delivery?.savedCaptureCount)} 片${problem}。保留未通過核對的原盤證據；片數不等於賽事數。`;
}
function renderDiagnosticDelivery(delivery) {
  const element = byId('diagnosticDelivery');
  if (!element) return;
  element.textContent = delivery?.state === 'sent'
    ? `診斷已回傳｜${delivery.lastReceivedAt ? new Date(delivery.lastReceivedAt).toLocaleString('zh-TW') : ''}`
    : delivery?.state === 'pending' ? `診斷等待補傳（${delivery.pendingCount || 0} 筆）${delivery.code === 'PAIR_REQUIRED' ? '，請重新配對' : ''}`
    : '診斷將隨讀取自動回傳';
}

function renderMarketArchiveDelivery(delivery) {
  const element = byId('marketArchiveDelivery');
  if (!element) return;
  const pending = Number(delivery?.pendingCount || 0), saved = Number(delivery?.savedCaptureCount || 0);
  const failure = delivery?.code === 'QUEUE_FULL' ? '本機待傳空間已滿，新增擷取未備份；舊待傳資料仍保留'
    : delivery?.code === 'LOCAL_SAVE_FAILED' ? '本機保存未確認，新增擷取未備份'
    : delivery?.code === 'PAIR_REQUIRED' ? '等待重新配對後補傳'
    : delivery?.code === 'DEVICE_MISMATCH' ? '待傳資料屬於其他裝置，已保留並停止補傳'
    : delivery?.code === 'INVALID_RECEIPT' ? '伺服器保存回條不符，資料仍保留'
    : delivery?.code === 'RETRY_PENDING' ? '連線恢復後自動補傳' : '';
  element.textContent = `盤口歷史備份：待傳 ${pending} 筆｜已確認 ${saved} 筆${failure ? `｜${failure}` : ''}`
    + (Number(delivery?.failedCaptureCount || 0) ? `｜累計未加入備份 ${delivery.failedCaptureCount} 次` : '')
    + '。歷史補傳不代表即時盤已同步或所有賽事已收齊。';
}

function render(statuses) {
  leagueGrid.replaceChildren(); let healthy = 0, partial = 0, partialSoccer = 0;
  for (const [id, label] of LEAGUES) {
    const item = statuses[id] || {}, last = Number(item.lastSyncAt || 0), stale = last && Date.now() - last > STALE_MS;
    const ok = item.ok === true && item.state === 'synced' && !stale; if (ok) healthy += 1;
    const local = item.localDiagnostic || {};
    const hasHalfCounts = id === 'NBA' && Number.isInteger(local.firstHalfRunlineCount) && Number.isInteger(local.firstHalfTotalCount);
    const halfGap = ok && hasHalfCounts && (local.firstHalfRunlineCount < local.openCount || local.firstHalfTotalCount < local.openCount);
    const noHalfQuote = halfGap && !local.halfBlockedCount
      && local.firstHalfRunlineCount === 0 && local.firstHalfTotalCount === 0;
    const fullReceived = noHalfQuote && local.openCount === item.openGameCount
      && local.marketCount === 2 * local.openCount && local.marketCount === item.marketCount;
    const nbaStatus = fullReceived ? '全場已同步｜上半尚未讀到報價' : halfGap ? '部分同步' : '盤口已同步';
    if (halfGap) partial += 1;
    const savedSome = ['EPL','UCL'].includes(id) && !ok && !stale && item.dateStatuses?.length && item.dateErrors?.length;
    if (savedSome) partialSoccer++;
    const waiting = savedSome || halfGap || ['missing', 'idle'].includes(item.state);
    const card = document.createElement('div'); card.className = `league ${ok && !halfGap ? 'good' : waiting ? 'waiting' : 'bad'}`;
    const title = document.createElement('b'); title.textContent = `${label} ${id}`;
    const serverOpen = Number(item.matchedGameCount || 0), serverLocked = Number(item.unopenedGameCount || 0);
    const localDetail = id === 'NBA'
      ? `本機有價${local.openCount ?? '—'} 來源鎖盤${local.unconfirmedCount === undefined ? '—' : local.lockedCount ?? '—'} 未確認${local.unconfirmedCount ?? local.lockedCount ?? '—'} 市場${local.marketCount ?? '—'}`
      : `本機開${local.openCount ?? '—'} 鎖${local.lockedCount ?? '—'} 市場${local.marketCount ?? '—'}`;
    const serverDetail = id === 'NBA'
      ? `後端有價${item.openGameCount ?? '—'} 來源鎖盤${item.lockedGameCount ?? '—'} 未確認${item.unconfirmedGameCount ?? '—'} 市場${item.marketCount ?? 0}`
      : `後端${['NHL', 'EPL', 'UCL'].includes(id) ? '配對' : '開'}${serverOpen} 未開${serverLocked} 市場${item.marketCount ?? 0}`;
    const detail = document.createElement('span');
    detail.textContent = ok
      ? `${['NHL','EPL','UCL'].includes(id) ? '原盤已保存，規則待驗證' : id === 'NBA' ? nbaStatus : serverOpen > 0 ? '可分析' : '尚無可分析盤'}｜${localDetail}｜${serverDetail}${item.partialGameCount ? ` 部分開${item.partialGameCount}場` : ''}｜${age(last)}${serverOpen === 0 && local.sample ? `｜樣本：${local.sample}` : ''}`
      : (item.message || '尚未偵測');
    if (ok && hasHalfCounts && local.openCount > 0) {
      detail.textContent += `｜有價場次中，上半讓分 ${local.firstHalfRunlineCount}/${local.openCount}、上半大小 ${local.firstHalfTotalCount}/${local.openCount}`;
      if (local.halfBlockedCount) detail.textContent += `｜${local.halfBlockedCount} 場上半欄位未通過解析`;
      else if (noHalfQuote)
        detail.textContent += '｜僅分析已收到的盤口。若原盤有上半報價，請在 NBA 分頁按「修復讀取」';
    }
    card.append(title, detail); leagueGrid.append(card);
  }
  state.textContent = `${healthy}/${LEAGUES.length} 個聯盟已同步${partial ? '（NBA 上半盤未收齊）' : ''}`; dot.className = healthy === LEAGUES.length && !partial ? 'ok' : healthy ? '' : 'error';
  if (partialSoccer) { state.textContent += `，另有 ${partialSoccer} 個足球聯盟部分同步`; dot.className = ''; }
}
async function refresh() {
  const result = await send({ type: 'GET_READER_STATUS' });
  if (!result.ok) throw new Error(result.error || '無法取得 Reader 狀態');
  const paired = Boolean(result.paired);
  pairPanel.classList.toggle('hidden', paired); statusPanel.classList.toggle('hidden', !paired);
  renderMarketArchiveDelivery(result.marketArchiveDelivery);
  renderSeenCaptureDelivery(result.seenCaptureDelivery);
  if (!paired) { show(result?.error || '第一次使用請輸入一次配對密碼。'); return; }
  autoToggle.checked = result.autoEnabled !== false; render(result.statuses || {});
  renderDiagnosticDelivery(result.diagnosticDelivery);
}
function age(value) { if (!value) return '尚未同步'; const seconds = Math.floor((Date.now() - value) / 1000); return seconds < 60 ? `${seconds}秒前` : `${Math.floor(seconds / 60)}分鐘前`; }
function showSyncResult(result) {
  const summary = result?.message || result?.error || '偵測未完成';
  const foreground = result?.foreground;
  if (!foreground) return show(summary, result?.ok ? 'ok' : 'error');
  if (typeof byId === 'function') {
    byId('sourceLink')?.classList.toggle('hidden', foreground.state !== 'OUTSIDE');
  }
  if (foreground.state === 'OUTSIDE') {
    const reasons = {
      HTTP: '目前泰 8 頁面使用 HTTP，請從下方 HTTPS 入口開啟足球盤。',
      ACCESS: '目前泰 8 頁面未連上 R，請檢查此網站的擴充功能存取權限。',
      NO_SOURCE: '本頁找不到可讀的泰 8 盤面，請從下方入口開啟足球盤。'
    };
    return show(reasons[foreground.reason] || '本頁不在 R 可讀取的範圍。', 'error');
  }
  let detail;
  if (foreground.state === 'SCANNED') {
    const labels = { QUOTES: '讀到盤口', GAMES: '讀到賽事，無價格', HEADING: '只讀到標題', NOT_DETECTED: '未辨識到' };
    detail = `目前分頁：英超${labels[foreground.soccer.EPL]}，歐冠${labels[foreground.soccer.UCL]}`;
  } else {
    detail = { NO_REPLY: '目前 Tai888 分頁沒有回應，頁內盤口未確認',
      CHANGED: '掃描期間已切換分頁，目前頁面的盤口未確認',
      UNKNOWN: '無法確認目前分頁的讀取結果' }[foreground.state];
  }
  show(`${detail}。${summary}`, result.ok ? '' : 'error');
}
function show(value, type = '') { message.textContent = value; message.className = `message ${type}`.trim(); }
async function initialize() {
  await refresh();
  if (!statusPanel.classList.contains('hidden') && autoToggle.checked) {
    show('正在偵測 Tai888 分頁…');
    const result = await send({ type: 'SYNC_NOW' });
    await refresh();
    showSyncResult(result);
  } else if (!statusPanel.classList.contains('hidden')) show('自動同步已暫停，可按立即同步手動偵測。');
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.readerStatuses) render(changes.readerStatuses.newValue || {});
  if (area === 'local' && changes.diagnosticDelivery) renderDiagnosticDelivery(changes.diagnosticDelivery.newValue);
  if (area === 'local' && changes.marketArchiveDelivery) renderMarketArchiveDelivery(changes.marketArchiveDelivery.newValue);
});
initialize().catch(error => show(error.message, 'error'));
