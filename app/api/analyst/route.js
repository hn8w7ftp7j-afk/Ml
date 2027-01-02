import { requireApiAuth, checkRateLimit, rateLimitResponse } from '../../../lib/security.js';
import { readMonitor } from '../../../lib/analyst-monitor.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply = (body,status=200) => Response.json(body, {status,headers:{'Cache-Control':'private, no-store'}});

export async function GET(request) {
  const auth = await requireApiAuth(request);
  if (auth) return auth;
  const rate = checkRateLimit(request,{id:'analyst',limit:90,windowMs:60000});
  if (!rate.allowed) return rateLimitResponse(rate);
  const params = new URL(request.url).searchParams;
  const offset = Number(params.get('offset') || 0), at = params.get('at');
  if (!Number.isSafeInteger(offset) || offset<0 || (offset>0 && !at) ||
    (at!==null && (!Number.isFinite(Date.parse(at)) || new Date(at).toISOString()!==at)))
    return reply({ok:false,error:'復盤頁碼或時間無效'},400);
  try {
    const page = await readMonitor({offset,at});
    if (!page) return reply({ok:false,error:'復盤已更新，請重新整理。'},409);
    return reply(page);
  } catch {
    return reply({ok:false,error:'目前無法讀取復盤，請稍後再試。'},503);
  }
}
