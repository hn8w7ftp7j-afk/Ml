'use client';
import { createContext,useContext,useEffect,useRef,useState } from 'react';
import { soccerReaderPricesMatch } from '../../lib/soccer/reader-price-check.js';
import { SoccerMarketDirections, SoccerHalfTimeResearch, SoccerProvisionalMarketResearch } from './market-panel.js';
import { SoccerDeferredDetails } from './deferred-details.js';
import { SoccerManualSimulation } from './manual-simulation-panel.js';
import { SoccerWorkloadPanel } from './workload-panel.js';
import { SoccerTeamXgPanel } from './team-xg-panel.js';
import { SoccerModelDevelopmentPanel } from './model-development-panel.js';
import { SoccerMinutesV2Coverage } from './minutes-v2-coverage.js';
import { SoccerPrematchInputsPanel } from './prematch-inputs-panel.js';
import SoccerWorkspace from './workspace.js';
import { buildSoccerRanking } from '../../lib/soccer/ranking.js';
import { SOCCER_ALL_LEAGUE_STORAGE, validateSoccerAnalysisPayload, soccerSavedAnalysisState, findSoccerBackgroundJob, soccerBackgroundStates } from '../../lib/soccer/background-client.js';

const Context=createContext(null);
// Allow the 60-second analysis route to finish and deliver its response.
const analysisRequestTimeoutMs=65000;
const interruptedResponse=()=>Object.assign(Error('分析回應中斷'),{responseUnconfirmed:true});
const matchCardHeaders={Accept:'application/vnd.soccer.match-card+json'};
const clock=v=>v?new Date(v).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'—';
const pct=v=>Number.isFinite(v)?`${(v*100).toFixed(1)}%`:'—';
const reasons={MATCH_ALREADY_STARTED:'比賽已開始',HALF_TIME_MODEL_UNVERIFIED:'上半場模型未驗證',SCORE_MODEL_UNAVAILABLE:'比分模型不適用',MATCHED_READER_QUOTE_MISSING:'缺少已配對原盤',READER_QUOTE_STALE:'原盤已逾期',SOCCER_PERIOD_SETTLEMENT_REBATE_UNVERIFIED:'期間、派彩及退水適用條件待核對',SOCCER_MODEL_NOT_PROMOTED:'研究模型尚未正式驗收'};
const names={HANDICAP_HOME:'主隊讓球',HANDICAP_AWAY:'客隊讓球',TOTAL_OVER:'大球',TOTAL_UNDER:'小球'};
const lineupChanges={LINEUP_PUBLISHED:'先前名單不完整，目前已取得先發 11 人',LINEUP_CHANGED:'先發人選有變動',UNCHANGED:'先發人選相同',LINEUP_COVERAGE_INCOMPLETE:'目前名單仍不完整，無法判定換人'};
const shareText=o=>o.winFraction===1?'全贏':o.lossFraction===1?'全輸':o.pushFraction===1?'走盤':`${o.winFraction?`贏 ${(o.winFraction*100).toFixed(0)}%`:`輸 ${(o.lossFraction*100).toFixed(0)}%`}／走 ${(o.pushFraction*100).toFixed(0)}%`;
const analysisLabels={NOT_STARTED:'待分析',PROCESSING:'處理中',COMPLETED:'比分研究完成',INSUFFICIENT_DATA:'資料不足',FAILED:'失敗',UNVERIFIED:'待重新核對'};
const qaLabels={PASS:'資料核對通過',WARN:'有待核對項目',BLOCKED:'資料檢核阻擋'};
const observationLabels={AVAILABLE:'資料已取得',PARTIAL:'資料部分取得',UNKNOWN:'資料待補'};
const usageLabels={USED_BASELINE:'已用於研究基準',OBSERVED_ONLY:'僅供觀測，未納入模型',NOT_AVAILABLE:'尚未納入模型'};
// This checks a recent read-time receipt, not the historical publication flag.
// Conservatively add the entire client request age to the server clock. This
// includes transport/processing latency, so a delayed receipt cannot extend it.
export function soccerResearchIsCurrent(state,now=Date.now()){
  const data=state?.data,status=Object.hasOwn(state||{},'currentResearch')?state.currentResearch:data?.currentResearch;
  const receivedAt=state?.currentResearchReceivedAt,requestedAt=state?.currentResearchRequestedAt,checkedAt=Date.parse(status?.checkedAt||''),deadline=Date.parse(status?.validUntil||''),observedAt=Date.parse(data?.observedAt||'');
  const elapsed=now-requestedAt;
  return Boolean(state?.status==='done'&&data?.analysisStatus==='COMPLETED'&&status?.publishedCurrent===true&&status.reason==='ACTIVE'
    &&typeof data.revision==='string'&&status.revision===data.revision&&status.analysisRunId===data.analysisRunId
    &&status.formalScoringEnabled===false&&status.executable===false
    &&Number.isFinite(receivedAt)&&Number.isFinite(requestedAt)&&requestedAt<=receivedAt&&receivedAt<=now&&Number.isFinite(checkedAt)&&Number.isFinite(deadline)
    &&elapsed>=0&&elapsed<=45000&&checkedAt+elapsed<deadline
    &&Number.isFinite(observedAt)&&observedAt<=checkedAt+elapsed+5000&&checkedAt+elapsed-observedAt<180000);
}
function predictionQuoteCounts(result) {
  const quotes = (result?.directions || []).flatMap(direction => direction.quotes || []);
  return { total: quotes.length, scored: quotes.filter(q => q.predictionScore?.status === 'PREDICTION_SCORE_AVAILABLE'
    && Number.isFinite(q.predictionScore.S)).length };
}
function savedPredictionHistory(body) {
  if (body.historicalPredictionReadFailed === true) return { historicalPredictionReadFailed: true };
  return { historicalPrediction: body.historicalPrediction || null, historicalPredictionReadFailed: false };
}
function validatedCurrentReplacement(body,game){
  if(body.currentVersion==null)return null;
  const d=body,status=d.currentResearch;
  const replacement=soccerSavedAnalysisState(d,game,Date.now());
  if(replacement)Object.assign(replacement,savedPredictionHistory(d));
  const embedded=replacement?.data?.currentResearch,run=d.currentRun;
  const receiptFields=['revision','analysisRunId','checkedAt','validUntil','publishedCurrent','reason','analysisStatus','selectionResult','formalScoringEnabled','executable'];
  if(!replacement?.data||status.publishedCurrent!==true||status.reason!=='ACTIVE'||status.analysisStatus!=='COMPLETED'||status.selectionResult!=='RESEARCH_SHADOW'
    ||!/^[a-f0-9]{64}$/.test(status.revision||'')||!/^[1-9]\d*$/.test(String(status.qualificationVersion||''))||!/^\d+$/.test(String(status.quoteGeneration??''))
    ||replacement.data.analysisRunId!==status.analysisRunId||replacement.data.revision!==status.revision
    ||String(replacement.data.qualificationVersion)!==String(status.qualificationVersion)
    ||String(replacement.data.quoteGeneration)!==String(status.quoteGeneration)
    ||run?.revision!==status.revision||run.analysisRunId!==status.analysisRunId||run.analysisStatus!=='COMPLETED'||run.publishedCurrent!==true
    ||String(run.requestSeq)!==String(status.qualificationVersion)||String(run.quoteGeneration)!==String(status.quoteGeneration)||run.validUntil!==status.validUntil
    ||replacement.data.validUntil!==status.validUntil||replacement.data.qualificationValidUntil!==status.validUntil
    ||embedded&&(receiptFields.some(key=>embedded[key]!==status[key])||String(embedded.qualificationVersion)!==String(status.qualificationVersion)||String(embedded.quoteGeneration)!==String(status.quoteGeneration)))throw Error('CURRENT_REPLACEMENT_UNVERIFIED');
  return replacement;
}
function terminalReceiptMatches(game,state,expected){
  const data=state?.data,status=state?.currentResearch;
  return expected?.status==='saved' && state?.status==='done' && data?.persisted===true && data.publishedCurrent===true
    && savedScope(state)===scopeKey(game) && expected.analysisRunId===data.analysisRunId && expected.revision===data.revision
    && !state.recoveryError && !state.historicalPredictionReadFailed && Object.hasOwn(state,'historicalPrediction')
    && status?.analysisStatus==='COMPLETED' && status.selectionResult==='RESEARCH_SHADOW'
    && /^[1-9]\d*$/.test(String(data.qualificationVersion||'')) && String(status.qualificationVersion)===String(data.qualificationVersion)
    && /^\d+$/.test(String(data.quoteGeneration??'')) && String(status.quoteGeneration)===String(data.quoteGeneration)
    && data.validUntil===status.validUntil && data.qualificationValidUntil===status.validUntil && soccerResearchIsCurrent(state);
}
const scopeKey=game=>`${game.league}:${game.date}:${game.id}`;
function savedScope(state){
  const data=state?.data;
  return data?`${data.league}:${data.date}:${data.gameId}`:state?.savedHeadScope;
}
function savedReadStatus(game,state){
  const scope=savedScope(state);
  if(scope&&scope!==scopeKey(game))return 'RECOVERING';
  if(state?.historicalPredictionReadFailed||state?.recoveryError&&!state.data&&(!state.status||['error','unconfirmed'].includes(state.status)))return 'RECOVERY_FAILED';
  return scope&&state.status?null:'RECOVERING';
}
export function soccerAnalysisPresentation(state,now=Date.now(),game=null){
  // Historical storage and live candidate authority are separate facts. A
  // finished game's saved prematch result does not need fresh Reader authority.
  const started=game&&(['live','final'].includes(game.status)||game.status==='scheduled'&&Date.parse(game.startTime)<=now);
  const data=state?.data,original=data?.evidence?.game;
  // Until the first head read settles, an absent local state says nothing
  // about whether Production has a saved analysis for this game.
  if(game&&!state?.status){
    const failed=savedReadStatus(game,state)==='RECOVERY_FAILED';
    return {analysisStatus:failed?'RECOVERY_FAILED':'RECOVERING',
      analysisLabel:failed?'已保存分析讀取失敗':'正在讀取已保存分析',
      selectionResult:null,selectionLabel:'尚待核對',current:false};
  }
  const savedHistory=started&&state?.status==='done'&&data?.persisted===true&&data.analysisStatus==='COMPLETED'
    &&data.gameId===game.id&&data.league===game.league&&data.date===game.date
    &&original?.id===game.id&&original?.sourceId===game.sourceId&&original?.league===game.league&&original?.date===game.date
    &&Number.isFinite(Date.parse(data.observedAt))&&Number.isFinite(Date.parse(game.startTime))
    &&(data.status==='RESEARCH_ONLY'&&Date.parse(data.observedAt)<Date.parse(game.startTime)
      ||data.status==='POSTSTART_AUDIT'&&Date.parse(data.observedAt)>=Date.parse(game.startTime));
  if(savedHistory)return{analysisStatus:'HISTORICAL',analysisLabel:data.status==='POSTSTART_AUDIT'?'賽後資料已保存':'賽前分析已保存',selectionResult:null,selectionLabel:'歷史查閱・不列排名',current:false};
  if(started&&!data&&!['queued','loading','error'].includes(state?.status))return{analysisStatus:'CLOSED',analysisLabel:'未載入已保存分析',selectionResult:null,selectionLabel:'已開賽・不列排名',current:false};
  let analysisStatus='NOT_STARTED';
  if(['queued','loading'].includes(state?.status))analysisStatus='PROCESSING';
  else if(state?.status==='unconfirmed')analysisStatus='UNVERIFIED';
  else if(state?.status==='error')analysisStatus=state.analysisStatus==='INSUFFICIENT_DATA'?'INSUFFICIENT_DATA':'FAILED';
  else if(state?.status==='done')analysisStatus=state.data?.analysisStatus==='INSUFFICIENT_DATA'?'INSUFFICIENT_DATA':soccerResearchIsCurrent(state,now)?'COMPLETED':'UNVERIFIED';
  const current=analysisStatus==='COMPLETED';
  const selectionResult=current&&analysisStatus==='COMPLETED'&&state.data?.selectionResult==='RESEARCH_SHADOW'?'RESEARCH_SHADOW':null;
  const poststartAudit=current&&state?.data?.status==='POSTSTART_AUDIT';
  const predictionMode=current&&state?.data?.status==='RESEARCH_ONLY'&&state.data.predictionContext?.mode==='PREDICTION';
  let analysisLabel=poststartAudit?'賽後核對完成':analysisLabels[analysisStatus];
  if(predictionMode){
    const {total,scored}=predictionQuoteCounts(data);
    analysisLabel=total ? `本次盤口已評分 ${scored}／${total} 筆` : '等待可評分盤口';
  }
  return{analysisStatus,analysisLabel,selectionResult,selectionLabel:poststartAudit?'歷史查閱':predictionMode?'依現有資料預測':selectionResult?'研究中':'尚無結果',current};
}
export function soccerAnalysisCounts(games,states,now=Date.now()){
  const counts={total:games.length,candidates:0,waiting:0,restoring:0,recoveryFailed:0,processing:0,completed:0,insufficient:0,failed:0,research:0,historical:0};
  for(const game of games){const view=soccerAnalysisPresentation(states[game.id],now,game);if(view.analysisStatus==='RECOVERING')counts.restoring++;else if(view.analysisStatus==='RECOVERY_FAILED')counts.recoveryFailed++;else if(['HISTORICAL','CLOSED'].includes(view.analysisStatus))counts.historical++;else if(view.analysisStatus==='PROCESSING')counts.processing++;else if(view.analysisStatus==='FAILED')counts.failed++;else if(view.analysisStatus==='INSUFFICIENT_DATA')counts.insufficient++;else if(view.analysisStatus==='COMPLETED')counts.completed++;else counts.waiting++;if(view.selectionResult==='RESEARCH_SHADOW')counts.research++;}
  if(Object.values(states).some(state=>state?.data?.predictionContext?.mode==='PREDICTION'))
    counts.candidates=new Set(buildSoccerRanking(games,states,{now}).entries.map(entry=>entry.game.id)).size;
  return counts;
}
export function SoccerRequirementDetails({audit}){
  const layers=Array.isArray(audit?.layers)?audit.layers:[];
  return <details className="soccerDetails soccerRequirementDetails"><summary>六層分析依據與缺口</summary><p className="soccerAvailability">資料已取得不代表已納入模型；研究基準的計算也不代表正式驗收通過。</p>{layers.length?layers.map(layer=><section className="soccerRequirementLayer" key={layer.key}><h4>{layer.title}</h4><ul>{(layer.items||[]).map(item=><li key={item.key}><div className="soccerRequirementRow"><strong>{item.label}</strong><span className={`soccerEvidenceStatus ${item.status||'UNKNOWN'}`}>{observationLabels[item.status]||observationLabels.UNKNOWN}</span></div><p className="soccerRequirementUsage">{usageLabels[item.modelUsage]||usageLabels.NOT_AVAILABLE}</p>{item.reason&&<p className="soccerRequirementReason">{/^[A-Z][A-Z0-9_]+$/.test(item.reason)?'來源或適用範圍仍待核對。':item.reason}</p>}</li>)}</ul></section>):<p className="soccerAvailability">此歷史版本尚未保存六層核對結果，請重新核對取得目前資料。</p>}<p className="soccerAvailability"><a href="/soccer/specification">查看完整分析規格 2.2</a></p></details>;
}
export function SoccerSourceDocumentReceipt({evidence,game}){
  const receipt=evidence?.sourceDocumentArchive;
  const recordedAt=Date.parse(receipt?.recordedAt||''),fetchedAt=Date.parse(receipt?.fetchedAt||''),kickoffAt=Date.parse(game?.startTime||'');
  const bound=Boolean(receipt&&receipt.gameId===game?.id&&receipt.league===game?.league
    &&receipt.contentHash===evidence?.source?.contentHash&&/^[a-f0-9]{64}$/.test(receipt.receiptId||'')
    &&/^[a-f0-9]{64}$/.test(receipt.contentHash||'')&&Number.isFinite(recordedAt)&&Number.isFinite(fetchedAt)
    &&receipt.fetchedAt===evidence?.source?.fetchedAt&&fetchedAt<=recordedAt);
  const archived=bound&&receipt.status==='ARCHIVED'&&receipt.persisted===true
    &&receipt.representation==='NORMALIZED_JSON_DOCUMENT'&&receipt.normalizedDocumentHashRecomputed===true
    &&receipt.rawSourceHashRecomputed===false;
  const pregame=archived&&receipt.prematchReceipt===true&&receipt.timingStatus==='PREGAME_DATABASE_RECEIPT'
    &&Number.isFinite(kickoffAt)&&recordedAt<kickoffAt;
  const publishedAt=Date.parse(receipt?.sourcePublishedAt||'');
  return <div className="soccerAvailability" role="status" aria-label="來源保存狀態">
    {archived?<><p><strong>來源資料已保存</strong></p><p>資料庫收到時間：{clock(receipt.recordedAt)}{pregame?'｜賽前收到':''}。</p><p>來源公布時間：{Number.isFinite(publishedAt)&&publishedAt<=fetchedAt?clock(receipt.sourcePublishedAt):'尚無可核對資料'}。</p><p>保存的是本次取得並解析的來源資料，未保存原始傳輸內容。保存收據不代表更早的公布時點或正式評分已通過核對。</p></>
      :!receipt?<p>此版本尚無來源保存收據，無法確認來源資料是否已保存。</p>
      :receipt.status==='UNAVAILABLE'?<p>本次來源資料未完成保存，請重新核對。</p>
      :<p>來源保存收據未通過本場核對，無法確認來源資料是否已保存。</p>}
  </div>;
}
export function SoccerPersonnelResearch({prediction,research,baseline,league,analysisCutoff}){
  const decimal=(value,digits=3)=>Number.isFinite(value)?value.toFixed(digits):'—';
  const count=value=>Number.isInteger(value)&&value>=0?value:null;
  const unavailableAtCutoff=research?.status==='NOT_AVAILABLE_AT_CUTOFF'||research?.reason==='PERSONNEL_ARTIFACT_NOT_AVAILABLE_AT_CUTOFF';
  const available=Boolean(research&&!unavailableAtCutoff&&/^[a-f0-9]{64}$/.test(research.artifactHash||'')
    &&research.defaultDistribution==='UNCHANGED_BASELINE'&&research.challengerDisplayOnly===true&&research.formalEnabled===false);
  const cutoff=Date.parse(analysisCutoff||''),observed=Date.parse(prediction?.personnelObservation?.fetchedAt||''),modelCutoff=Date.parse(prediction?.cutoff||''),trainedThrough=Date.parse(prediction?.trainedThrough||'');
  const valuesValid=value=>[value?.homeRate,value?.awayRate].every(rate=>Number.isFinite(rate)&&rate>0)
    &&['home','draw','away'].every(key=>Number.isFinite(value?.outcomes?.[key])&&value.outcomes[key]>=0&&value.outcomes[key]<=1);
  const current=Boolean(available&&research.status==='RESEARCH_CHALLENGER_AVAILABLE'&&prediction&&prediction.league===league
    &&prediction.period==='REGULATION_FT'&&prediction.mode==='CURRENT_PREMATCH'&&prediction.status==='RESEARCH_ONLY'
    &&prediction.formalEnabled===false&&prediction.executable===false&&prediction.personnelObservation?.availability==='OBSERVED_PREMATCH_XI'
    &&/^[a-f0-9]{64}$/.test(prediction.personnelObservation?.sourceHash||'')&&valuesValid(prediction)
    &&[cutoff,observed,modelCutoff,trainedThrough].every(Number.isFinite)&&observed<=cutoff&&modelCutoff<=cutoff&&trainedThrough<=cutoff);
  const messages={PERSONNEL_ARTIFACT_NOT_AVAILABLE_AT_CUTOFF:'此分析時間尚無可用的人員研究版本，不帶入較晚模型或研究數字。',
    PERSONNEL_XI_INCOMPLETE:'兩隊先發尚未完整核對，本場不計算人員研究進球率。',PERSONNEL_PREMATCH_LINEUP_UNVERIFIED:'兩隊賽前先發尚未完整核對，本場不計算人員研究進球率。',
    PERSONNEL_PLAYER_NOT_TRAINED:'目前先發含缺少訓練資料的球員，本場不猜測球員影響。',PERSONNEL_CLUB_NOT_TRAINED:'本場球隊不在可用的人員訓練範圍。',SOCCER_TEAM_NOT_TRAINED:'本場球隊不在可用的比分訓練範圍。',
    PERSONNEL_XI_SOURCE_UNVERIFIED:'先發來源尚未通過核對，暫不計算本場人員機率。',PERSONNEL_XI_IDENTITY_INVALID:'先發球員身分尚未通過核對，暫不計算本場人員機率。',
    PERSONNEL_PREMATCH_AVAILABILITY_UNVERIFIED:'尚無符合分析時間的有效賽前先發觀察，暫不計算本場人員機率。',NOT_A_PREMATCH_SNAPSHOT:'賽後資料不補算本場賽前人員機率。',
    SCORE_MODEL_UNAVAILABLE:'本場缺少適用的比分基準，無法計算人員研究。',PERSONNEL_MODEL_NOT_APPLICABLE:'本場尚無適用的人員研究版本。'};
  const message=unavailableAtCutoff?messages.PERSONNEL_ARTIFACT_NOT_AVAILABLE_AT_CUTOFF:!research?'此歷史版本尚未保存先發人員研究，請重新核對目前資料。'
    :messages[research.reason]||'本場的人員、模型範圍或分析時間尚未完整核對，暫不顯示人員研究機率。';
  const validation=available?research.validation:null,diagnostic=available?research.diagnostic:null,collection=available?research.collection:null;
  const common=count(validation?.commonCount),population=count(validation?.originalPopulation);
  const paired=common>0&&population>=common&&validation?.reference?.count===common&&validation?.challenger?.count===common;
  const diagnosticCount=count(diagnostic?.count),diagnosticSample=count(diagnostic?.sample);
  const diagnosticPaired=diagnosticCount>0&&diagnosticSample>=diagnosticCount&&diagnostic?.baseline?.count===diagnosticCount;
  const interval=diagnostic?.comparison?.interval;
  return <details className="soccerDetails soccerPersonnelResearch"><summary>先發人員模型研究</summary>
    <p className="soccerAvailability">估計先發組合與進球率的關聯；僅供研究比較，尚未估計傷停、預計分鐘、替補差距或因果影響。</p>
    {current?<div className="soccerTableWrap"><table className="soccerAuditTable"><caption>本場全場比分研究比較</caption><thead><tr><th>模型</th><th>主隊平均進球</th><th>客隊平均進球</th><th>主勝</th><th>和局</th><th>客勝</th></tr></thead><tbody>
      <tr><th scope="row">原比分基準（目前採用）</th><td>{decimal(baseline?.homeRate,2)}</td><td>{decimal(baseline?.awayRate,2)}</td><td>{pct(baseline?.outcomes?.home)}</td><td>{pct(baseline?.outcomes?.draw)}</td><td>{pct(baseline?.outcomes?.away)}</td></tr>
      <tr><th scope="row">先發人員研究</th><td>{decimal(prediction.homeRate,2)}</td><td>{decimal(prediction.awayRate,2)}</td><td>{pct(prediction.outcomes.home)}</td><td>{pct(prediction.outcomes.draw)}</td><td>{pct(prediction.outcomes.away)}</td></tr>
    </tbody></table></div>:<p className="soccerAvailability">{message}</p>}
    {collection&&count(collection.accepted)!==null&&count(collection.total)!==null&&collection.accepted<=collection.total&&<p>歷史先發可核對 {collection.accepted}／{collection.total} 場；資料為賽後補抓，不證明當時已取得賽前名單。</p>}
    {available&&<>
      <h4>2024 年共同樣本選模</h4>{paired?<><p>共同可比較 {common}／原始母體 {population} 場；兩模型只比較相同賽事。</p><div className="soccerTableWrap"><table className="soccerAuditTable"><thead><tr><th>模型</th><th>Log Loss</th><th>Brier</th></tr></thead><tbody><tr><th scope="row">原比分基準</th><td>{decimal(validation.reference.logLoss)}</td><td>{decimal(validation.reference.brier)}</td></tr><tr><th scope="row">先發人員研究</th><td>{decimal(validation.challenger.logLoss)}</td><td>{decimal(validation.challenger.brier)}</td></tr></tbody></table></div><p>{validation.preferredModel==='UNCHANGED_BASELINE'?'2024 年選模保留原比分基準。':validation.preferredModel==='XI_CHALLENGER'?'2024 年共同樣本偏向先發人員研究；網站預設仍保留原比分基準。':'選模結果尚待核對；網站預設維持原比分基準。'}</p></>:<p>2024 年尚無可核對的共同樣本比較。</p>}
      <h4>2025 年回顧診斷</h4><p className="soccerAvailability">2025 年資料已用於先前開發，這不是新的未用樣本外測試（OOS），也不代表投注勝率或收益。</p>
      {diagnosticPaired?<><p>共同可評估 {diagnosticCount}／原始母體 {diagnosticSample} 場。Log Loss：原基準 {decimal(diagnostic.baseline.logLoss)}／人員研究 {decimal(diagnostic.logLoss)}；Brier：原基準 {decimal(diagnostic.baseline.brier)}／人員研究 {decimal(diagnostic.brier)}。</p>{Number.isFinite(diagnostic.comparison?.meanDifference)&&<p>Log Loss 差異（人員研究減原基準）：{decimal(diagnostic.comparison.meanDifference,4)}{interval&&[interval.lower,interval.upper].every(Number.isFinite)&&interval.lower<=interval.upper?`；週區塊重抽樣範圍 ${decimal(interval.lower,4)} ～ ${decimal(interval.upper,4)}`:''}。此回顧比較不作正式升級依據。</p>}</>:<p>2025 年尚無可核對的共同樣本診斷。</p>}
    </>}
    <p className="soccerAvailability">人員研究尚未量化套入本次進球率；預測 S 使用現有比分基準與模型情境。</p>
    <SoccerMinutesV2Coverage league={league}/>
  </details>;
}
export function SoccerRunHistory({runs=[]}){
  const messages={SOCCER_SOURCE_UNAVAILABLE:'資料來源暫時無法讀取',SOCCER_SOURCE_TIMEOUT:'資料來源讀取逾時',SOCCER_SCHEDULE_UNAVAILABLE:'賽程資料暫時無法核對',SOCCER_GAME_NOT_FOUND:'無法核對同場賽事',NOT_A_PREMATCH_SNAPSHOT:'並非賽前資料，不補算賽前機率'};
  return runs.length?<div className="soccerRunHistory"><h4>最近分析嘗試</h4>{runs.map(run=><div className="soccerSavedVersion" key={run.analysisRunId}><p>{clock(run.startedAt)}｜分析：{analysisLabels[run.analysisStatus]||'狀態待確認'}｜篩選：{run.analysisStatus==='COMPLETED'&&run.selectionResult==='RESEARCH_SHADOW'?'研究中':'尚無結果'}</p>{run.qaFlag&&<p className="soccerAvailability">{qaLabels[run.qaFlag]||'檢核狀態待確認'}</p>}{run.reasons?.length>0&&<p className="soccerAvailability">{[...new Set(run.reasons.map(code=>reasons[code]||messages[code]||(/[\u3400-\u9fff]/.test(code)?code:'來源或資料條件仍待核對')))].join('；')}</p>}</div>)}</div>:null;
}
export function SoccerAnalysisProvider({games,rankingGames,children,openMode=false,openRevision,league=games[0]?.league,date=games[0]?.date||'',runId='',runDate='',onHighScoreStatusChange,onBusyChange,onLeagueSettled,externalBusy=false,batchRequest=null,batchScope='',coverageComplete=true,reminderOnly=false,reminderReady=true,batchPending=false}){
  const [states,setStates]=useState({}),[batch,setBatch]=useState(false),[,setClockTick]=useState(0);
  const queue=useRef([]),active=useRef(0),pending=useRef(new Map()),controllers=useRef(new Set()),alive=useRef(true);
  const batchFlight=useRef(false),seenBatchRequests=useRef(new Set()),currentBatchScope=useRef(batchScope);currentBatchScope.current=batchScope;
  const epochs=useRef(new Map()),refreshSaved=useRef(null),refreshSavedGames=useRef(null),gamesRef=useRef(games);gamesRef.current=games;
  const latestStates=useRef(states);latestStates.current=states;
  const externalBusyRef=useRef(externalBusy);externalBusyRef.current=externalBusy;
  // One scope epoch fences both a delayed POST and its later status GETs.
  const statusEpoch=useRef(new Map()),needsCurrentCheck=useRef(false);
  // Head and current GETs share one server bucket. POSTs and job status do not.
  const readRetryAt=useRef(0);
  function rateLimitedRead(response){
    if(response.status!==429)return false;
    const now=Date.now(),header=response.headers?.get?.('Retry-After')?.trim();
    const until=/^\d+$/.test(header||'')?now+Number(header)*1000:Date.parse(header||'');
    readRetryAt.current=Math.max(readRetryAt.current,Number.isFinite(until)?Math.max(now+1000,until):now+60000);
    return true;
  }
  const epochFor=game=>statusEpoch.current.get(scopeKey(game))||0;
  const receiptSequences=useRef(new Map());
  const beginReceipt=(game,parent=null)=>{const key=scopeKey(game),previous=receiptSequences.current.get(key),receipt={key,seq:(previous?.seq||0)+1,parent:previous===parent?parent:null};receiptSequences.current.set(key,receipt);return receipt;};
  const receiptCurrent=receipt=>receiptSequences.current.get(receipt.key)===receipt;
  const receiptHandingOff=receipt=>receiptSequences.current.get(receipt.key)?.parent===receipt;
  const displayedLifecycle=useRef({});displayedLifecycle.current=Object.fromEntries(games.map(game=>[game.id,soccerAnalysisPresentation(states[game.id],Date.now(),game).analysisStatus]));
  const displayedCurrent=useRef({});displayedCurrent.current=Object.fromEntries(Object.entries(states).map(([id,state])=>[id,soccerResearchIsCurrent(state)]));
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;for(const c of controllers.current)c.abort();for(const q of queue.current.splice(0))q.resolve(null);};},[]);
  const patch=(id,value,guard=null)=>{if(alive.current)setStates(old=>guard&&!guard(old[id])?old:({...old,[id]:{...old[id],...(typeof value==='function'?value(old[id]):value)}}));};
  // Saved analyses remain readable during a pause. Keep live work, polling
  // and deadlines scoped to gamesRef, never to the retained board.
  const headGames=rankingGames??games;
  const headGamesRef=useRef(headGames);headGamesRef.current=headGames;
  const recoveryScope=headGames.map(scopeKey).join('|')+'#'+games.map(scopeKey).join('|');
  const currentScope=JSON.stringify(games.map(game=>[game.id,game.sourceId,game.league,game.date,game.startTime,game.status,game.home?.sourceId,game.away?.sourceId,Boolean(game.neutralSite)]));
  useEffect(()=>{
    // A markets refresh can remove the last fixture of the saved run.
    // Drop its busy guard, without touching an in-flight manual analysis.
    function detachJob(){
      setStates(old=>{
        if(!old.__soccerJob)return old;
        const {__soccerJob,...next}=old;
        for(const [id,row] of Object.entries(next)){
          if(row.backgroundPending&&!pending.current.has(id)&&['queued','loading'].includes(row.status))
            next[id]={...row,status:row.data?'done':'idle',backgroundPending:false};
        }
        return next;
      });
    }
    if(!headGames.length){detachJob();return undefined;}
    let stopped=false,historyTimer,pollTimer,reading=false,polling=false,job=null,jobKey='',headQueue=[];
    const reads=new Set(),queuedHistory=new Map(),queuedParents=new Map(),retryHeads=new Set(),settled=new Map();let jobEpochs=new Map();
    let missedHiddenRead=false,progressRevision=null,leagueFinished=false;
    const current=()=>!stopped&&alive.current;
    const recoverPatch=(id,value,epoch,source='saved',receipt=null)=>{if(current()&&!pending.current.has(id)&&(epochs.current.get(id)||0)===epoch)setStates(old=>{
      const stored=old[id],scope=savedScope(stored);
      const previous=receipt&&scope&&scope!==receipt.key?undefined:stored;
      if(!current()||pending.current.has(id)||(epochs.current.get(id)||0)!==epoch)return old;
      if(source==='saved'&&previous?.data&&value.data&&Date.parse(previous.data.observedAt)>Date.parse(value.data.observedAt))return old;
      if(source==='background'&&previous?.data?.publishedCurrent===true&&previous.data.analysisRunId!==(value.data?.analysisRunId||value.analysisRunId))return old;
      if(source==='empty'&&(previous?.status==='error'||job&&['queued','loading'].includes(previous?.status))){
        // A confirmed empty head completes this read without erasing the
        // separate failed/processing analysis attempt.
        if(!receiptCurrent(receipt)||savedScope(previous)===receipt.key&&!previous.recoveryError)return old;
        return {...old,[id]:{...previous,savedHeadScope:receipt.key,recoveryError:''}};
      }
      let update=value;
      if(receipt&&!receiptCurrent(receipt)){
        if(!value.data)return old;
        if(previous?.data&&previous.currentResearch?.analysisRunId===previous.data.analysisRunId&&previous.currentResearch?.revision===previous.data.revision
          &&(value.data.analysisRunId!==previous.data.analysisRunId||value.data.revision!==previous.data.revision))return old;
        // An older head can supply history, never overwrite a newer receipt from
        // another head, lightweight status read or completed manual request.
        update={...value,currentResearch:previous?.currentResearch||null,currentResearchRequestedAt:previous?.currentResearchRequestedAt??null,currentResearchReceivedAt:previous?.currentResearchReceivedAt??null};
        if(previous && Object.hasOwn(previous,'historicalPrediction'))update.historicalPrediction=previous.historicalPrediction;
        if(previous && Object.hasOwn(previous,'historicalPredictionReadFailed'))update.historicalPredictionReadFailed=previous.historicalPredictionReadFailed;
        needsCurrentCheck.current=true;
      }
      return{...old,[id]:{...previous,...update,backgroundPending:source==='background'&&['queued','loading'].includes(update.status)}};
    });};
    async function json(url,headers){
      const controller=new AbortController();reads.add(controller);const timer=setTimeout(()=>controller.abort(),20000);
      try{const response=await fetch(url,{headers,cache:'no-store',signal:controller.signal});
        if(headers===matchCardHeaders&&rateLimitedRead(response))throw Object.assign(Error('請求過於頻繁，稍後會自動補讀'),{status:429});
        const body=await response.json();
        if(!response.ok||body.ok!==true)throw Object.assign(Error(response.status===401?'登入已過期':body.error||'已保存分析暫時無法讀取'),{status:response.status});return body;
      }finally{clearTimeout(timer);reads.delete(controller);}
    }
    function timedRead(ids,delay){
      clearTimeout(historyTimer);
      historyTimer=setTimeout(()=>{
        if(typeof document!=='undefined'&&document.visibilityState==='hidden'){missedHiddenRead=true;return;}
        void loadSaved(ids);
      },delay);
    }
    async function loadSaved(ids=null,parentReceipt=null,priorityIds=ids,terminalChecks=null){
      if(!current())return;const requested=new Set(ids||(retryHeads.size?retryHeads:headGamesRef.current.map(game=>game.id)));
      if(parentReceipt)for(const game of gamesRef.current)if(requested.has(game.id)&&scopeKey(game)===parentReceipt.key)queuedParents.set(game.id,parentReceipt);
      if(readRetryAt.current>Date.now()){
        for(const id of requested)retryHeads.add(id);
        timedRead(null,Math.min(60000,readRetryAt.current-Date.now()));
        return;
      }
      const priority=new Set(priorityIds);
      if(reading){
        // An undispatched GET starts after this update. A GET that already
        // started still needs a fresh read after publication.
        const waiting=new Map(headQueue.map(task=>[task.game.id,task]));
        for(const id of requested){
          const expected=terminalChecks?.get(id),task=waiting.get(id);
          if(task){if(!expected)task.expected=null;}
          else if(!queuedHistory.has(id)||!expected)queuedHistory.set(id,expected);
        }
      }else{
        for(const id of requested)retryHeads.delete(id);
        headQueue=headGamesRef.current.filter(game=>requested.has(game.id)).map(game=>({game,expected:terminalChecks?.get(game.id)}));
      }
      // The final poll reconciles the whole date. Give newly settled games
      // the next worker slot before rechecking already displayed results.
      if(priority.size||terminalChecks)headQueue.sort((a,b)=>
        Number(Boolean(a.expected))-Number(Boolean(b.expected)) || Number(priority.has(b.game.id))-Number(priority.has(a.game.id)));
      if(reading)return;
      reading=true;clearTimeout(historyTimer);let nextExpiry=Infinity;const processing=[];
      async function worker(){while(current()&&headQueue.length&&Date.now()>=readRetryAt.current){const {game,expected}=headQueue.shift();if(pending.current.has(game.id))continue;const epoch=epochs.current.get(game.id)||0,receipt=beginReceipt(game,queuedParents.get(game.id));queuedParents.delete(game.id);let requestedAt=Date.now();
        const previous=latestStates.current[game.id];
        if(previous?.recoveryError&&savedReadStatus(game,previous)==='RECOVERY_FAILED')recoverPatch(game.id,{recoveryError:'',savedHeadScope:undefined},epoch,'saved',receipt);
        try{
          const scope={league:game.league,date:game.date,eventId:game.sourceId};
          let body,saved;
          if(terminalReceiptMatches(game,previous,expected)){
            const ownsRead=()=>current()&&receiptCurrent(receipt)&&!pending.current.has(game.id)&&(epochs.current.get(game.id)||0)===epoch;
            const sameVersion=state=>ownsRead()&&state?.data?.revision===expected.revision&&state.data.analysisRunId===expected.analysisRunId;
            try{
              const reply=await json(`/api/soccer/analysis?${new URLSearchParams({...scope,view:'current',revision:expected.revision})}`,matchCardHeaders);
              if(!ownsRead())continue;
              if(reply.gameId===game.id&&reply.league===game.league&&reply.date===game.date){
                const checked={currentResearch:reply.currentResearch,currentResearchRequestedAt:requestedAt,currentResearchReceivedAt:Date.now()};
                if(reply.currentVersion==null&&terminalReceiptMatches(game,{...previous,...checked},expected)){
                  patch(game.id,checked,sameVersion);
                  nextExpiry=Math.min(nextExpiry,Date.parse(checked.currentResearch.validUntil));
                  continue;
                }
                saved=validatedCurrentReplacement(reply,game);
                if(saved)body=reply;
              }
            }catch(error){
              if(!ownsRead())continue;
              if(error.status===429){patch(game.id,{currentResearch:null},sameVersion);throw error;}
            }
            if(!body){
              patch(game.id,{currentResearch:null},sameVersion);
              requestedAt=Date.now();
            }
          }
          if(!body)body=await json(`/api/soccer/analysis?${new URLSearchParams({...scope,view:'head'})}`,matchCardHeaders);
          if(!current())return;
          saved||=soccerSavedAnalysisState(body,game,Date.now());
          if(saved)Object.assign(saved,savedPredictionHistory(body),!saved.data&&{savedHeadScope:receipt.key});
          if(saved?.data){saved.currentResearch=body.currentResearch||null;saved.currentResearchRequestedAt=requestedAt;saved.currentResearchReceivedAt=Date.now();
            if(!saved.currentResearch||saved.currentResearch.analysisRunId!==saved.data.analysisRunId||saved.currentResearch.revision!==saved.data.revision)needsCurrentCheck.current=true;}
          if(saved?.status==='loading')processing.push(game.id);
          if(saved?.data?.publishedCurrent){const expiry=Date.parse(saved.data.qualificationValidUntil||saved.data.validUntil||'');if(Number.isFinite(expiry))nextExpiry=Math.min(nextExpiry,expiry);}
          if(saved)recoverPatch(game.id,saved,epoch,'saved',receipt);
          else recoverPatch(game.id,{status:'idle',data:undefined,error:'',recoveryError:'',savedHeadScope:receipt.key,...savedPredictionHistory(body)},epoch,'empty',receipt);
        }catch(error){
          // Scope cleanup sets stopped before aborting. While still mounted,
          // an AbortError is the 20-second read deadline and needs a retry UI.
          if(current()){
            if(error.status===429)retryHeads.add(game.id);
            recoverPatch(game.id,{savedHeadScope:receipt.key,recoveryError:error.name==='AbortError'?'讀取逾時':error.message},epoch,'saved',receipt);
          }
        }
      }}
      try{await Promise.all([worker(),worker()]);}finally{reading=false;if(current()){
        // Retain throttled and undispatched games; successful cards stay in place.
        for(const {game} of headQueue)retryHeads.add(game.id);
        if(retryHeads.size){
          for(const id of queuedHistory.keys())retryHeads.add(id);
          queuedHistory.clear();
          timedRead(null,Math.min(60000,Math.max(0,readRetryAt.current-Date.now())));
        }else if(queuedHistory.size){const next=new Map(queuedHistory);queuedHistory.clear();void loadSaved([...next.keys()],null,[],next);}
        else{let delay=Math.min(60000,Math.max(250,nextExpiry-Date.now()+20)),ids=null;
          const processingDelay=Math.max(10000,processing.length*2000);
          if(!job&&processing.length&&processingDelay<delay){delay=processingDelay;ids=processing;}
          timedRead(ids,delay);}
      }}
    }
    function discover(){
      // Open-market jobs span independent days and are tracked by the parent.
      // A stored single-day run must not override their new saved heads.
      if(openMode)return null;
      let saved=null;try{if(typeof window!=='undefined')saved=JSON.parse(window.localStorage.getItem(SOCCER_ALL_LEAGUE_STORAGE)||'null');}catch{}
      return findSoccerBackgroundJob(gamesRef.current,runId,saved,date,runDate);
    }
    async function poll(){
      if(!current()||polling||!job)return;polling=true;const expected=job,changed=[];
      try{const params=new URLSearchParams({runId:expected.runId,league:expected.league});
        if(progressRevision!==null)params.set('afterRevision',String(progressRevision));
        const response=await json(`/api/analysis-jobs?${params}`,matchCardHeaders);
        if(!current()||job?.runId!==expected.runId)return;
        // A response that fails identity checks is not a network interruption.
        // Reject it atomically instead of retrying the same result forever.
        let updates;
        try{updates=soccerBackgroundStates(response,expected,gamesRef.current);}
        catch(error){throw Object.assign(error,{terminal:true});}
        if(Number.isSafeInteger(response.progress?.revision)&&response.progress.revision>=0)progressRevision=response.progress.revision;
        for(const [id,value]of Object.entries(updates)){
          if(['done','error','saved'].includes(value.status)){
            const fingerprint=JSON.stringify([value.status,value.data?.analysisRunId,value.data?.revision,value.data?.observedAt,value.analysisRunId,value.revision,value.analysisStatus,value.error]);
            if(settled.get(id)===fingerprint)continue;settled.set(id,fingerprint);changed.push(id);
          }
          if(value.status==='saved'){
            // A finished step releases the per-game button even if the head
            // read fails. Keep any previously verified head until we read it.
            patch(id,{status:'unconfirmed',error:''},previous=>current()&&!pending.current.has(id)
              &&(epochs.current.get(id)||0)===(jobEpochs.get(id)||0)&&['loading','queued'].includes(previous?.status));
            continue;
          }
          recoverPatch(id,value,jobEpochs.get(id)||0,'background');
        }
        const result=response.status==='completed'?response.result:response.progress;
        const leagueSettled=result&&result.results.length===result.total&&!result.runningGamePks?.length;
        const finished=response.status==='completed'||leagueSettled;
        if(['failed','cancelled'].includes(response.status))throw Object.assign(Error('足球背景工作未完成，可重新分析'),{terminal:true});
        patch('__soccerJob',{status:finished?'completed':'running',settledScope:leagueSettled?expected:null,message:finished?'背景工作已結束；各場分析狀態如下':'足球背景分析中，結果將逐場載入',error:''});
        if(finished){
          const scoped=gamesRef.current.filter(game=>game.date===expected.date);
          const checks=new Map(scoped.filter(game=>terminalReceiptMatches(game,latestStates.current[game.id],updates[game.id]))
            .map(game=>[game.id,updates[game.id]]));
          void loadSaved(scoped.map(game=>game.id),null,changed,checks);
        }
        else if(changed.length)void loadSaved(changed);
        if(finished){leagueFinished=true;job=null;return;}
      }catch(error){if(current()&&job?.runId===expected.runId){
        const terminal=error.terminal||[401,404].includes(error.status);
        patch('__soccerJob',{status:terminal?'failed':'running',message:'',error:error.message});
        if(terminal){
          leagueFinished=true;
          // A stopped workflow must release its queued rows before parent busy
          // guards can permit a deliberate retry. Never alter local POSTs.
          for(const game of gamesRef.current.filter(row=>row.date===expected.date))patch(game.id,{status:'error',analysisStatus:'FAILED',qaFlag:'BLOCKED',error:'背景工作已停止，可重新核對'},previous=>!pending.current.has(game.id)&&['queued','loading'].includes(previous?.status)&&(epochs.current.get(game.id)||0)===(jobEpochs.get(game.id)||0));
          job=null;
        }
      }}
      finally{polling=false;if(current()&&job)pollTimer=setTimeout(poll,2500);}
    }
    function reconnect(onlyIdle=false){if(!current())return;clearTimeout(pollTimer);const next=discover();if(next){
      const key=`${next.runId}:${next.league}:${next.date}`;if(key!==jobKey){jobKey=key;progressRevision=null;leagueFinished=false;settled.clear();jobEpochs=new Map(epochs.current);}
      if(!leagueFinished){job=next;void poll();}
    }else{
      job=null;jobKey='';leagueFinished=false;
      detachJob();
    }
    if(!onlyIdle||!reading)void loadSaved();}
    const onFocus=()=>{missedHiddenRead=false;reconnect(true);};
    const onVisible=()=>{if(document.visibilityState==='visible'&&missedHiddenRead)onFocus();};
    const onStorage=event=>{if(event?.key==null||event.key===SOCCER_ALL_LEAGUE_STORAGE)reconnect();};
    refreshSaved.current=reconnect;refreshSavedGames.current=loadSaved;reconnect();
    if(typeof window!=='undefined'){window.addEventListener('focus',onFocus);window.addEventListener('storage',onStorage);}
    if(typeof document!=='undefined')document.addEventListener('visibilitychange',onVisible);
    return()=>{stopped=true;refreshSaved.current=null;refreshSavedGames.current=null;clearTimeout(historyTimer);clearTimeout(pollTimer);for(const controller of reads)controller.abort();if(typeof window!=='undefined'){window.removeEventListener('focus',onFocus);window.removeEventListener('storage',onStorage);}if(typeof document!=='undefined')document.removeEventListener('visibilitychange',onVisible);};
  },[recoveryScope,runId,runDate,date,openMode,openRevision]);
  useEffect(()=>{
    let polling=false,cancelled=false,recheckNeeded=false;const mountedAt=Date.now(),lastAttempts=new Map(),fastWindows=new Map(),statusReads=new Set(),forcedIds=new Set();
    const refreshClockBoundary=()=>{if(Object.entries(latestStates.current).some(([id,state])=>soccerResearchIsCurrent(state)!==Boolean(displayedCurrent.current[id]))||gamesRef.current.some(game=>soccerAnalysisPresentation(latestStates.current[game.id],Date.now(),game).analysisStatus!==displayedLifecycle.current[game.id]))setClockTick(value=>value+1);};
    function delayFor(game,state,now,minimumDelay){
      // Preserve normal read-only postgame/audit recovery without fast-polling
      // expired prematch scores after kickoff.
      if(game.status!=='scheduled'||!(Date.parse(game.startTime)>now)){fastWindows.delete(game.id);return Math.max(30000,minimumDelay);}
      const status=state.currentResearch,data=state.data,elapsed=now-state.currentResearchRequestedAt;
      const serverNow=Date.parse(status?.checkedAt||'')+elapsed;
      const deadlines=[status?.validUntil,data?.validUntil,data?.qualificationValidUntil,
        ...(data?.directions||[]).flatMap(direction=>(direction.quotes||[]).filter(quote=>quote.predictionQualification?.status==='CURRENT_PREDICTION').map(quote=>quote.predictionQualification.validUntil))]
        .map(value=>Date.parse(value||'')).filter(Number.isFinite);
      const nearExpiry=Number.isFinite(serverNow)&&deadlines.some(deadline=>deadline-serverNow<=30000);
      const reason=!status?'STATUS_UNVERIFIED':status.analysisStatus==='PROCESSING'||state.status==='loading'?'PROCESSING'
        :status.analysisRunId!==data.analysisRunId||status.revision!==data.revision?'HEAD_HANDOFF'
        :status.publishedCurrent!==true?status.reason||'NOT_CURRENT':nearExpiry?'EXPIRING':null;
      // The 45-second receipt budget includes the full response's transport
      // time. Start the normal read early enough for its 20-second timeout.
      if(!reason){fastWindows.delete(game.id);return Math.max(20000,minimumDelay);}
      const signature=`${status?.analysisRunId||data.analysisRunId}:${status?.revision||''}:${reason}`;
      let window=fastWindows.get(game.id);
      if(window?.signature!==signature){window={signature,startedAt:now};fastWindows.set(game.id,window);}
      // Fast follow-up is scoped to this handoff, never an indefinite retry
      // loop while the Reader or an upstream source is unavailable.
      return now-window.startedAt<120000?minimumDelay:Math.max(20000,minimumDelay);
    }
    async function pollCurrent(force=false){
      if(cancelled||polling||!alive.current||Date.now()<readRetryAt.current||typeof document!=='undefined'&&document.visibilityState!=='visible')return;
      const now=Date.now(),watching=gamesRef.current.filter(game=>{
        const state=latestStates.current[game.id];
        // Hidden tabs recover history from the periodic board head. Only
        // active evidence needs an extra receipt to keep a recommendation live.
        if(reminderOnly && state?.currentResearch?.publishedCurrent !== true)return false;
        return state?.data?.analysisStatus==='COMPLETED'&&['done','loading','error'].includes(state.status)
          &&!pending.current.has(game.id);
      });
      // Leave room in the shared API budget for full-head/history reads. A
      // large upcoming board cannot multiply five-second polling indefinitely.
      const minimumDelay=reminderOnly?Math.max(30000,watching.length*3500):Math.max(5000,watching.length*1000);
      const targets=watching.filter(game=>{
        const state=latestStates.current[game.id],delay=delayFor(game,state,now,minimumDelay),received=Number.isFinite(state.currentResearchRequestedAt)?state.currentResearchRequestedAt:mountedAt;
        return force||forcedIds.has(game.id)||now-Math.max(lastAttempts.get(game.id)||mountedAt,received)>=delay;
      });
      if(!targets.length)return;
      polling=true;let index=0;
      async function worker(){while(!cancelled&&alive.current&&index<targets.length&&Date.now()>=readRetryAt.current){const game=targets[index++],snapshot=latestStates.current[game.id]?.data,runId=snapshot?.analysisRunId,epoch=epochFor(game);
        if(pending.current.has(game.id))continue;
        const controller=new AbortController(),requestedAt=Date.now(),receipt=beginReceipt(game);lastAttempts.set(game.id,requestedAt);forcedIds.delete(game.id);controllers.current.add(controller);statusReads.add(controller);const timer=setTimeout(()=>controller.abort(),20000);
        const params={league:game.league,date:game.date,eventId:game.sourceId,view:'current'};
        if(/^[a-f0-9]{64}$/.test(snapshot?.revision||''))params.revision=snapshot.revision;
        try{const r=await fetch(`/api/soccer/analysis?${new URLSearchParams(params)}`,{headers:matchCardHeaders,cache:'no-store',signal:controller.signal});
          if(rateLimitedRead(r)){forcedIds.add(game.id);throw Error('CURRENT_STATUS_UNVERIFIED');}
          const d=await r.json(),status=d.currentResearch;
          if(!r.ok||!d.ok||d.gameId!==game.id||d.league!==game.league||d.date!==game.date||!status||typeof status.publishedCurrent!=='boolean'||status.executable!==false||status.formalScoringEnabled!==false||!Number.isFinite(Date.parse(status.checkedAt)))throw Error('CURRENT_STATUS_UNVERIFIED');
          const replacement=validatedCurrentReplacement(d,game);
          // A changed head can carry its complete immutable result alongside
          // the receipt. Commit both in one state update; never stamp new
          // authority onto old scores while a second large response is loading.
          patch(game.id,{...(replacement||{}),currentResearch:status,currentResearchRequestedAt:requestedAt,currentResearchReceivedAt:Date.now()},
            previous=>!cancelled&&epochFor(game)===epoch&&(receiptCurrent(receipt)||!replacement&&receiptHandingOff(receipt))&&!pending.current.has(game.id)&&previous?.data?.analysisRunId===runId);
          // Older API responses may still supply metadata only. Revoke the old
          // authority immediately and start this game's head read without
          // waiting for other status workers. The child read owns this handoff.
          const previous=latestStates.current[game.id];
          if(!replacement&&!cancelled&&epochFor(game)===epoch&&receiptCurrent(receipt)&&!pending.current.has(game.id)
            &&previous?.data?.analysisRunId===runId&&status.analysisStatus==='COMPLETED'
            &&typeof status.analysisRunId==='string'&&typeof status.revision==='string'
            &&(status.analysisRunId!==runId||status.revision!==previous.data.revision))void refreshSavedGames.current?.([game.id],receipt);
        }catch{patch(game.id,{currentResearch:null,currentResearchRequestedAt:requestedAt,currentResearchReceivedAt:Date.now()},previous=>!cancelled&&epochFor(game)===epoch&&receiptCurrent(receipt)&&!pending.current.has(game.id)&&previous?.data?.analysisRunId===runId);}
        finally{clearTimeout(timer);controllers.current.delete(controller);statusReads.delete(controller);}
      }}
      try{await Promise.all([worker(),worker()]);}finally{polling=false;if(recheckNeeded&&!cancelled){recheckNeeded=false;void pollCurrent();}}
    }
    const id=setInterval(()=>{if(typeof document!=='undefined'&&document.visibilityState!=='visible')return;
      // Check cheap metadata each second; redraw the result tree only when its
      // current/historical classification crosses a deadline or clock boundary.
      refreshClockBoundary();
      if(needsCurrentCheck.current&&!polling){needsCurrentCheck.current=false;void pollCurrent(true);}
      else if(!polling)void pollCurrent();
    },1000);
    const onVisible=()=>{if(document.visibilityState==='visible'){refreshClockBoundary();void pollCurrent(true);}};
    const onReaderChange=event=>{
      const detail=event?.detail;if(!detail||!['epl','ucl'].includes(detail.league)||!/^[a-f0-9]{64}$/.test(detail.contentHash||''))return;
      const affected=gamesRef.current.filter(game=>game.league===detail.league&&game.date===detail.date);
      if(!affected.length)return;
      for(const game of affected){epochs.current.set(game.id,(epochs.current.get(game.id)||0)+1);statusEpoch.current.set(scopeKey(game),epochFor(game)+1);forcedIds.add(game.id);if(latestStates.current[game.id])patch(game.id,{currentResearch:null,currentResearchRequestedAt:Date.now(),currentResearchReceivedAt:Date.now()});}
      if(polling)recheckNeeded=true;else void pollCurrent();
    };
    if(typeof document!=='undefined')document.addEventListener('visibilitychange',onVisible);
    if(typeof window!=='undefined')window.addEventListener('soccer:reader-content-changed',onReaderChange);
    return()=>{cancelled=true;clearInterval(id);for(const controller of statusReads)controller.abort();if(typeof document!=='undefined')document.removeEventListener('visibilitychange',onVisible);if(typeof window!=='undefined')window.removeEventListener('soccer:reader-content-changed',onReaderChange);};
  // Identical board refreshes must not abort status reads or reset their age
  // budget; real identity, kickoff and lifecycle changes still restart them.
  },[currentScope,reminderOnly]);
  function pump(){
    while(alive.current&&queue.current.length){
      const limit=queue.current[0].leagueBatch?3:2;
      if(active.current>=limit)return;
      const task=queue.current.shift(),game=task.game;active.current++;const controller=new AbortController(),requestedAt=Date.now(),epoch=epochFor(game),receipt=beginReceipt(game);controllers.current.add(controller);let timedOut=false,refreshPredictionHistory=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},analysisRequestTimeoutMs);patch(game.id,{status:'loading',error:''});
      fetch('/api/soccer/analysis',{method:'POST',headers:{...matchCardHeaders,'Content-Type':'application/json'},cache:'no-store',signal:controller.signal,body:JSON.stringify({league:game.league,date:game.date,eventId:game.sourceId})}).then(async r=>{
        if(r.status===401)throw Error('登入已過期');
        if([502,504].includes(r.status))throw interruptedResponse();
        let body;
        try{body=await r.json();}catch(error){
          if(error.name==='AbortError')throw error;
          if(r.ok||r.status>=500)throw interruptedResponse();
          throw Error('核對失敗');
        }
        if(!r.ok||!body.ok)throw Object.assign(Error(body.error||'核對失敗'),{analysisStatus:body.analysisStatus,qaFlag:body.qaFlag,analysisRunId:body.analysisRunId});
        const {historicalPrediction,historicalPredictionReadFailed,...d}=body;
        const hasHistory=Object.hasOwn(body,'historicalPrediction');
        const history=hasHistory?savedPredictionHistory({historicalPrediction,historicalPredictionReadFailed}):null;
        validateSoccerAnalysisPayload(d,game);
        if(!hasHistory && d.persisted && d.predictionContext?.mode==='PREDICTION'){
          const {total,scored}=predictionQuoteCounts(d);
          refreshPredictionHistory=!total || scored<total;
        }
        patch(game.id,()=>{const invalidated=epochFor(game)!==epoch||!receiptCurrent(receipt);if(invalidated)needsCurrentCheck.current=true;
          return{...(!invalidated&&history),status:'done',data:d,currentResearch:invalidated?null:d.currentResearch||null,currentResearchRequestedAt:requestedAt,currentResearchReceivedAt:Date.now(),error:''};});
        task.resolve(d);
      },error=>{
        if(error.name==='AbortError')throw error;
        throw interruptedResponse();
      }).catch(e=>{
        const unconfirmed=timedOut||e.responseUnconfirmed===true;
        refreshPredictionHistory=unconfirmed||Boolean(savedReadStatus(game,latestStates.current[game.id]));
        if(unconfirmed){
          // Losing the POST response does not tell us whether the server saved
          // the analysis. Reconnect to the same game's journal without a new POST.
          patch(game.id,{status:'unconfirmed',analysisStatus:'UNVERIFIED',qaFlag:null,analysisRunId:null,
            currentResearch:null,error:timedOut?'等待分析回應逾時，正在讀取已保存結果':'分析回應中斷，正在讀取已保存結果'});
        }else{
          patch(game.id,{status:'error',analysisStatus:e.analysisStatus==='INSUFFICIENT_DATA'?'INSUFFICIENT_DATA':'FAILED',
            qaFlag:e.qaFlag||'BLOCKED',analysisRunId:e.analysisRunId||null,error:e.name==='AbortError'?'核對已停止':e.message});
        }
        task.resolve(null);
      }).finally(()=>{clearTimeout(timer);controllers.current.delete(controller);pending.current.delete(game.id);active.current--;if(refreshPredictionHistory && alive.current)void refreshSavedGames.current?.([game.id]);pump();});
    }
  }
  function run(game,leagueBatch=false){if(pending.current.has(game.id))return pending.current.get(game.id);if(externalBusyRef.current)return Promise.resolve(null);epochs.current.set(game.id,(epochs.current.get(game.id)||0)+1);patch(game.id,{status:'queued',error:'',recoveryError:''});const promise=new Promise(resolve=>queue.current.push({game,resolve,leagueBatch:leagueBatch===true}));pending.current.set(game.id,promise);pump();return promise;}
  function batchTargets(){const ownLeague=String(league||'').toLowerCase(),now=Date.now();return [...new Map(gamesRef.current.filter(g=>g?.league===ownLeague&&g.id?.startsWith(`soccer:${ownLeague}:`)&&g.status==='scheduled'&&Number.isFinite(Date.parse(g.startTime))&&Date.parse(g.startTime)>now).map(g=>[g.id,g])).values()];}
  async function runAll(){
    if(batchFlight.current||externalBusyRef.current||active.current>0||queue.current.length>0||latestStates.current.__soccerJob?.status==='running')return;
    const targets=batchTargets();if(!targets.length)return;
    batchFlight.current=true;setBatch(true);
    try{await Promise.all(targets.map(game=>run(game,true)));}finally{batchFlight.current=false;if(alive.current)setBatch(false);}
  }
  useEffect(()=>{
    if(openMode||!Number.isSafeInteger(batchRequest?.id)||batchRequest.id<=0||seenBatchRequests.current.has(batchRequest.id))return;
    seenBatchRequests.current.add(batchRequest.id);
    if(!batchScope||batchRequest.scope!==batchScope||currentBatchScope.current!==batchScope)return;
    void runAll();
  },[batchRequest?.id,batchRequest?.scope,batchScope,openMode]);
  const targets=batchTargets(),available=targets.length>0;
  const failedReads=targets.filter(game=>savedReadStatus(game,states[game.id])==='RECOVERY_FAILED');
  const readProgress={total:targets.length,loaded:targets.filter(game=>!savedReadStatus(game,states[game.id])).length,failed:failedReads.length};
  const readIncomplete=readProgress.loaded<readProgress.total;
  const retryReads=()=>{if(failedReads.length)void refreshSavedGames.current?.(failedReads.map(game=>game.id));};
  const background=states.__soccerJob;
  const busy=Boolean(batch||pending.current.size||games.some(game=>['queued','loading'].includes(states[game.id]?.status)
    &&(!savedScope(states[game.id])||savedScope(states[game.id])===scopeKey(game)))||background?.status==='running');
  useEffect(()=>{
    if(background?.status==='completed'&&background.settledScope)onLeagueSettled?.({...background.settledScope,busy});
  },[background?.status,background?.settledScope,busy,onLeagueSettled]);
  const busyCallback=useRef(onBusyChange),reportedBusy=useRef(null);busyCallback.current=onBusyChange;
  const busyLeague=String(league||'').toUpperCase();
  const batchLeagueName=busyLeague==='UCL'?'歐冠':'英超';
  useEffect(()=>()=>{
    if(reportedBusy.current?.league===busyLeague&&reportedBusy.current?.date===date&&reportedBusy.current.busy){
      const value={league:busyLeague,date,busy:false};reportedBusy.current=value;busyCallback.current?.(value);
    }
  },[busyLeague,date]);
  useEffect(()=>{
    const value={league:busyLeague,date,busy},previous=reportedBusy.current;
    if(previous?.league===value.league&&previous?.date===value.date&&previous.busy===value.busy)return;
    reportedBusy.current=value;busyCallback.current?.(value);
  },[busyLeague,date,busy]);
  const scopes=new Map(headGames.map(game=>[game.id,scopeKey(game)]));
  const displayStates=Object.fromEntries(Object.entries(states).filter(([id,state])=>!scopes.has(id)||!savedScope(state)||savedScope(state)===scopes.get(id)));
  // The cross-date Reader board can arrive before the analysis status poll.
  // Veto only this render. Keep the original run, timestamps and ledger intact.
  const liveIds=new Set(games.map(game=>game.id));
  for(const game of headGames){
    const state=displayStates[game.id];
    if(state?.data&&(!liveIds.has(game.id)||Object.hasOwn(game,'readerPrices')&&!soccerReaderPricesMatch(game,state.data,Date.now())))
      displayStates[game.id]={...state,currentResearch:null,readerChanged:true};
  }
  const workspaceStates=Object.fromEntries(Object.entries(displayStates).map(([id,state])=>[id,state.data?{...state,data:{...state.data,publishedCurrent:soccerResearchIsCurrent(state)}}:state]));
  const counts=soccerAnalysisCounts(games,workspaceStates);
  return <Context.Provider value={{states:displayStates,run,externalBusy}}>{!reminderOnly&&<><div className="soccerAnalysisToolbar">{!openMode&&<button type="button" className="primary soccerLeagueAnalyzeButton" disabled={busy||externalBusy||!available} onClick={runAll}>{busy?`${batchLeagueName}分析中…`:`一鍵分析${batchLeagueName}（${targets.length} 場）`}</button>}<button type="button" className="secondary" onClick={()=>refreshSaved.current?.()}>載入已保存分析</button>{!openMode&&<span>{available?`僅分析本頁${batchLeagueName}未開賽賽事，不包含其他聯盟。`:'目前沒有可分析的未開賽賽事。'}</span>}<span>依現有資料預測・缺項已標示</span><a href="/soccer/specification">分析規格 2.2</a></div>{background?.message&&<p className="soccerAvailability" role="status">{background.message}</p>}{background?.error&&<p className="soccerAnalysisWarning" role="alert">{background.error}；可按「載入已保存分析」重試。</p>}<div className="soccerAnalysisSummary" role="status" aria-live="polite"><strong>{readIncomplete?`已載回 ${readProgress.loaded}/${readProgress.total} 場`:`評分達標 ${counts.candidates} 場`}</strong>{readIncomplete&&counts.candidates>0&&<span>已載回資料有 {counts.candidates} 場評分達標</span>}<span>本頁範圍 {counts.total} 場</span>{counts.restoring>0&&<span>讀取已保存分析 {counts.restoring}</span>}{counts.recoveryFailed>0&&<span>已保存分析讀取失敗 {counts.recoveryFailed}</span>}<span>待分析／重核 {counts.waiting}</span><span>處理中 {counts.processing}</span><span>比分研究完成 {counts.completed}</span>{counts.historical>0&&<span>已開賽／歷史 {counts.historical}</span>}<span>資料不足 {counts.insufficient}</span><span>失敗 {counts.failed}</span><span>研究中 {counts.research}</span></div></>}<SoccerWorkspace reminderReady={reminderReady} coverageComplete={coverageComplete} reminderOnly={reminderOnly} games={games} rankingGames={rankingGames} states={workspaceStates} readProgress={readProgress} onRetryReads={retryReads} run={run} league={league} date={date} analysisReady={!batchPending&&!batch&&background?.status!=='running'} onHighScoreStatusChange={onHighScoreStatusChange} externalBusy={externalBusy}>{children}</SoccerWorkspace></Context.Provider>;
}
const emptyHistory={entries:[],runs:[],loading:false,error:'',loaded:false};
const waitingHistoryReads=[];
let activeHistoryReads=0;
async function readHistoryRevision(read){
  // Share the two original-snapshot reads between all open match drawers.
  if(activeHistoryReads>=2)await new Promise(resolve=>waitingHistoryReads.push(resolve));
  else activeHistoryReads++;
  try{return await read();}
  finally{const next=waitingHistoryReads.shift();if(next)next();else activeHistoryReads--;}
}
function validHistoryVersion(version,game,revision){
  return version?.gameId===game.id && version.date===game.date && version.league===game.league
    && version.revision===revision && version.executable===false && version.persisted===true
    && Number.isFinite(Date.parse(version.observedAt))
    && (version.readerEvidence?.observedAt==null || Number.isFinite(Date.parse(version.readerEvidence.observedAt)))
    && (version.prediction==null || ['home','draw','away'].every(side=>{
      const value=version.prediction.outcomes?.[side];return value===null || Number.isFinite(value)&&value>=0&&value<=1;
    }));
}
function validHistoryRuns(runs){
  return Array.isArray(runs) && runs.length<=50 && runs.every(run=>run && typeof run.analysisRunId==='string'
    && Number.isFinite(Date.parse(run.startedAt)) && ['PROCESSING','COMPLETED','FAILED','INSUFFICIENT_DATA'].includes(run.analysisStatus)
    && (run.selectionResult==null || run.analysisStatus==='COMPLETED' && run.selectionResult==='RESEARCH_SHADOW')
    && (run.reasons==null || Array.isArray(run.reasons) && run.reasons.every(reason=>typeof reason==='string')));
}
async function historyRead(game,view,signal,revision){
  const params=new URLSearchParams({league:game.league,date:game.date,eventId:game.sourceId,view});
  if(revision)params.set('revision',revision);
  // Start the server's 60-second response budget when this read gets a slot.
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,65000);
  try{
    if(signal.aborted)throw Error('HISTORY_CANCELLED');
    const response=await fetch(`/api/soccer/analysis?${params}`,{cache:'no-store',signal:controller.signal});
    const body=await response.json();
    if(!response.ok || body.ok!==true || body.view!==view || body.gameId!==game.id || body.date!==game.date || body.league!==game.league)
      throw Error('HISTORY_SCOPE_INVALID');
    return body;
  }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
}
export default function SoccerAnalysisPanel({game}){
  const [storedHistory,setHistory]=useState(emptyHistory);
  const historyScope=JSON.stringify([game.league,game.date,game.id]);
  const history=storedHistory.scope===historyScope?storedHistory:emptyHistory;
  const historyRequest=useRef(null);
  useEffect(()=>()=>{
    if(historyRequest.current?.scope===historyScope)historyRequest.current.request.abort();
  },[historyScope]);
  const context=useContext(Context);if(!context)return null;
  const state=context.states[game.id],data=state?.data,e=data?.evidence,prediction=data?.prediction,busy=['queued','loading'].includes(state?.status);
  const presentation=soccerAnalysisPresentation(state,Date.now(),game),currentAttempt=state?.status==='done'&&(presentation.current||presentation.analysisStatus==='INSUFFICIENT_DATA'),historical=Boolean(data&&!currentAttempt),qaFlag=state?.status==='error'?state.qaFlag:currentAttempt?data?.qaFlag:null;
  const prestart=game.status==='scheduled'&&Date.parse(game.startTime)>Date.now(),stale=prestart&&data&&Date.now()-Date.parse(data.observedAt)>180000;
  async function loadHistory(){
    historyRequest.current?.request.abort();
    const request=new AbortController();historyRequest.current={scope:historyScope,request};
    setHistory({...history,scope:historyScope,request,loading:true,error:''});
    const update=change=>setHistory(old=>old.request===request&&!request.signal.aborted?{...old,...change(old)}:old);
    try{
      let entries=history.entries;
      if(!entries.some(entry=>entry.failed)){
        const index=await historyRead(game,'history-index',request.signal);
        const runs=index.runs===undefined?[]:index.runs;
        if(!Array.isArray(index.entries)||index.entries.length>5 || !validHistoryRuns(runs)
          || index.entries.some(entry=>!entry || !/^[a-f0-9]{64}$/.test(entry.revision)
            || entry.version!==null && !validHistoryVersion(entry.version,game,entry.revision))
          || new Set(index.entries.map(entry=>entry.revision)).size!==index.entries.length)throw Error('HISTORY_INDEX_INVALID');
        entries=index.entries;
        update(()=>({entries,runs,loaded:true}));
      }
      for(const entry of entries){
        if(request.signal.aborted)return;
        if(entry.version)continue;
        let version=null;
        try{
          const body=await readHistoryRevision(()=>historyRead(game,'history-version',request.signal,entry.revision));
          if(!validHistoryVersion(body.version,game,entry.revision))throw Error('HISTORY_VERSION_INVALID');
          version=body.version;
        }catch{if(request.signal.aborted)return;}
        update(old=>({entries:old.entries.map(row=>row.revision===entry.revision?{revision:entry.revision,version,failed:!version}:row)}));
      }
      update(old=>({loading:false,error:old.entries.some(entry=>entry.failed)?'部分版本讀取失敗，可重試。':''}));
    }catch{
      update(()=>({loading:false,error:'已保存版本暫時無法讀取。'}));
    }
  }
  const versions=history.entries.map(entry=>entry.version).filter(Boolean);
  return <section className="soccerAnalysis" aria-label={`${game.home.name}對${game.away.name}資料核對`}><button type="button" className="secondary" disabled={busy||Boolean(context.externalBusy)} onClick={()=>context.run(game)}>{state?.status==='queued'?'等待核對…':busy?'核對中…':prestart?data?'重新核對賽前資料':'核對賽前資料':'檢視賽後資料'}</button>
    <div className="soccerAnalysisStatuses" data-analysis-status={presentation.analysisStatus}><span>分析：<strong>{presentation.analysisLabel}</strong></span><span>篩選：<strong>{presentation.selectionLabel}</strong></span>{qaFlag&&<span>{qaLabels[qaFlag]||'檢核狀態待確認'}</span>}</div>
    {state?.error&&<p className="soccerAnalysisWarning" role="alert">{state.error}{data?'；上次資料僅供歷史查閱，不代表本次完成。':''}</p>}
    {state?.readerChanged&&<p className="soccerAnalysisWarning" role="status">原盤已變動或逾期，舊評分已移出排名。請查看上方原盤並等候更新。</p>}
    {state?.recoveryError&&<p className="soccerAnalysisWarning" role="alert">已保存分析載入失敗：{state.recoveryError}；可按「載入已保存分析」重試。</p>}
    {data&&<div className={`soccerAnalysisResult${historical?' soccerHistoricalResult':''}`}><p className="soccerAvailability">{historical?'上次資料・僅供歷史查閱':presentation.analysisStatus==='INSUFFICIENT_DATA'?'本次資料不足・尚無研究分布':data.status==='POSTSTART_AUDIT'?'賽後資料核對':data.predictionContext?.mode==='PREDICTION'?'預測分析・依現有資料':'比分研究・不列入正式排名'}｜{clock(data.observedAt)}{stale?'｜資料待更新':''}{data.persisted?'｜版本已保存':'｜本次未保存'}</p>
      {data.analysisStatus==='COMPLETED'&&!presentation.current&&presentation.analysisStatus!=='HISTORICAL'&&<p className="soccerAnalysisWarning">目前有效狀態待重新核對；此版本僅供歷史查閱。</p>}
      {!data.persisted&&<p className="soccerAnalysisWarning">{data.persistenceError}</p>}
      <SoccerProvisionalMarketResearch value={data.provisionalReaderResearch} result={data} game={game} shownDirections={data.directions}/>
      {state.historicalPredictionReadFailed && <p className="soccerAnalysisWarning" role="status">歷史盤口評分暫時無法更新。</p>}
      <SoccerMarketDirections historicalPrediction={state.historicalPrediction} directions={data.directions} unassignedQuotes={data.unassignedQuotes} game={game} result={{...data,publishedCurrent:data.publishedCurrent===true&&presentation.current}}/>
      <SoccerDeferredDetails className="soccerDetails soccerAnalysisDetails" label="詳細資料與研究">{() => <>
      <SoccerManualSimulation result={data} game={game}/>
      <details className="soccerDetails soccerProbabilityResearch"><summary>比分與勝平負研究（不是 S 分數）</summary>
      {prediction?<><h3>研究比分分布</h3><div className="soccerResearchOutcomes"><span>主勝 <strong>{pct(prediction.outcomes.home)}</strong></span><span>和局 <strong>{pct(prediction.outcomes.draw)}</strong></span><span>客勝 <strong>{pct(prediction.outcomes.away)}</strong></span></div><p className="soccerAvailability">模型平均進球：主 {prediction.homeRate.toFixed(2)}／客 {prediction.awayRate.toFixed(2)}。僅依歷史賽果，尚未加入陣容與 xG。</p></>:<p className="soccerAvailability">{prestart?'此場無適用的已訓練球隊資料。':'比賽開始後不補算賽前機率。'}</p>}
      <SoccerHalfTimeResearch halfTimePrediction={data.halfTimePrediction} halfTimeResearch={data.halfTimeResearch}/>
      </details>
      <SoccerPersonnelResearch prediction={data.personnelPrediction} research={data.personnelResearch} baseline={prediction} league={game.league} analysisCutoff={data.analysisCutoff||data.observedAt}/>
      <SoccerTeamXgPanel value={e.xg} game={game}/>
      <SoccerPrematchInputsPanel evidence={data.evidence}/>
      <SoccerModelDevelopmentPanel minutes={data.expectedMinutesResearch} conditions={data.conditionsResearch} matchXg={data.matchXgResearch} shotXg={data.shotXgResearch} evidence={data.evidence} game={game} analysisCutoff={data.analysisCutoff||data.observedAt}/>
      <details className="soccerDetails"><summary>先發、裁判與待核對資料</summary><SoccerSourceDocumentReceipt evidence={e} game={game}/><div className="soccerLineupGrid">{['home','away'].map(side=>{const t=e.teams[side],l=t.lineup;return <div key={side}><h4>{side==='home'?'主隊':'客隊'}先發</h4><p>{l.starters.length===11?(data.status==='POSTSTART_AUDIT'?'賽後名單':'資料源列出先發 11 人'):'先發尚未完整提供'}{l.formation?`｜${l.formation}`:''}</p>{l.starters.length>0&&<p>{l.starters.map(p=>p.name).join('、')}</p>}<p>替補名單 {l.bench.length} 人；預計分鐘尚未驗證。</p></div>;})}</div><p>裁判：{e.referee.officials?.map(o=>o.name).join('、')||'資料源尚未提供'}。名單公布時間尚無可核對資料。</p><ul>{data.missing.map(x=><li key={x.label}>{x.label}：尚未具備可驗證資料</li>)}</ul><p className="soccerAvailability">{e.source.provider} 取得時間：{clock(e.source.fetchedAt)}。已列出的先發仍需確認公布時點。</p></details>
      {data.providerPolicy?.rebateRateStatus==='USER_CONFIRMED'&&<p className="soccerAvailability">足球退水：{(data.providerPolicy.rebateRate*100).toFixed(0)}%（{data.providerPolicy.rebateRate}）；{data.providerPolicy.rebateBasis==='SETTLED_PRINCIPAL'&&data.providerPolicy.rebateApplicabilityStatus==='USER_CONFIRMED'?'按實際輸贏本金比例計算；全贏／全輸退1%，半贏／半輸退0.5%，贏20%退0.2%，走盤不退。':data.providerPolicy.rebateBasis==='TOTAL_PRINCIPAL'&&data.providerPolicy.rebateBasisStatus==='USER_CONFIRMED'?'按投注金額計算；適用條件與結算條款待核對。':'計算基數與結算條款待核對。'}</p>}
      <SoccerWorkloadPanel workload={e.workload}/>
      <SoccerRequirementDetails audit={data.requirements}/>
      <details className="soccerDetails"><summary>名單變動與上場核對</summary>
        {data.personnelComparison?.teams?.length>0?<><p>對照版本：{clock(data.personnelComparison.previousObservedAt)}。{data.personnelComparison.status==='PREMATCH_TO_ACTUAL_AUDIT'?'目前為賽後實際名單核對。':''}</p>{data.personnelComparison.teams.map(t=><div key={t.side}><strong>{t.side==='home'?'主隊':'客隊'}：{lineupChanges[t.status]}</strong>{t.added.length>0&&<p>新增先發：{t.added.map(p=>p.name).join('、')}</p>}{t.removed.length>0&&<p>不在目前先發：{t.removed.map(p=>p.name).join('、')}</p>}{t.formationBefore!==t.formationAfter&&<p>陣型：{t.formationBefore||'未提供'} → {t.formationAfter||'未提供'}</p>}</div>)}</>:<p>尚無可對照的先前完整資料；不把缺少名單當成預估錯誤。</p>}
        {e.minutesAudit?.status==='REGULATION_CLOCK_RECONSTRUCTED'?<><p>正規時鐘上場分鐘，不含補時；不等於實際經過時間，也不作為本場賽前輸入。</p>{['home','away'].map(side=><div key={side}><h4>{side==='home'?'主隊':'客隊'}上場紀錄</h4><div className="soccerTableWrap"><table className="soccerAuditTable"><thead><tr><th>球員</th><th>先發</th><th>時鐘分鐘</th></tr></thead><tbody>{e.minutesAudit.teams[side].players.filter(p=>p.appeared).map(p=><tr key={p.id}><td>{p.name}</td><td>{p.starter?'是':'否'}</td><td>{p.regulationClockMinutes.toFixed(1)}{p.addedTimeOnlyAppearance?'（補時登場）':''}</td></tr>)}</tbody></table></div></div>)}</>:<p>完整換人／上場分鐘尚未核對。賽前預估分鐘仍未啟用。</p>}
        <p className="soccerAvailability">名單變動不會直接加減比分機率；球員影響尚未通過模型驗證。</p>
      </details>
      <details className="soccerDetails"><summary>原盤結算核對表</summary><p>以下僅套用網站現有信用盤計算，供核對原盤文字。足球期間、派彩與退水適用條件尚未完成核對，不代表可下注。</p>{data.settlementReviews?.length?data.settlementReviews.map((m,i)=><div key={i}><h4>{m.kind==='TOTAL'?'大小':'讓球'} {m.rawLine}</h4><div className="soccerTableWrap"><table className="soccerAuditTable"><thead><tr><th>{m.kind==='TOTAL'?'總進球':'主隊淨勝球'}</th><th>{m.rows[0]?.outcomes[0].pick}</th><th>{m.rows[0]?.outcomes[1].pick}</th></tr></thead><tbody>{m.rows.map(r=><tr key={r.value}><td>{r.value}</td>{r.outcomes.map((o,j)=><td key={j}>{shareText(o)}</td>)}</tr>)}</tbody></table></div></div>):<p>尚無已配對原盤，無法產生核對表。</p>}</details>
      <details className="soccerDetails"><summary>歷史研究與限制</summary><p>回顧測試期：2025 年。可評估 {data.researchValidation.test.metrics.count}／{data.researchValidation.test.metrics.total} 場，覆蓋 {pct(data.researchValidation.test.metrics.coverage)}。</p><p>1X2 Log Loss {data.researchValidation.test.metrics.logLoss?.toFixed(3)??'—'}；Brier {data.researchValidation.test.metrics.brier?.toFixed(3)??'—'}（越低越好）。不代表投注勝率或獲利。</p><p>資料為事後補抓，未證明歷史賽前可取得性。歐冠尚未加入國內聯賽強度映射；半場研究不能替代人員影響、足球信用盤結算與正式收益驗收。</p></details>
      {data.researchValidation.rolling&&<details className="soccerDetails"><summary>逐年滾動研究檢查</summary><p>每期只用更早資料選參數。這是事後取得資料的診斷，不是新的未碰過測試或投注績效。</p><div className="soccerTableWrap"><table className="soccerAuditTable"><thead><tr><th>年份</th><th>覆蓋</th><th>低比分模型誤差</th><th>獨立模型誤差</th><th>差異區間</th></tr></thead><tbody>{data.researchValidation.rolling.folds.map(f=><tr key={f.testYear}><td>{f.testYear}</td><td>{f.metrics.count}／{f.metrics.total}</td><td>{f.metrics.logLoss?.toFixed(3)??'—'}</td><td>{f.referenceMetrics.logLoss?.toFixed(3)??'—'}</td><td>{f.comparison.interval?`${f.comparison.interval.lower.toFixed(4)} ～ ${f.comparison.interval.upper.toFixed(4)}`:'樣本不足'}</td></tr>)}</tbody></table></div><p>誤差採 1X2 Log Loss，越低越好。差異為「低比分模型減獨立模型」，區間以 UTC 週為單位重抽樣；不含選模或資料取得偏誤。各年度尚未呈現一致改善，維持研究模式。</p></details>}
      </>}</SoccerDeferredDetails>
    </div>}
    <details className="soccerDetails"><summary>已保存版本與嘗試</summary><button type="button" className="secondary" disabled={history.loading} onClick={loadHistory}>{history.loading?'讀取中…':history.entries.some(entry=>entry.failed)?'重試未載入版本':'讀取最近紀錄'}</button>{history.loaded&&history.entries.length>0&&versions.length<history.entries.length&&<p role="status">已載入 {versions.length}/{history.entries.length} 個版本</p>}{history.error&&<p role="alert">{history.error}</p>}{history.loaded&&!history.entries.length&&<p>此場尚無已保存資料版本。</p>}<SoccerRunHistory runs={history.runs||[]}/>{versions.map(v=><div className="soccerSavedVersion" key={v.revision}><p>{clock(v.observedAt)}｜{v.analysisStatus==='INSUFFICIENT_DATA'?'資料不足':v.status==='POSTSTART_AUDIT'?'賽後核對':'賽前研究'}</p>{v.prediction&&<p>主 {pct(v.prediction.outcomes.home)}／和 {pct(v.prediction.outcomes.draw)}／客 {pct(v.prediction.outcomes.away)}</p>}<p className="soccerAvailability">當時原盤：{v.readerEvidence?.observedAt?clock(v.readerEvidence.observedAt):'無已配對原盤'}；資料與盤口保留原版本。</p></div>)}</details>
  </section>;
}
