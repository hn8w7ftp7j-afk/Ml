import { checkRateLimit, rateLimitResponse, requireApiAuth } from '../../../../lib/security.js';
import { listNbaBetReferences, parseNbaReferenceIds } from '../../../../lib/nba/bet-reference-store.js';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;
const reply = (body, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });

export async function GET(request) {
  const denied = await requireApiAuth(request); if (denied) return denied;
  const rate = checkRateLimit(request, { id: 'nba-bet-references', limit: 120, windowMs: 60000 });
  if (!rate.allowed) return rateLimitResponse(rate);
  const ids = parseNbaReferenceIds(new URL(request.url).searchParams);
  if (!ids) return reply({ ok: false, error: '請指定 1 至 16 筆不重複的 NBA 紀錄。' }, 400);
  try {
    return reply({ ok: true, references: await listNbaBetReferences(ids) });
  } catch {
    return reply({ ok: false, error: '暫時無法核對 NBA 舊紀錄的賽前分析，請稍後重試。' }, 503);
  }
}
