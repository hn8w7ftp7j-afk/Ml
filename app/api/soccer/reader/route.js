import { NextResponse } from 'next/server';
import { bearerToken, readerCorsHeaders, readerOriginAllowed, verifyReaderToken } from '../../../../lib/reader-auth-v2.js';
import { checkRateLimit, readJsonBody, requireApiAuth } from '../../../../lib/security.js';
import { validateSoccerCapture, matchSoccerReaderGames } from '../../../../lib/soccer/reader.js';
import { loadSoccerReaderSnapshot, saveSoccerReaderSnapshot, soccerReaderStorageConfigured } from '../../../../lib/soccer/reader-store.js';
import { liveSoccerReaderPrices } from '../../../../lib/soccer/market-board.js';
import { fetchSoccerSchedule } from '../../../../lib/soccer/data.js';
import { soccerLeague, validSoccerDate } from '../../../../lib/soccer/contracts.js';
import { soccerReaderPeriodBindingDiagnostics } from '../../../../lib/soccer/reader-period-binding.js';
import { enqueueSoccerReaderAnalysis } from '../../../../lib/soccer/reader-auto-analysis.js';
import { launchSoccerReaderContinuation } from '../../../../lib/soccer/reader-analysis-launcher.js';
import { registerSoccerReaderPeriodDevice } from '../../../../lib/soccer/reader-period-device-registry.js';
import { soccerReaderSyncDiagnostic } from '../../../../lib/soccer/reader-sync-diagnostic.js';
export const dynamic='force-dynamic';
export const runtime='nodejs';
export const maxDuration=60;
export async function OPTIONS(request){return new Response(null,{status:readerOriginAllowed(request)?204:403,headers:readerCorsHeaders(request)});}
export async function POST(request){
  const headers=readerCorsHeaders(request);const response=(body,status=200)=>NextResponse.json(body,{status,headers});
  if(!readerOriginAllowed(request))return response({ok:false,error:'不允許的Reader來源'},403);
  const token=await verifyReaderToken(bearerToken(request));if(!token)return response({ok:false,error:'Reader未配對'},401);
  if(request.headers.get('x-device-id')!==token.deviceId)return response({ok:false,error:'Reader裝置不符'},403);
  if(!checkRateLimit(request,{id:'soccer-reader',limit:60,windowMs:60000}).allowed)return response({ok:false,error:'請稍後再同步'},429);
  try{
    const raw=await readJsonBody(request,384000);const checked=validateSoccerCapture(raw,{requireSourceActivity:true,headerVersion:request.headers.get('x-reader-version')});
    if (!checked.ok) {
      // No submitted strings, device IDs, source URLs, raw lines or prices in operational logs.
      const reasons = ['UPDATE_REQUIRED','VERSION_MISMATCH','STALE','SOURCE_EXPIRED','SOURCE_TIME_INVALID',
        'SOURCE_SCOPE_INVALID','GAMES_MISSING','REPARSE_MISMATCH','IDENTITY_INVALID','DATE_INVALID']
        .filter(key=>checked.errors?.includes('SOCCER_READER_'+key));
      const league = ['EPL','UCL'].includes(raw?.league) ? raw.league : 'UNKNOWN';
      console.warn('[SOCCER_READER_REJECTED]',JSON.stringify({league,issues:reasons.length ? reasons : ['CAPTURE_INVALID']}));
    }
    if(!checked.ok&&checked.errors?.includes('SOCCER_READER_UPDATE_REQUIRED'))
      return response({ok:false,error:'足球來源時間無法核對，請更新 Reader 至 2.1.88 以上並重新整理足球分頁',issues:checked.errors},422);
    if(!checked.ok)return response({ok:false,error:'足球原盤核對未通過',issues:checked.errors},422);
    const payload={...checked.payload,deviceId:token.deviceId};
    const saved=await saveSoccerReaderSnapshot(payload);
    let periodContinuation={status:'NOT_VERIFIED',reason:'REGISTRATION_UNAVAILABLE'};
    try {periodContinuation=await registerSoccerReaderPeriodDevice({payload,authenticatedDeviceId:token.deviceId,observationId:saved.observationId});}
    catch { /* Original observations remain saved; the next valid capture retries registration. */ }
    let automaticCapture={status:'QUEUE_UNAVAILABLE',durable:false,executable:false};
    try{automaticCapture=await enqueueSoccerReaderAnalysis(checked.payload.league,checked.payload.boardDate);
      automaticCapture={...automaticCapture,continuation:await launchSoccerReaderContinuation({league:checked.payload.league.toLowerCase(),date:checked.payload.boardDate})};
    }catch{}
    return response({ok:true,league:raw.league,...saved,periodContinuation,automaticCapture,rawGameCount:checked.payload.games.length,matchedGameCount:0,marketCount:checked.payload.games.reduce((n,g)=>n+g.markets.length,0),executable:false,message:'足球原盤已保存，規格及模型驗證中'});
  }catch(e){return response({ok:false,error:'足球原盤未保存',code:/^[A-Z0-9_]+$/.test(e.message||'')?e.message:'SOCCER_READER_CAPTURE_FAILED',status:'BLOCKED',executable:false},e.status||503);}
}
export async function GET(request){
  const denied=await requireApiAuth(request);if(denied)return denied;
  const response=(body,status=200)=>NextResponse.json(body,{status,headers:{'Cache-Control':'no-store'}});
  const params=new URL(request.url).searchParams;const league=soccerLeague(params.get('league')),date=params.get('date');
  if(!league||!validSoccerDate(date)||params.getAll('league').length!==1||params.getAll('date').length!==1)return response({ok:false,error:'足球聯盟或日期無效'},400);
  if(!soccerReaderStorageConfigured())return response({ok:false,error:'足球原盤儲存尚未設定'},503);
  try{
    const capture=await loadSoccerReaderSnapshot(league.id,date);
    if(!capture)return response({ok:true,league:league.id,date,status:'WAITING_READER',games:[],readerReport:null,executable:false});
    const official=await fetchSoccerSchedule(league.id,date);
    // A recent legacy scan alone must not set the public live flag. Keep
    // historical replay semantics and the original market receipts unchanged.
    const checkedAt=Date.now();
    const games=matchSoccerReaderGames(capture,official.ok?official.games:[],checkedAt).map(game=>({
      ...game,fresh:game.matchStatus==='MATCHED'&&game.prestart&&game.fresh
        &&liveSoccerReaderPrices(game.markets,capture,checkedAt).length>0,
    }));
    let readerReport=null;
    if(games.length){
      try {readerReport=await soccerReaderSyncDiagnostic(capture,games,checkedAt);}
      catch { /* Diagnostics are optional. A missing table or timeout cannot hide the saved board. */ }
    }
    return response({ok:true,league:league.id,date,status:'CAPTURED_RULES_UNVERIFIED',observedAt:capture.observedAt,readerReport,
      firstFetchedAt:capture.firstFetchedAt,receivedAt:capture.receivedAt||null,observationId:capture.observationId,
      isPeriodAggregate:capture.isPeriodAggregate===true,sourceObservations:capture.sourceObservations||[],sourceClocks:capture.sourceClocks||[],periodsCovered:capture.periodsCovered||[],
      timeEvidence:capture.timeEvidence,historicalAvailabilityVerified:false,revision:capture.revision,contentHash:capture.contentHash,games,
      periodContinuationStatus:capture.periodContinuationStatus||'NOT_VERIFIED',
      periodBindingDiagnostics:soccerReaderPeriodBindingDiagnostics(games,capture),officialAvailable:official.ok,executable:false});
  }catch{return response({ok:false,error:'足球原盤暫時無法讀取',executable:false},503);}
}
