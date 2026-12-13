import { NextResponse } from 'next/server';
import { requireApiAuth, checkRateLimit, rateLimitResponse } from '../../../../lib/security.js';
import { validDate } from '../../../../lib/nba/identity.js';
import { readNbaPointsComparison } from '../../../../lib/nba/points-comparison-service.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const response = (body, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(request) {
  const auth = await requireApiAuth(request); if (auth) return auth;
  const query = new URL(request.url).searchParams;
  if (query.size !== 1 || !validDate(query.get('date'))) return response({ ok: false, error: '請選一個有效的 NBA 賽事日期。' }, 400);
  const rate = checkRateLimit(request, { id: 'nba-points-comparison', limit: 20, windowMs: 60000 });
  if (!rate.allowed) return rateLimitResponse(rate);
  try {
    return response({ ok: true, report: await readNbaPointsComparison(query.get('date')) });
  } catch {
    return response({ ok: false, error: '無法完整核對本週的賽前預測與結算，請稍後再試。' }, 503);
  }
}
