import { analystDevices, sendPush } from './analysis-push.js';

// Coalesce a failing Reader's scan loop. The cron uses this same event-time
// key for retries. A lock screen never needs a device ID, team or position.
export async function alertReader(report, now=Date.now(), devices=analystDevices, send=sendPush) {
  const at = Date.parse(report?.createdAt);
  const counts = { sent:0, failed:0 };
  if (!Number.isFinite(at) || now - at > 900000 || at > now+60000 ||
      !Object.values(report?.leagues || {}).some(x=>['error','disconnected'].includes(x?.state))) return counts;
  return sendReaderNotice(at,devices,send);
}

export async function sendReaderNotice(at,devices,send) {
  const counts = { sent:0, failed:0 };
  const windowId = Math.floor(at / 900000);
  const results = await Promise.allSettled((await devices()).map(({id}) => send(id, {
    title:'AI 分析師中心', body:'Reader 回報讀盤異常，請核對原盤與同步時間。',
    tag:'analyst-reader',url:'/reader-diagnostics',
  }, 'analyst:reader:' + id + ':' + windowId)));
  for (const r of results) {
    if (r.value?.status === 'sent') counts.sent++;
    if (r.status === 'rejected' || r.value?.status === 'expired') counts.failed++;
  }
  return counts;
}
