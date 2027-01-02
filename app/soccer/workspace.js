'use client';
import { useEffect,useState } from 'react';
import { buildSoccerRanking,SOCCER_RANK_MARKETS } from '../../lib/soccer/ranking.js';
import { soccerReaderPricesMatch } from '../../lib/soccer/reader-price-check.js';
import { soccerTeamLabel } from '../../lib/soccer/team-labels.js';
import { SoccerRecordProvider,SoccerRecordButton,SoccerSavedDirection,SoccerBetRecords,useSoccerRecordLedger } from './bet-records.js';
import { soccerValidationArtifacts } from '../../lib/soccer/validation-frozen.js';
import { soccerHalfTimeArtifacts } from '../../lib/soccer/half-time-frozen.js';
import { SoccerCalibrationPanel } from './calibration-panel.js';
import { SoccerForwardValidationPanel } from './forward-validation-panel.js';
import { SoccerModelFamilyPanel } from './model-family-panel.js';
import { soccerHighScoreCandidates } from '../../lib/soccer/league-bet-status.js';
const num=v=>Number.isFinite(v)?v.toFixed(2):'—';
const taipeiClock=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
const time=v=>Number.isFinite(Date.parse(v))?taipeiClock.format(new Date(v)):'—';
function QuoteTime({observedAt,now}){
  const seconds=Math.floor((now-Date.parse(observedAt))/1000);
  if(!Number.isFinite(seconds)||seconds<0)return <p>原盤時間待核對</p>;
  const age=seconds<60?`${seconds} 秒前`:seconds<3600?`${Math.floor(seconds/60)} 分 ${seconds%60} 秒前`
    :seconds<86400?`${Math.floor(seconds/3600)} 小時 ${Math.floor(seconds/60)%60} 分前`:`${Math.floor(seconds/86400)} 天前`;
  return <p>原盤時間 <time dateTime={observedAt}>{time(observedAt)}</time>（台灣）｜{age}</p>;
}
function matchTeam(game,side){
  return soccerTeamLabel(game[side],game.readerTeamNames?.[side]);
}
function matchTitle(game){
  return `${matchTeam(game,'home')}（主）對 ${matchTeam(game,'away')}（客）`;
}
function rankingPickLabel(game,quote){
  if(quote.kind==='HANDICAP'&&['home','away'].includes(quote.side)){
    return `${matchTeam(game,quote.side)}（${quote.side==='home'?'主隊':'客隊'}）`;
  }
  if(quote.kind==='TOTAL'&&['over','under'].includes(quote.side)){
    return `${quote.side==='over'?'大球':'小球'}（兩隊總進球）`;
  }
  return '方向待確認';
}
export function SoccerValidationPanel({league}){
  const validation=soccerValidationArtifacts(),research=validation.leagues[league];
  const halfTime=soccerHalfTimeArtifacts()?.leagues?.[league]?.diagnostic;
  return <section className="panel"><h2>{league==='ucl'?'歐冠':'英超'}｜模型驗證</h2><p>逐年只使用更早的資料選參數；以下為事後取得資料的診斷，並非實際下注績效。</p><div className="soccerTableWrap"><table className="soccerAuditTable"><thead><tr><th>年份</th><th>覆蓋場數</th><th>低比分模型誤差</th><th>獨立模型誤差</th><th>差異區間</th></tr></thead><tbody>{(research?.folds||[]).map(f=><tr key={f.testYear}><td>{f.testYear}</td><td>{f.metrics.count}／{f.metrics.total}</td><td>{num(f.metrics.logLoss)}</td><td>{num(f.referenceMetrics.logLoss)}</td><td>{f.comparison.interval?`${f.comparison.interval.lower.toFixed(4)} ～ ${f.comparison.interval.upper.toFixed(4)}`:'樣本不足'}</td></tr>)}</tbody></table></div><p>誤差採 1X2 Log Loss，越低越好。各年度尚未呈現一致改善；全場與上半場、人員影響及足球結算仍需分別驗收。</p>
    <div className="soccerCalibrationGroup"><h3>全場｜逐年分事件校準</h3>{(research?.folds||[]).map(f=><SoccerCalibrationPanel key={f.testYear} league={league} period="FT" label={`${f.testYear} 年診斷`} audit={f.metrics?.probabilityAudit}/>)}</div>
    <div className="soccerCalibrationGroup"><h3>上半場｜分事件校準</h3><SoccerCalibrationPanel league={league} period="HT" label={halfTime?.period?`${halfTime.period} 年診斷`:'研究診斷'} audit={halfTime?.metrics?.probabilityAudit}/></div>
    <SoccerForwardValidationPanel league={league}/>
    <SoccerModelFamilyPanel league={league}/>
    <p>模型驗證持續收集。預測 S 使用現有資料與模型情境；正式模型驗收狀態另行保留。球員、原盤與分析版本的依據可在各場分析結果內查閱。</p><a href="/soccer/specification">完整分析規格 2.2</a></section>;
}
export function SoccerRanking({games,rankingGames,states,run,now=Date.now(),externalBusy=false,onShowResults,readProgress,onRetryReads}){
  const [view,setView]=useState('ranking'),[filter,setFilter]=useState('all');
  const ledger=useSoccerRecordLedger();
  if(ledger?.status!=='ready')return <section className="panel soccerRanking" aria-label="足球分析排名"><h2>足球分析排名</h2><p role="status">{ledger?.status==='failed'?'下注紀錄讀取失敗，排名待核對。':'正在核對已下注方向…'}</p></section>;
  const options={now,market:filter,includePrevious:true,records:ledger.directionRecords??ledger.records,pending:ledger.pending};
  const ranking=buildSoccerRanking(games,states,options),entries=view==='order'?ranking.order:ranking.entries;
  const watch=view==='order'?ranking.watchOrder:ranking.watchEntries;
  const liveIds=new Set(games.map(game=>game.id));
  const fixtures=rankingGames?.filter(g=>g.league===ledger.league && g.status==='scheduled' && Date.parse(g.startTime)>now)??games;
  // Only the existing validated historical projection can populate the paused
  // list. Never merge these entries into live candidates, alerts or actions.
  // A market can move or partially close before the saved head is updated.
  // Use the same whole-fixture price check that vetoes the live ranking.
  const paused=fixtures.filter(g=>{
    if(!liveIds.has(g.id))return true;
    const data=states[g.id]?.data;
    return rankingGames && data?.publishedCurrent===true && !soccerReaderPricesMatch(g,data,now);
  });
  const pausedIds=new Set(paused.map(g=>g.id));
  let history=ranking;
  if(paused.length){
    const readOnly={...states};
    for(const game of paused){
      const state=states[game.id];
      if(state?.data)readOnly[game.id]={...state,data:{...state.data,publishedCurrent:false}};
    }
    history=buildSoccerRanking(fixtures,readOnly,options);
  }
  const prior=view==='order'?history.previousOrder:history.previousEntries;
  const waiting=e=>rankingGames && (pausedIds.has(e.game.id)||states[e.game.id]?.data?.publishedCurrent!==true
    ||!e.game.readerPrices?.some(q=>q.kind===e.quote.kind&&q.period===e.quote.period&&Date.parse(q.observedAt)<=now&&now-Date.parse(q.observedAt)<180000));
  const held=prior.filter(waiting),previous=prior.filter(e=>!waiting(e));
  const previousWatch=previous.filter(entry=>entry.watchOnly).length;
  const incomplete=readProgress&&readProgress.loaded<readProgress.total;
  const loading=incomplete&&readProgress.loaded+readProgress.failed<readProgress.total;
  const gameById=new Map(fixtures.map(game=>[game.id,game]));
  const rows=entries.map((entry,index)=>({game:entry.game,entry,index,marketKey:entry.marketKey,score:entry.score}));
  const addTicket=(record,saving)=>{
    const game=gameById.get(record.gameId),marketKey=record.period+':'+record.kind;
    if(!game||game.league!==record.league||(filter!=='all'&&filter!==marketKey))return;
    const quote=record.sourceQuote||record;
    rows.push({game,record,saving,marketKey,score:quote.predictionScore?.S??quote.qualification?.score});
  };
  for(const record of ledger.directionRecords??ledger.records){
    if(record.id&&record.status==='OPEN')addTicket(record,false);
  }
  const savedCount=rows.length-entries.length;
  for(const quote of ledger.submittedQuotes||[])addTicket(quote,true);
  const marketOrder=SOCCER_RANK_MARKETS.map(([key])=>key);
  const byGame=(a,b)=>Date.parse(a.game.startTime)-Date.parse(b.game.startTime)||a.game.id.localeCompare(b.game.id);
  if(view==='order')rows.sort((a,b)=>byGame(a,b)||marketOrder.indexOf(a.marketKey)-marketOrder.indexOf(b.marketKey));
  else rows.sort((a,b)=>(b.score??-1)-(a.score??-1));
  const groups=new Map();
  if(view==='order')for(const row of rows){
    if(!groups.has(row.game.id))groups.set(row.game.id,[]);
    groups.get(row.game.id).push(row);
  }
  const renderEntry=(e,i)=>{
    const watching=e.watchOnly===true,showMatch=watching||view!=='order';
    return <article className={watching?'soccerRankRow soccerWatchRow':'soccerRankRow'} key={e.stableKey}
      data-soccer-rank-key={watching?undefined:e.stableKey} data-soccer-watch-key={watching?e.stableKey:undefined}>
    {!watching&&<b aria-label={`方向第 ${i+1} 名`}>{i+1}</b>}
    <div className="soccerRankScore">{e.score==null?'—':e.score.toFixed(1)}<small>{e.prediction?'預測 S':'S 分數'}</small></div>
    <div className="soccerRankBody">{showMatch&&<h3>{matchTitle(e.game)}</h3>}<p className="soccerRankSelection">{watching?'上半觀察｜':'下注方向：'}{rankingPickLabel(e.game,e.quote)}</p>
      <p className="soccerRankPick">{e.market}｜{e.quote.label||e.quote.line}｜水位 {e.quote.water}</p>
      <QuoteTime observedAt={e.quote.provenance?.observedAt} now={now}/>
      <p>W {num(e.W==null?null:e.W*100)}%｜{e.prediction?'模型情境 R':'R'} {num(e.R==null?null:e.R*100)}%</p>
      {showMatch&&<time dateTime={e.game.startTime}>開賽時間 {time(e.game.startTime)}（台灣）</time>}
      <details className="soccerDetails soccerRankDetails"><summary>評分明細</summary>
        {e.quote.waterReview?.passed===true&&<p>
          {e.quote.waterReview.delta>0
            ? `水位減 ${num(e.quote.waterReview.delta)} 至 ${e.quote.waterReview.trialWater}，${e.quote.waterReview.secondaryTrial?'兩個模型均通過':'通過'}複核。`
            : '原水位通過兩個模型複核。'}排名顯示原盤分數。
        </p>}
        <p>{e.prediction?'依現有資料預測・完整模型誤差未驗證':'已通過目前盤口資格核對'}。</p></details>
    </div><div className="soccerRankActions"><SoccerRecordButton game={e.game} result={e.result} quote={e.quote}/><button className="mini secondary" disabled={externalBusy||['queued','loading'].includes(states[e.game.id]?.status)} onClick={()=>run(e.game)}>重新分析</button></div>
    </article>;
  };
  const renderRow=row=>{
    if(row.entry)return renderEntry(row.entry,row.index);
    const {game,record,saving,score}=row;
    return <article className="soccerRankRow" key={record.id||game.id+':'+record.key} data-soccer-receipt={saving?'pending':record.id}>
      <div/><div className="soccerRankScore">{Number.isFinite(score)?score.toFixed(1):'—'}<small>{saving?'送出時 S':'原注 S'}</small></div>
      <div className="soccerRankBody">{view!=='order'&&<><h3>{matchTitle(game)}</h3><time dateTime={game.startTime}>開賽時間 {time(game.startTime)}（台灣）</time></>}
        <p className="soccerRankSelection">{SOCCER_RANK_MARKETS.find(([key])=>key===row.marketKey)?.[1]}｜{rankingPickLabel(game,record)}</p>
        {!saving&&<><p><strong>已鎖定下注時的盤口與水位</strong></p>
          <QuoteTime observedAt={record.sourceQuote?.provenance?.observedAt??record.provenance?.observedAt??record.observedAt} now={now}/></>}
        {saving?<p role="status">正在確認下注｜原盤 {record.line}｜水位 {record.water}</p>:<SoccerSavedDirection ledger={ledger} record={record}/>}
      </div>
    </article>;
  };
  return <section className="panel soccerRanking" aria-label="足球分析排名"><div className="rankingViewTabs" aria-label="足球排名檢視"><button className={view==='ranking'?'active':''} aria-pressed={view==='ranking'} onClick={()=>setView('ranking')}>全部排名</button><button className={view==='order'?'active':''} aria-pressed={view==='order'} onClick={()=>setView('order')}>時間順序排名</button></div>
    <h2>{view==='order'?'時間順序排名':'全部排名'}</h2><div className="rankingViewTabs" aria-label="足球排名盤口篩選">{SOCCER_RANK_MARKETS.map(([key,label])=><button key={key} className={filter===key?'active':''} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label}</button>)}</div>
    {incomplete&&<div role="status"><p>{loading?'正在讀取已保存分析，':''}已載回 {readProgress.loaded}/{readProgress.total} 場{readProgress.failed>0&&`，${readProgress.failed} 場讀取失敗`}。</p>
      {readProgress.failed>0&&onRetryReads&&<button type="button" className="secondary" onClick={onRetryReads}>重試讀取</button>}</div>}
    {(!incomplete||entries.length>0||watch.length>0||previous.length>0)&&<p>{ranking.currentGames} 場分析有效｜{incomplete?'已載回範圍':'目前'} {entries.length} 個候選方向{watch.length>0&&`｜上半觀察 ${watch.length} 筆`}{savedCount>0&&`｜已下注 ${savedCount} 筆`}</p>}
    {view==='order'?[...groups.values()].map((gameRows,index)=>{
      const game=gameRows[0].game;
      return <section className="soccerOrderGame" key={game.id} aria-label={`第 ${index+1} 場`}><header className="soccerOrderGameHead"><div><span>第 {index+1} 場</span><strong>{matchTitle(game)}</strong></div><time dateTime={game.startTime}>開賽時間 {time(game.startTime)}（台灣）</time></header>{gameRows.map(renderRow)}</section>;
    }):rows.map(renderRow)}
    {watch.length>0&&<section className="soccerWatchList" aria-label="上半觀察">
      <h3>上半觀察</h3>
      <p>同隊全場讓球優先。以下上半盤不列入排名或提醒，仍可紀錄實際下注。</p>
      {watch.map(renderEntry)}
    </section>}
    {held.length>0&&<section className="soccerHeldRanking" aria-label="上次排名">
      <h3>上次排名 · 盤口待更新</h3>
      <p>以下是上次核對的盤線和分數，僅供查閱。新盤與分析核對後會自動更新。</p>
      {held.map((entry,index)=><article key={entry.stableKey} className="soccerRankRow" data-soccer-held-key={entry.stableKey}>
        <b>{index+1}</b><div className="soccerRankScore">{entry.score.toFixed(1)}<small>上次 S</small></div>
        <div className="soccerRankBody">
          <h3>{matchTitle(entry.game)}</h3>
          <time dateTime={entry.game.startTime}>開賽時間 {time(entry.game.startTime)}（台灣）</time>
          <p className="soccerRankSelection">{entry.watchOnly?'上半觀察｜':''}{entry.market}｜{rankingPickLabel(entry.game,entry.quote)}</p>
          <p className="soccerRankPick">{entry.quote.label||entry.quote.line}｜水位 {entry.quote.water}</p>
          <p>W {num(entry.W*100)}%｜模型情境 R {num(entry.R*100)}%</p>
          <QuoteTime observedAt={entry.observedAt} now={now}/>
        </div>
        <div className="soccerHeldLabel">待更新・僅供查閱</div>
      </article>)}
    </section>}
    {readProgress?.total===0&&!fixtures.length&&<p>目前範圍沒有未開賽場次。</p>}
    {readProgress?.total===0&&fixtures.length>0&&!held.length&&!rows.length&&<p>盤口待更新，暫無可顯示的已保存排名。</p>}
    {!incomplete&&readProgress?.total!==0&&!entries.length&&!watch.length&&!previous.length&&!held.length&&<div className="emptySmall"><p>目前沒有通過 S／W／R、盤口核對及適用複核的未下注方向。研究原盤仍可在「分析結果」查閱。</p>{onShowResults&&<button className="secondary" onClick={onShowResults}>查看全部分析分數</button>}</div>}
    {previous.length>0&&<details className="soccerDetails soccerHistoricalResult" key={`${ledger.league}:${view}:${filter}`}>
      <summary>歷史盤（非現盤）｜上次達標 {previous.length-previousWatch} 個方向{previousWatch>0&&`｜上次觀察 ${previousWatch} 筆`}</summary>
      <p>歷史盤不列入目前排名。已自行下注且盤口、水位相符，可按「紀錄實際下注」。</p>
      {previous.map(entry=><article key={entry.stableKey} className="soccerRankRow soccerHistoryRow" data-soccer-history-key={entry.stableKey}>
        <div aria-hidden="true"/><div className="soccerRankScore">{entry.score.toFixed(1)}<small>當時預測 S</small></div>
        <div className="soccerRankBody"><h3>{matchTitle(entry.game)}</h3>
          {entry.watchOnly&&<p className="soccerRankSelection">上半觀察｜同隊全場優先</p>}
          <p><strong>歷史盤</strong>｜{entry.market}｜{rankingPickLabel(entry.game,entry.quote)}｜{entry.quote.label||entry.quote.line}｜水位 {entry.quote.water}</p>
          <QuoteTime observedAt={entry.observedAt} now={now}/>
          <p>W {num(entry.W*100)}%｜模型情境 R {num(entry.R*100)}%</p>
          <p>開賽時間 <time dateTime={entry.game.startTime}>{time(entry.game.startTime)}</time>（台灣）</p>
        </div>
        <div className="soccerRankActions"><SoccerRecordButton game={entry.game} quote={entry.quote} historicalRevision={entry.recordRevision}/></div>
      </article>)}
    </details>}
    <p className="soccerAvailability">同場同隊讓球，兩盤都達標時全場優先，上半列入觀察。每場每個市場最多列一筆。先選未下注且達標的最高 W 原盤，水位複核未過就略過，不補下一筆。完整模型誤差未驗證。</p>
    {ranking.outdatedGames>0&&<p>{ranking.outdatedGames} 場賽前資料已過期或待核對，請重新核對。</p>}{!incomplete&&ranking.pendingGames>0&&<p>{ranking.pendingGames} 場尚無已核對的目前評分。</p>}
    <details className="soccerDetails"><summary>排序與評分說明</summary>
      <p>原盤及複核都需 S ≥ 7.2、W &gt; 0、模型情境 R &gt; 0，並核對場次、期間與盤口時效。原盤 W 相同時，依 R、固定盤口識別排序。</p>
      {ledger.league!=='ucl'&&<p>英超全場讓球先由兩個模型核對原水位。選定讓球方後，兩個模型再以水位減 0.06 複核。全場大球減 0.04，上半讓球方減 0.12。</p>}
      {ledger.league!=='epl'&&<p>歐冠上半讓球方和受讓方均以原水位減 0.20 複核，平手盤減 0.08。</p>}
      <p>複核只用來篩選。排名、紀錄及結算保留原水位。全部排名依原盤 S、W、R 排序。時間順序排名依開賽時間分場，同場依全場讓球、全場大小、上半讓球、上半大小排列。</p>
    </details>
  </section>;
}
export default function SoccerWorkspace({games,rankingGames,states,run,league,date,children,analysisReady=true,coverageComplete=true,reminderReady=true,reminderOnly=false,onHighScoreStatusChange,externalBusy=false,readProgress,onRetryReads}){
  const [view,setView]=useState('board'),[,setClockTick]=useState(0);
  // A newly received proof can be newer than the last timer tick. Validate it
  // against this render's real clock; the timer only refreshes idle screens.
  const now=Date.now();
  useEffect(()=>{const timer=setInterval(()=>setClockTick(value=>value+1),10000);return()=>clearInterval(timer);},[]);
  const name=league==='ucl'?'歐冠':'英超';
  const ledgerGames=rankingGames??games;
  const dates=[...new Set([date,...ledgerGames.map(g=>g.date)])].sort();
  const reminder=games.length||onHighScoreStatusChange?soccerHighScoreCandidates(games,states,{league,date,through:dates.at(-1),now,analysisReady,coverageComplete,reminderReady}):null;
  return <SoccerRecordProvider gameIds={ledgerGames.map(game=>game.id)} visibleView={reminderOnly?null:view} league={league} date={dates[0]} through={dates.at(-1)} dates={dates} summaryDate={date} candidates={reminder?.candidates||[]} previousEntries={reminder?.previousEntries} historyReady={reminder?.historyReady} partialAnalysis={reminder?.partialAnalysis} analysisReady={reminder?.analysisReady??analysisReady} onHighScoreStatusChange={onHighScoreStatusChange}>{!reminderOnly&&<><nav className="mainTabs soccerWorkspaceTabs" aria-label="足球主站功能">{[['board','盤口'],['results','分析結果'],['ranking','排名'],['records','下注紀錄'],['data','賽程與球員'],['validation','模型驗證']].map(([key,label])=><button key={key} className={view===key?'active':''} aria-pressed={view===key} onClick={()=>setView(key)}>{label}</button>)}</nav>
    {view==='ranking'&&<SoccerRanking games={games} rankingGames={rankingGames} states={states} run={run} now={now} externalBusy={externalBusy} readProgress={readProgress} onRetryReads={onRetryReads} onShowResults={()=>setView('results')}/>}
    {view==='records'&&<SoccerBetRecords/>}
    {view==='results'&&<section className="panel"><h2>{name}｜分析結果</h2><p>已載入分析 {games.filter(g=>states[g.id]?.data).length}／{games.length} 場。展開各場查看八方向原盤、比分研究與核對紀錄。</p></section>}
    {view==='validation'&&<SoccerValidationPanel league={league}/>}
    <div hidden={['ranking','records','validation'].includes(view)} className={view==='results'?'soccerResultsView':''}>
      {children}
    </div>
  </>}</SoccerRecordProvider>;
}
