import { runMonitor } from '../../../../lib/analyst-monitor.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;
const reply = (status) => Response.json({ ok:status===200 }, {status,headers:{'Cache-Control':'no-store'}});

export async function GET(request) {
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret || request.headers.get('authorization') !== 'Bearer ' + secret) return reply(401);
  try {
    const stats = await runMonitor();
    if (!stats.skipped) console.info('[ANALYST_MONITOR]',JSON.stringify(stats));
    return reply(stats.push?.failed ? 503 : 200);
  } catch (e) {
    const code = /^[0-9A-Z]{5}$/.test(e?.code) ? e.code : 'UNAVAILABLE';
    console.error('[ANALYST_MONITOR]',JSON.stringify({error:code}));
    return reply(503);
  }
}
