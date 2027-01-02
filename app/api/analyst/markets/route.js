import { requireApiAuth, checkRateLimit, rateLimitResponse } from '../../../../lib/security.js';
import { readTiming } from '../../../../lib/review/windows.js';
import { leagues } from '../../../../lib/review/archives.js';
import { readReviews } from '../../../../lib/review/read.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});

export async function GET(request) {
  const auth=await requireApiAuth(request);
  if(auth) return auth;
  const rate=checkRateLimit(request,{id:'market-reviews',limit:120,windowMs:60000});
  if(!rate.allowed) return rateLimitResponse(rate);
  const p=new URL(request.url).searchParams;
  const league=p.get('league')||null,date=p.get('date')||null,game=p.get('game')||null;
  const timing=p.get('timing'),sample=p.get('sample')||'all',days=Number(p.get('days')||30);
  const offset=Number(p.get('offset')||0);
  if((league && !leagues.includes(league)) || (game && (!/^[1-9]\d{0,17}$/.test(game) || league || date)) ||
    (date && (!/^20\d\d-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10)!==date)) ||
    !Number.isSafeInteger(offset) || offset<0 || offset>10000000) return reply({ok:false,error:'請核對聯盟、賽事、日期或頁碼。'},400);
  try {
    if(timing!==null) {
      if(!leagues.includes(timing) || ![0,7,30,90,365].includes(days) || !['all','history','forward'].includes(sample)
        || league || game || date || offset) return reply({ok:false,error:'請核對統計範圍。'},400);
      const stats=await readTiming({league:timing,days,sample});
      return reply(stats,stats.ok?200:422);
    }
    const data=await readReviews({league,date,game,offset});
    return data?reply(data):reply({ok:false,error:'找不到該場原盤。'},404);
  } catch(e) {
    return reply({ok:false,error:e?.code==='42P01'?'復盤索引尚未就緒，原始讀盤另行保存。':'暫時無法讀取全盤復盤，請稍後再試。'},503);
  }
}
