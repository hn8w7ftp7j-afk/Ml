'use client';
import { useEffect, useRef, useState } from 'react';
import { soccerTeamLabel } from '../../lib/soccer/team-labels.js';
const READER_VERSION='2.1.92';
const readerNeedsUpgrade=version=>String(version).localeCompare(READER_VERSION,'en',{numeric:true})<0;
const DOWNLOAD='/downloads/Tai888-Reader-v2.1.92-EPL-UCL.zip';
const taipeiTime=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function observationTime(value,now){
  const observed=Date.parse(value||'');
  if(!Number.isFinite(observed))return '缺少讀盤時間';
  const seconds=Math.floor((now-observed)/1000);
  const age=seconds<0?'時間異常':seconds<60?`${seconds} 秒前`:seconds<3600?`${Math.floor(seconds/60)} 分 ${seconds%60} 秒前`:
    seconds<86400?`${Math.floor(seconds/3600)} 小時前`:`${Math.floor(seconds/86400)} 天前`;
  return `${taipeiTime.format(observed)}（${age}）`;
}
const name=value=>String(value||'').replace(/[\[［【(（]\s*主\s*[\]］】)）]/gu,'');
const periodName={FT:'全場',HT:'上半場',UNKNOWN:'期間待確認'};
const validBoardDate=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(`${value}T00:00:00Z`))&&new Date(`${value}T00:00:00Z`).toISOString().slice(0,10)===value;
export function soccerReaderBoardDates({league,date,games=[],view='schedule',readerDates=[]}={}){
  if(!['EPL','UCL'].includes(league)||!validBoardDate(date))return [];
  if(view==='markets'){
    const gameDates=Array.isArray(games)?games.filter(game=>game?.league===league.toLowerCase()
      &&typeof game.id==='string'&&game.id.startsWith(`soccer:${league.toLowerCase()}:`)
      &&validBoardDate(game.date)).map(game=>game.date):[];
    return [...new Set([...(Array.isArray(readerDates)?readerDates.filter(validBoardDate):[]),...gameDates])].sort();
  }
  if(view!=='upcoming')return [date];
  const limit=Date.parse(`${date}T00:00:00Z`)+13*86400000;
  const dates=Array.isArray(games)?games.filter(game=>game?.league===league.toLowerCase()
    &&typeof game.id==='string'&&game.id.startsWith(`soccer:${league.toLowerCase()}:`)
    &&validBoardDate(game.date)&&game.date>=date&&Date.parse(`${game.date}T00:00:00Z`)<=limit).map(game=>game.date):[];
  return dates.length?[...new Set(dates)].sort():[date];
}
function SoccerReaderDownload(){
  return <a className="secondary readerDownload" href={DOWNLOAD} download>下載 Reader {READER_VERSION} 足球版</a>;
}
export function SoccerReaderBoards({league,date,games=[],view='schedule',readerDates=[],openRevision,onResume}){
  const dates=soccerReaderBoardDates({league,date,games,view,readerDates});
  return <div className="soccerReaderBoards" aria-label="本頁賽事原盤核對">
    {view==='upcoming'&&dates.length>0&&<p className="soccerAvailability">按本頁賽事日期核對原盤：{dates.join('、')}。各日期及全場／上半場分開保存；未收到該日原盤不代表沒有歷史紀錄。</p>}
    {view==='markets'&&<p className="soccerAvailability">{dates.length?`跨日盤口已合併顯示｜${dates.join('、')}。`:'等待同步未開賽盤口，收到後會自動顯示。'}全場與上半場依原始盤口分開核對。</p>}
    {view==='markets'&&dates.length===0&&<p className="soccerAvailability">若同一場開了兩個盤口分頁，請保留最新的標準盤，重新整理後按 Reader「立即同步」。 <a href="/reader-diagnostics">查看同步診斷</a></p>}
    {view==='markets'&&dates.length===0&&<SoccerReaderDownload/>}
    {dates.map((boardDate,index)=><SoccerReaderPanel key={`${league}:${boardDate}`} league={league} date={boardDate} scheduleGames={games} showDownload={index===0} openRevision={openRevision} onResume={onResume}/>)}
  </div>;
}
const observedIsFresh=(value,now=Date.now())=>{const observed=Date.parse(value||'');return Number.isFinite(observed)&&observed<=now&&now-observed<180000;};
export function soccerReaderPeriods(data,now=Date.now()){
  const sources=Array.isArray(data?.sourceObservations)?data.sourceObservations:[];
  const clocks=Array.isArray(data?.sourceClocks)?data.sourceClocks:[];
  return sources.filter(source=>source&&typeof source==='object').map(source=>{
    const observedAt=source.observedAt||source.sourceObservedAt;
    const period={...source,label:periodName[source.period]||'期間待確認',fresh:observedIsFresh(observedAt,now)};
    if(!Object.hasOwn(data,'sourceClocks'))return period;
    const matching=clocks.filter(clock=>clock?.period===source.period&&source.observationId&&clock.observationId===source.observationId);
    const clock=matching.length===1?matching[0]:null;
    const legacy=Boolean(clock&&clock.sourceUpdateKind==null);
    const valid=clock&&['DOCUMENT_LOAD','SOCCER_QUOTE_RENDER'].includes(clock.sourceUpdateKind)
      &&clock.observedAt===observedAt&&Date.parse(observedAt)<=Date.parse(clock.scannedAt)&&Date.parse(clock.scannedAt)<=now;
    return {...period,clock,legacy,unverified:!valid,fresh:Boolean(valid&&period.fresh)};
  });
}
function sourceTime(source,now,includeScan=false){
  const clock=source?.clock,at=source?.observedAt||source?.sourceObservedAt;
  if(source?.legacy)return `僅掃描 ${observationTime(clock.scannedAt||at,now)}｜來源時間未驗證`;
  if(source?.unverified)return '來源時間未驗證';
  if(!clock)return observationTime(at,now);
  const event=clock.sourceUpdateKind==='DOCUMENT_LOAD'?'頁面載入':'盤口重繪';
  return `${event} ${observationTime(at,now)}${includeScan?`｜掃描 ${observationTime(clock.scannedAt,now)}`:''}`;
}
// A raw UNKNOWN head may contain both server-bound FT goal prices and an
// unresolved moneyline. Never infer the period of one from its neighbour.
function readerRows(game,sources,now,failed){
  const start=Date.parse(`${game.boardDate}T${game.boardTime}:00+08:00`);
  const beforeStart=game.matchStatus==='MATCHED'&&game.prestart===true&&start>now;
  const rows=game.markets.map(market=>{
    const observation=market.serverObservation,resolution=market.periodResolution;
    const goal=['TOTAL','HANDICAP'].includes(market.kind);
    const bound=goal&&market.period==='FT'&&resolution?.originalPeriod==='UNKNOWN'&&resolution.resolvedPeriod==='FT'
      &&resolution.gameId===game.officialGameId&&resolution.league===game.league.toLowerCase()
      &&resolution.date===game.boardDate&&resolution.time===game.boardTime&&Boolean(observation?.observationId)
      &&resolution.observation?.observationId===observation.observationId&&resolution.observation.observedAt===observation.observedAt;
    const period=bound?'UNKNOWN':market.period;
    const source=sources.find(item=>item.period===period&&item.observationId&&item.observationId===observation?.observationId
      &&item.observedAt===observation?.observedAt);
    const known=['FT','HT'].includes(market.period)&&(bound||(!resolution&&market.periodEvidence?.period===market.period&&market.periodEvidence.status==='EXPLICIT'));
    return {market,observation,source,bound,goal,known};
  });
  // New explicit and resolved FT captures can coexist in the archive.
  // Compare batches, not price lines. Keep every line of the winning batch.
  const heads=new Map();
  function consider(period,source){
    const old=heads.get(period);
    if(!old||Date.parse(source.observedAt)>Date.parse(old.observedAt)
      ||(source.observedAt===old.observedAt&&(Date.parse(source.receivedAt)>Date.parse(old.receivedAt)
        ||(source.receivedAt===old.receivedAt&&source.observationId>old.observationId))))heads.set(period,source);
  }
  for(const source of sources)if(['FT','HT'].includes(source.period))consider(source.period,source);
  for(const row of rows)if(row.goal&&row.bound&&row.source)consider('FT',row.source);
  for(const row of rows){
    const {market,known,source,observation}=row;
    row.reason=failed?'更新失敗':source?.unverified?'來源時間未驗證':!known?'期間待確認':!beforeStart?'非已確認賽前盤':
      !source?'收據待核對':source.observationId!==heads.get(market.period)?.observationId?'已有更新批次':
      !source.fresh?'待更新':game.marketStatus!=='open'||game.periodStates?.[source.period]==='locked'?'已關盤':
      [observation.receivedAt,observation.persistedAt].some(value=>!(Date.parse(value)<=now))?'收據時間待核對':'';
  }
  return {current:rows.filter(row=>row.goal&&!row.reason),saved:rows.filter(row=>row.goal&&row.reason),moneyline:rows.filter(row=>!row.goal)};
}
function readerPrice({market:m,observation,source,bound,reason},index,now){
  return <div className="soccerQuote" key={`${m.period}:${m.kind}:${m.line||''}:${index}`}>
    <span>{periodName[m.period]||'期間待確認'}{bound?'（已核對）':''}{reason&&reason!==periodName[m.period]?`｜${reason}`:''}</span>
    {m.kind==='HANDICAP'?<><strong>讓球 {m.line}｜{m.lineSide==='home'?'主隊':'客隊'}讓球</strong><span>主 {m.homeWater}｜客 {m.awayWater}</span></>:m.kind==='TOTAL'?<><strong>大小 {m.line}</strong><span>大 {m.overWater}｜小 {m.underWater}</span></>:<><strong>獨贏</strong><span>主 {m.homeWater}｜和 {m.drawWater}｜客 {m.awayWater}</span></>}
    <small>{source?.clock||source?.unverified?sourceTime(source,now):`讀盤 ${observationTime(observation?.observedAt,now)}`}</small>
  </div>;
}
const periodBindingReasons={
  CONFIG_MISSING:'尚未設定本來源的全場期間對應。',CONFIG_INVALID:'既有全場期間設定無效，系統需修復設定。',
  LEAGUE_NOT_BOUND:'本聯盟尚未綁定全場期間。',GAME_NOT_MATCHED:'場次尚未與官方賽程配對。',
  MARKET_INVALID:'盤口欄位未通過核對。',HEADER_PROFILE_MISMATCH:'盤面標頭與既有期間設定不符。',
  OBSERVATION_MISSING:'尚缺盤口保存收據。',SOURCE_DEVICE_MISMATCH:'來源裝置與既有期間設定不符，系統需重新綁定。',
  SOURCE_HOST_MISMATCH:'來源網站與既有期間設定不符。',SOURCE_PAGE_MISMATCH:'盤口來源頁面與已確認的讀盤入口不符。',CONFIRMATION_NOT_EFFECTIVE:'期間設定尚未生效。',
  OBSERVATION_BEFORE_CONFIRMATION:'此盤口早於期間設定生效時間，等待生效後的新盤口。',
  OBSERVATION_TIME_INVALID:'盤口來源時間或保存收據未通過核對。',SAME_CAPTURE_HALF_MISSING:'同次讀盤缺少可核對的同類上半場報價，主盤時段待確認，暫不評分。',
  RESOLUTION_NOT_APPLIED:'期間設定符合，但解析結果尚未套用。',
};
export function soccerReaderPeriodBindingMessages(diagnostics){
  return Object.entries(diagnostics?.blockerCounts||{}).filter(([reason,count])=>Object.hasOwn(periodBindingReasons,reason)&&Number.isSafeInteger(count)&&count>0)
    .map(([reason,count])=>`${count} 筆：${periodBindingReasons[reason]}`);
}
// The latest report describes this uploader's league scan. Never use its
// timestamp or parsed counts as evidence for an individual price or date.
function reportMessage(report,league,now){
  const age=now-Date.parse(report?.receivedAt);
  if(!(age>=0&&age<300000)||!/^\d+\.\d+\.\d+$/.test(report?.readerVersion))return '';
  const {readerVersion,state,errorCode,sourceRecovery,parsedGameCount}=report;
  const prefix=`${league==='EPL'?'英超':'歐冠'}最近回報 ${taipeiTime.format(now-age).slice(-8)}｜R ${readerVersion}`;
  const repair='確認沒有未完成的操作後，在泰8足球頁按 R「修復讀取」。';
  const blocks={
    PROTECTED:'分頁受保護',
    PROTECTED_EDITED:'分頁曾編輯表單',
    PROTECTED_FIELD:'畫面有輸入欄位',
    PROTECTED_FRAME:'子畫面仍開啟或有焦點',
    PROTECTED_DIALOG:'對話框尚未關閉',
    PROTECTED_BUSY:'分頁忙碌或正在載入',
    PROTECTED_CHECK:'未確認分頁是否閒置',
    SOURCE_CHANGED:'分頁或場次已變動，或上次確認已逾時',
    ATTEMPTED:'已嘗試重整，尚未收到新盤',
    NO_RECEIPT:'本頁尚無可核對的同步回條',
    FAILED:'自動重整失敗',
  };
  if(report.autoEnabled===false)return prefix+'｜自動同步已關閉，請在 R 重新開啟。';
  if(state==='disconnected')return prefix+'｜有分頁未回應，本次未讀到此聯盟。'+repair;
  if(state==='missing')return prefix+'｜本次未辨識到此聯盟。請確認泰8已顯示足球讓分與大小盤。';
  if(errorCode!=='stale-soccer-source-update')return '';
  const reason=sourceRecovery==='PROTECTED_RECENT'?'剛開啟或操作過分頁。請保持閒置，滿 3 分鐘後 R 會再檢查。':
    sourceRecovery==='REQUESTED'?'已要求重整，等待新盤。':
    Object.hasOwn(blocks,sourceRecovery)?blocks[sourceRecovery]+'。'+repair:'原盤已逾時。'+repair;
  const count=Number.isSafeInteger(parsedGameCount)&&parsedGameCount>0?`辨識 ${parsedGameCount} 場，`:'';
  const upgrade=readerNeedsUpgrade(readerVersion)?`請升級至 R ${READER_VERSION}。`:'';
  return prefix+'｜'+count+'原盤超過 3 分鐘，暫停使用。'+reason+upgrade;
}
export default function SoccerReaderPanel({league,date,scheduleGames=[],showDownload=true,openRevision,onResume}) {
  const [revision,setRevision]=useState(0),[state,setState]=useState({key:'',data:null,error:'',loading:false});
  const [,setClock]=useState(0);
  const [resume,setResume]=useState({key:'',busy:false,message:'',error:''});
  const key=`${league}:${date}`;
  const lastContent=useRef({key:'',hash:null,hasResponse:false});
  const resumeBoard=useRef(onResume);
  resumeBoard.current=onResume;
  const resumeRequest=useRef(null),resumeScope=useRef(key);
  resumeScope.current=key;
  useEffect(()=>{
    const refresh=()=>{if(document.visibilityState==='visible')setRevision(n=>n+1);};
    const id=setInterval(refresh,30000);
    const clock=setInterval(()=>{if(document.visibilityState==='visible')setClock(Date.now());},1000);
    document.addEventListener?.('visibilitychange',refresh);
    return()=>{clearInterval(id);clearInterval(clock);document.removeEventListener?.('visibilitychange',refresh);};
  },[]);
  useEffect(()=>{setResume({key,busy:false,message:'',error:''});return()=>{const request=resumeRequest.current;if(request?.key===key){request.controller.abort();resumeRequest.current=null;}};},[key]);
  useEffect(()=>{
    if(!date)return;let active=true;const controller=new AbortController();const timer=setTimeout(()=>controller.abort(),25000);
    setState(old=>({key,data:old.key===key?old.data:null,error:old.key===key?old.error:'',loading:true}));
    fetch(`/api/soccer/reader?${new URLSearchParams({league,date})}`,{cache:'no-store',signal:controller.signal}).then(async r=>{
      const d=await r.json();if(!r.ok||!d.ok)throw Error(r.status===401?'登入已過期':d.error||'原盤讀取失敗');
      if(d.league!==league.toLowerCase()||d.date!==date||!Array.isArray(d.games)||d.games.some(g=>g.league!==league||g.boardDate!==date||!Array.isArray(g.markets)||g.markets.some(m=>m.unit!=='GOALS')||(g.officialGameId&&!g.officialGameId.startsWith(`soccer:${league.toLowerCase()}:`))))throw Error('足球原盤身分核對未通過');
      if(active){
        const contentHash=/^[a-f0-9]{64}$/.test(d.contentHash||'')?d.contentHash:null,previous=lastContent.current;
        // Unchanged prices can become usable again. A new valid receipt
        // should refresh the market board without invalidating the analysis.
        const checked=Date.now(),sources=soccerReaderPeriods(d,checked);
        const live=new Map();
        for(const game of d.games)if(game.fresh===true&&game.officialGameId&&Array.isArray(d.sourceClocks)){
          for(const row of readerRows(game,sources,checked,false).current){
            live.set(game.officialGameId+'|'+row.market.period,row.source.observedAt);
          }
        }
        lastContent.current={key,hash:contentHash,hasResponse:true,live};
        if(previous.key===key&&previous.hasResponse&&[...live.keys()].some(id=>!observedIsFresh(previous.live?.get(id),checked))){
          resumeBoard.current?.(league,date);
        }
        // Aggregate content excludes observation/heartbeat timestamps. A new
        // price/period state revokes local currentness before showing new rows.
        if(contentHash&&previous.key===key&&previous.hasResponse&&previous.hash!==contentHash&&typeof window!=='undefined')window.dispatchEvent(new CustomEvent('soccer:reader-content-changed',{detail:{league:league.toLowerCase(),date,contentHash}}));
        setState({key,data:d,error:'',loading:false});
      }
    }).catch(e=>{if(active)setState(old=>({...old,key,error:e.name==='AbortError'?'原盤讀取逾時':e.message,loading:false}));}).finally(()=>clearTimeout(timer));
    return()=>{active=false;clearTimeout(timer);controller.abort();};
  },[key,revision,openRevision]);
  const current=state.key===key?state:null,data=current?.data,games=data?.games||[];
  const now=Date.now(),periodSources=soccerReaderPeriods(data,now),fresh=observedIsFresh(data?.observedAt,now);
  const legacySnapshot=Array.isArray(data?.sourceClocks)&&!periodSources.length&&data.timeEvidence==='LEGACY_ACQUISITION_UNKNOWN';
  const legacy=legacySnapshot||periodSources.some(source=>source.legacy);
  const waitingForSource=games.length>0&&!current?.error&&(periodSources.length?periodSources.every(source=>!source.fresh):!fresh)
    &&(scheduleGames.some(game=>game.date===date&&game.status==='scheduled'&&game.league===league.toLowerCase())
      ||(!scheduleGames.length&&games.some(game=>game.prestart===true)));
  // A saved observation identifies the uploader at that time, not the extension currently installed.
  const savedVersions=[...new Set(periodSources.map(source=>source.clock?.readerVersion).filter(version=>/^\d+\.\d+\.\d+$/.test(version)))];
  const message=waitingForSource&&reportMessage(data.readerReport,league,now);
  const boards=games.map(game=>readerRows(game,periodSources,now,Boolean(current?.error)));
  const currentCount=boards.reduce((count,board)=>count+board.current.length,0);
  const savedCount=boards.reduce((count,board)=>count+board.saved.length+board.moneyline.length,0);
  const sourceLabels=periodSources.map(source=>{
    const rows=boards.flatMap(board=>[...board.current,...board.saved]).filter(row=>row.source===source);
    const resolved=source.period==='UNKNOWN'&&rows.some(row=>row.bound);
    const label=resolved?'全場（已核對）':source.label;
    const superseded=rows.length>0&&rows.every(row=>row.reason==='已有更新批次');
    return `${label} ${sourceTime(source,now,true)}${current?.error?'｜更新失敗':superseded?'｜已有更新批次':source.fresh||source.unverified?'':'｜待更新'}`;
  });
  const periodBindingMessages=soccerReaderPeriodBindingMessages(data?.periodBindingDiagnostics);
  function boardStatus(){
    if(current?.error)return `原盤更新失敗：${current.error}。已保存的盤口僅供查閱。`;
    if(!data)return `正在核對 ${date} 原盤保存狀態…`;
    if(!games.length)return periodSources.length?'原盤來源已保存，此版本沒有開放盤口。':
      `${date} 尚無原盤；等待 Reader ${READER_VERSION} 同步該日期分頁。其他已保存日期可在「已保存原盤」查看。`;
    const summary=[`${games.length} 場`,`賽前讓球與大小 ${currentCount} 筆`];
    if(savedCount)summary.push(`另存 ${savedCount} 筆`);
    else if(!currentCount)summary.push('此版本沒有開放盤口');
    if(periodSources.length)summary.push('按期間分開保存');
    else if(legacySnapshot)summary.push(`僅掃描 ${observationTime(data.observedAt,now)}`,'來源時間未驗證');
    else summary.push(`台灣讀盤時間 ${observationTime(data.observedAt,now)}${fresh?'':'｜原盤已逾期，請重新同步'}`);
    return summary.join('｜');
  }
  const resumeCurrent=resume.key===key?resume:null;
  async function resumeCapture(){
    if(!date||!data||resumeRequest.current?.key===key)return;
    resumeRequest.current?.controller.abort();
    const controller=new AbortController(),request={key,controller};resumeRequest.current=request;
    const active=()=>resumeRequest.current===request&&resumeScope.current===key;
    const timer=setTimeout(()=>controller.abort(),25000);
    setResume({key,busy:true,message:'',error:''});
    try{
      const response=await fetch('/api/soccer/reader-analysis',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({action:'resume',league:league.toLowerCase(),date}),signal:controller.signal});
      const result=await response.json();
      if(!response.ok||result?.ok!==true)throw Error(response.status===401?'登入已過期':result?.error||'背景補存暫時無法啟動');
      if(result.league!==league.toLowerCase()||result.date!==date||result.executable!==false
        ||!['STARTED','FALLBACK_ONLY','UNAVAILABLE'].includes(result.continuation?.status)
        ||result.continuation.executable!==false
        ||(result.continuation.status==='STARTED'
          ?result.continuation.durable!==true||!/^wrun_[0-7][0-9A-HJKMNP-TV-Z]{25}$/i.test(result.continuation.runId||'')
          :result.continuation.durable!==false))throw Error('補存回應的聯盟、日期或工作狀態未通過核對');
      if(result.continuation.status==='UNAVAILABLE')throw Error('背景補存暫時無法啟動，原盤保存不受影響。');
      if(active())setResume({key,busy:false,error:'',message:result.continuation.status==='STARTED'
        ?'已啟動背景補存，是否完成仍須核對封存結果；逾期盤口不會補造預測。'
        :'背景續跑暫時無法啟動，已安排備援處理；這不代表預測已補存完成。'});
    }catch(error){if(active())setResume({key,busy:false,message:'',error:error.name==='AbortError'?'補存啟動回應逾時，是否已啟動仍待核對。':String(error.message||'背景補存暫時無法啟動')});}
    finally{clearTimeout(timer);if(resumeRequest.current===request)resumeRequest.current=null;}
  }
  return <section className="panel soccerReader" aria-label={`足球Tai888原盤 ${date}`}>
    <div className="soccerBoardHeading"><h2>Tai888 足球原盤｜{date}</h2><button type="button" className="secondary" disabled={!date||current?.loading} onClick={()=>setRevision(n=>n+1)}>{current?.loading?'讀取原盤中…':'更新原盤'}</button></div>
    <p className="soccerAvailability">{boardStatus()}</p>
    {periodSources.length>0&&<p className="soccerAvailability" style={{whiteSpace:'pre-line'}}>Reader 時間（台灣）{"\n"}{sourceLabels.join('\n')}</p>}
    {(legacy||waitingForSource)&&<div className="soccerAvailability" role="status">
      {legacy&&<>舊版 Reader 只記錄掃描時間，無法確認盤口何時更新。這些報價僅供歷史查閱。<br/></>}
      {message&&<strong>{message}</strong>}
      {!message&&savedVersions.length>0&&<>存檔版本為 Reader {savedVersions.join('、')}，目前安裝版本請看讀盤電腦。<br/></>}
      {!message&&waitingForSource&&'尚未收到新水位。'}
      {!message&&waitingForSource&&<>
        {savedVersions.some(version=>!readerNeedsUpgrade(version))
          ?'等待泰8足球原盤重新載入。若持續未更新，'
          :<>若使用 Reader 2.1.91 或更早版本，請升級至 {READER_VERSION}。</>}
        重新整理泰8足球分頁後按「立即同步」。若 R 顯示保護中，請先完成操作再按「修復讀取」。
      </>}
      <br/><SoccerReaderDownload/>
    </div>}
    {periodBindingMessages.length>0&&<div className="soccerAvailability" role="status" aria-label="全場期間核對原因">{periodBindingMessages.map(message=><p key={message}>{message}</p>)}</div>}
    {resumeCurrent&&(resumeCurrent.message||resumeCurrent.error)&&<p className="soccerAvailability" role="status" aria-label="盤口預測補存狀態">{resumeCurrent.error?`補存未確認：${resumeCurrent.error}`:resumeCurrent.message}</p>}
    <details className="soccerDetails soccerReaderDetails"><summary>原盤明細與同步工具{games.length?`｜${games.length} 場・賽前 ${currentCount} 筆`:''}</summary>
    {data&&(games.length>0||periodSources.length>0)&&<div className="soccerAvailability"><button type="button" className="secondary" disabled={resumeCurrent?.busy||current?.loading} onClick={resumeCapture}>{resumeCurrent?.busy?'正在啟動補存…':'補存盤口預測'}</button></div>}
    {showDownload&&!legacy&&!waitingForSource&&<SoccerReaderDownload/>}
    {games.length>0&&<p className="soccerAvailability">只列出 3 分鐘內讀取且已配對的賽前讓球與大小。{data?.sourceClocks?'以頁面載入或盤口重繪時間計算盤齡，重新掃描不會延長有效時間。':'讀盤時間指 Reader 擷取畫面的時間。'}足球結算規格與模型仍在驗證。</p>}
    {games.map((game,index)=>{
      const {current:prices,saved,moneyline}=boards[index];
      const match = game.matchStatus === 'MATCHED' && scheduleGames.find(item =>
        item.id === game.officialGameId && item.league === league.toLowerCase() && item.date === date);
      const team = side => match ? soccerTeamLabel(match[side],game[side+'Raw']) : name(game[side+'Raw']);
      return <div className="soccerQuoteGame" key={`${game.boardTime}:${game.homeCode}:${game.awayCode}:${index}`}><h3>{team('home')}（主）對 {team('away')}（客）</h3><p className="soccerAvailability">{date} {game.boardTime}（台灣）｜{game.matchStatus==='MATCHED'?'來源賽程初步配對，完整性待核對':'場次待核對'}{game.prestart?'':'｜非已確認賽前盤'}</p>
      {game.markets.length===0&&<p className="soccerAvailability">此版本沒有開放盤口；已保留來源場次紀錄。</p>}
      {prices.map((row,i)=>readerPrice(row,i,now))}
      {saved.length>0&&<details className="soccerDetails"><summary>歷史與待核對盤口（非現盤）｜{saved.length} 筆</summary>
        {saved.map((row,i)=>readerPrice(row,i,now))}</details>}
      {moneyline.length>0&&<details className="soccerDetails"><summary>獨贏原始紀錄｜{moneyline.length} 筆</summary>
        {moneyline.map((row,i)=>readerPrice(row,i,now))}</details>}
    </div>;})}
    </details>
  </section>;
}
