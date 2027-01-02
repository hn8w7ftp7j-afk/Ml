import { runReviews } from '../../../../lib/review/worker.js';

export const runtime='nodejs';
export const dynamic='force-dynamic';
export const maxDuration=120;
const reply=status=>Response.json({ok:status===200},{status,headers:{'Cache-Control':'no-store'}});

export async function GET(request) {
  const secret=String(process.env.CRON_SECRET||'').trim();
  if(!secret || request.headers.get('authorization')!=='Bearer '+secret) return reply(401);
  try {
    const stats=await runReviews();
    const gaps=Object.values(stats.sources).some(x=>x.added===null);
    if(gaps) console.warn('[MARKET_REVIEWS]',JSON.stringify(stats));
    else console.info('[MARKET_REVIEWS]',JSON.stringify(stats));
    return reply(200);
  } catch(e) {
    console.error('[MARKET_REVIEWS]',JSON.stringify({error:/^[0-9A-Z]{5}$/.test(e?.code)?e.code:'UNAVAILABLE'}));
    return reply(503);
  }
}
