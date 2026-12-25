import { ACTIVE_ANALYSIS_LEAGUE_IDS } from '../../../../lib/analysis-leagues.js';
import { loadReaderOpenDates } from '../../../../lib/reader-open-dates.js';
import { requireApiAuth, checkRateLimit, rateLimitResponse } from '../../../../lib/security.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const respond = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'private, no-store' },
});

export async function GET(request) {
  const denied = await requireApiAuth(request);
  if (denied) return denied;
  const rate = checkRateLimit(request, { id: 'reader-open-dates', limit: 240, windowMs: 60_000 });
  if (!rate.allowed) return rateLimitResponse(rate);
  const params = new URL(request.url).searchParams;
  const league = params.get('league')?.trim().toUpperCase() ?? null;
  if (params.size && (params.size !== 1 || !ACTIVE_ANALYSIS_LEAGUE_IDS.includes(league)))
    return respond({ ok: false, code: 'READER_DATES_SCOPE_INVALID', error: '聯盟或查詢參數無效。' }, 400);
  const result = await loadReaderOpenDates(league);
  return result.ok ? respond(result)
    : respond({ ...result, code: 'READER_DATES_UNAVAILABLE', error: '盤口日期暫時無法取得，請重新讀取。' }, 503);
}
