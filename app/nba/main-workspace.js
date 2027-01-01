'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { NBA_TEAM_LABELS, nbaGameCompetitionLabel } from '../../lib/nba/labels.js';
import { taipeiDate, validDate } from '../../lib/nba/identity.js';
import { NBA_JOB_STORAGE, validNbaJob, mergeNbaAnalysisResults, nbaResultQuoteCurrent, sameNbaAnalysisGame, nbaAnalysisMatchesGame } from '../../lib/nba/analysis-job-display.js';
import { nbaMarketScore, nbaMissingScoreReason } from '../../lib/nba/market-score.js';
import { nbaMarketDisplayState } from '../../lib/nba/market-display-state.js';
import { buildNbaBetReminder } from '../../lib/nba/shadow-ranking.js';
import NbaShadowRanking from './shadow-ranking.js';
import NbaPointsComparison from './points-comparison.js';
import { NbaBetRecordProviders, NbaBetRecordButton, NbaBetRecords } from './bet-records.js';
import AnalysisNotificationControl from '../analysis-notification-control.js';
import AllLeagueProgress from '../all-league-progress.js';
import { backgroundStartWasDefinitivelyRejected } from '../../lib/background-start-request-journal.js';
import { loadNbaUpcomingBoard, loadNbaOpenBoards, nbaDisplayRows, nbaPendingRecheck, nbaOpenRow, nbaCompletionSummary, nbaNavigationDate } from '../../lib/nba/analysis-ui-policy.js';
import { prepareNbaNotification } from '../../lib/nba/analysis-notification-start.js';
import { nbaBatchFinished, summarizeNbaBatchOutcome } from '../../lib/nba/analysis-outcome.js';
import { nbaOpeningMarketCoverage } from '../../lib/nba/league-indicator.js';
import { nbaRowCanWaitForReader, waitForNbaReader } from '../../lib/nba/reader-analysis-wait.js';

const NbaDataWorkspace = dynamic(() => import('./workspace.js'), { ssr: false });
const NbaForwardValidationPanel = dynamic(() => import('./forward-validation-panel.js'), { ssr: false });
const name = team => NBA_TEAM_LABELS[team?.abbreviation] || team?.name || '球隊待核對';
const num = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const localTime = value => Number.isFinite(Date.parse(value || '')) ? new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)) : '—';
const statusText = value => ({ queued: '排隊中', running: '分析中', ready: '已分析', reference: '跨季基準', insufficient: '資料不足', blocked: '核對未通過', failed: '分析失敗' }[value] || '尚未分析');
const nbaRowReadOnly = row => row?.readOnly === true || row?.scheduleVerified === false;
const openingMarketLabels = { fullTotal: '全場大小', fullRunline: '全場讓分', firstHalfTotal: '上半大小', firstHalfRunline: '上半讓分' };
const openingCheckLabels = { samples: '驗證場數', earlySamples: '開季驗證場數', modelMAE: '全季平均誤差（MAE）', earlyModelMAE: '開季平均誤差（MAE）', modelBrier: '機率誤差（Brier）', modelLogLoss: '機率誤差（Log Loss）', acceptanceFlag: '市場驗證狀態' };
function openingValidationView(value, market) {
  const variable = ({ fullTotal: 'fullTotal', fullRunline: 'fullMargin', firstHalfTotal: 'halfTotal', firstHalfRunline: 'halfMargin' })[market];
  const v6Total=['fullTotal','firstHalfTotal'].includes(market)&&value?.modelVersion==='nba-opening-totals-early-baseline-hybrid-v6';
  if (!variable || value?.version !== 'nba-opening-validation-diagnostics-v1' || value.league !== 'NBA'
    || value.market !== market || value.variable !== variable || value.modelVersion !== 'nba-regular-cross-season-v1'&&!v6Total
    || !['PASS', 'FAIL'].includes(value.status) || !Array.isArray(value.checks)) return null;
  const checks = value.checks.filter(check => openingCheckLabels[check?.id] && ['PASS', 'FAIL'].includes(check.status));
  if (!checks.length || new Set(checks.map(check => check.id)).size !== checks.length) return null;
  const number = (n, digits = 0) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n.toFixed(digits) : '未提供';
  return {
    status: value.status,
    validationBasis:v6Total?'earlier_era_external_retrospective':'temporal_holdout',
    year: Number.isInteger(value.validationYear) ? value.validationYear : null,
    samples: number(value.samples), earlySamples: number(value.earlySamples), probabilitySamples: number(value.probabilitySamples),
    failed: checks.filter(check => check.status === 'FAIL').map(check => openingCheckLabels[check.id]),
    checks: checks.map(check => {
      const digits = ['modelBrier', 'modelLogLoss'].includes(check.id) ? 5 : ['modelMAE', 'earlyModelMAE'].includes(check.id) ? 2 : 0;
      const format = n => check.id === 'acceptanceFlag' ? typeof n === 'boolean' ? n ? '通過' : '未通過' : '未提供' : number(n, digits);
      return { id: check.id, label: openingCheckLabels[check.id], actual: format(check.actual), baseline: format(check.baseline), status: check.status,
        comparison: check.comparison === 'at_least' ? '不得少於基準' : check.comparison === 'at_most' ? '不得高於基準' : '需符合基準' };
    }),
  };
}
function NbaMarketValidation({ diagnostics, market }) {
  const view = openingValidationView(diagnostics, market);
  if (!view || view.status !== 'FAIL') return null;
  const failures = view.failed.filter(label => label !== openingCheckLabels.acceptanceFlag);
  return <div className="nbaMarketValidation">
    <p className="muted">{failures.length ? `${failures.join('、')}未通過` : '此市場歷史驗證未通過'}；暫不產生 W／R／S。</p>
    <details className="rankingDetails"><summary>未通過原因與驗證數據</summary>
      <p>{view.year ? `${view.year} ${view.validationBasis==='earlier_era_external_retrospective'?'跨時代回溯外部驗證':'驗證'}球季｜` : ''}驗證 {view.samples} 場，開季 {view.earlySamples} 場；機率驗證 {view.probabilitySamples} 場。</p>
      <p>場數須達基準；誤差不得高於基準。</p>
      <div style={{ maxWidth: '100%', overflowX: 'auto' }}><table style={{ minWidth: '380px', width: '100%' }} aria-label={`${openingMarketLabels[market]}歷史驗證數據`}>
        <thead><tr><th scope="col">檢查</th><th scope="col">模型／現況</th><th scope="col">基準／要求</th><th scope="col">結果</th></tr></thead>
        <tbody>{view.checks.map(check => <tr key={check.id}><th scope="row">{check.label}</th><td>{check.actual}</td><td>{check.baseline}</td><td title={check.comparison}>{check.status === 'PASS' ? '通過' : '未通過'}</td></tr>)}</tbody>
      </table></div>
      <p>以上核對比分與參考門檻機率，不代表實際歷史盤口下注勝率。</p>
    </details>
  </div>;
}
const store = job => { try { localStorage.setItem(NBA_JOB_STORAGE, JSON.stringify(job)); return true; } catch { return false; } };
async function api(url, options = {}, timeout = 30000) {
  const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', ...options, signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout) });
  const data = await response.json();
  if (!response.ok || data.ok === false) throw Object.assign(new Error(response.status === 401 ? '登入已過期，請重新登入。' : data.error || 'NBA 資料暫時無法取得'), { status: response.status, code: data.code, jobStatus: data.status });
  return data;
}

export function NbaGameCard({ row, now, onAnalyze, busy }) {
  const result = row.result;
  const awaiting = row.awaitingQuote === true;
  const readOnly = nbaRowReadOnly(row);
  const assessment = result?.assessment;
  const prediction = result?.prediction;
  const preseason = result?.preseasonAnalysis;
  const regular = result?.regularAnalysis;
  const opening = result?.openingAnalysis;
  const halfAdjustment = opening && result.marketAnalyses?.firstHalfRunline?.pointsAdjustment;
  const halfMargin = halfAdjustment?.halfMargin;
  const pointsMarkets = opening ? Object.keys(openingMarketLabels).filter(key => {
    const market = result.marketAnalyses?.[key];
    return market?.status === 'ready' && market.pointsAdjustment?.version === 'nba-points-v1'
      && Number.isFinite(market.pointsAdjustment.baselineQuantity) && Number.isFinite(market.quantity);
  }) : [];
  const validationPending = opening ? Object.entries(result?.marketAnalyses || {}).filter(([key, market]) => market?.status === 'insufficient' && openingValidationView(market?.validationDiagnostics, key)?.status === 'FAIL').map(([key]) => openingMarketLabels[key]) : [];
  const estimatedMarkets = opening ? Object.entries(result?.marketAnalyses || {}).filter(([key, market]) => openingMarketLabels[key] && market?.status === 'ready').map(([key]) => openingMarketLabels[key]) : [];
  const pendingMarkets = readOnly ? [] : Object.entries(openingMarketLabels).filter(([key]) => row.quote?.[key] && nbaMarketDisplayState(row, key, now).label === '待補分析').map(([, label]) => label);
  const hasMarketEstimate = Object.values(result?.marketAnalyses || {}).some(market => market?.status === 'ready');
  const pendingAnalysis = pendingMarkets.length > 0 && !['queued', 'running', 'failed', 'blocked'].includes(row.jobState);
  const noOpeningMarket = opening && result.status === 'insufficient' && !validationPending.length;
  const reference = result?.status === 'reference' ? result.referencePrediction : null;
  const current = !readOnly && nbaResultQuoteCurrent(row, now);
  const historical = result?.status === 'ready' && !current && row.jobState === 'ready';
  const analysisQuoteTime = result?.source?.quoteObservedAt || result?.observedAt;
  const canWait = !awaiting && !row.readerUpdateRequired && row.quote?.marketStatus === 'open' && nbaRowCanWaitForReader(row, now);
  const canAnalyze = !readOnly && !row.readerUpdateRequired && row.canAnalyze && now - Date.parse(row.observedAt) < 180000
    && now - Date.parse(row.pageActivityAt || row.observedAt) < 180000 && Date.parse(row.game.startTime) > now;
  return <section className="gameCard" data-nba-game={row.game.id}>
    <div className="gameHead"><div><h2>{name(row.game.away)}（客）@ {name(row.game.home)}（主）</h2><p>{localTime(row.game.startTime)}（台灣）｜{row.game.season?.label}｜{nbaGameCompetitionLabel(row.game)}</p></div>
      <span className={`state ${readOnly || historical || pendingAnalysis || validationPending.length ? 'unopened' : row.jobState === 'ready' ? 'done' : row.jobState === 'insufficient' || row.jobState === 'blocked' ? 'unopened' : row.jobState || 'queued'}`}>{readOnly ? '已保存分析｜賽程待核對' : awaiting ? '等待新盤' : pendingAnalysis ? hasMarketEstimate ? '部分市場已分析' : '待補分析' : validationPending.length ? estimatedMarkets.length ? '部分市場已分析' : '市場驗證未通過' : noOpeningMarket ? '尚無可分析市場' : historical ? '上次分析' : statusText(row.jobState)}</span></div>
    {readOnly && <p className="noticeBox" role="status">以下為已保存分析，目前賽程與盤口尚未核對；僅供查閱，暫不開放重新分析或新增下注紀錄。</p>}
    <p className="nbaQuoteTime">{awaiting ? analysisQuoteTime ? `上次分析盤口 ${localTime(analysisQuoteTime)}` : '盤口待同步' : row.observedAt ? `盤口 ${localTime(row.observedAt)}` : '盤口待同步'}{result?.generatedAt && `｜分析 ${localTime(result.generatedAt)}`}</p>
    {pendingMarkets.length > 0 && <p className="muted">{pendingMarkets.join('、')}待補分析。請按「分析全部 NBA」或本場分析按鈕補齊。</p>}
    {opening && <p className="muted">開季分析｜上一季基準＋本季表現。{estimatedMarkets.length > 0 && `${estimatedMarkets.join('、')}已產生估計。`}{validationPending.length > 0 ? `${validationPending.join('、')}待驗證，暫不計分。` : '未開盤或核對未完成的市場不產生估計。'}</p>}
    {regular && <p className="muted">例行賽模型｜使用本季已核對的賽果，未套用開季校正。</p>}
    {reference && <p className="muted">跨季基準，尚未校正。</p>}
    {(prediction || reference) && <details className="rankingDetails"><summary>{pointsMarkets.length ? '原始比分預估與樣本' : '比分預估與樣本'}</summary>
    {prediction && !preseason && !opening && <div className="detailGrid"><div><span>原比分總分</span><b>{num(prediction.baseTotal)}</b></div><div><span>校正後總分</span><b>{num(prediction.total)}</b></div><div><span>總分修正</span><b>{prediction.correction > 0 ? '+' : ''}{num(prediction.correction)}</b></div><div><span>參考方向</span><b>{assessment?.direction === 'over' ? '大分' : assessment?.direction === 'under' ? '小分' : '未定'}</b></div></div>}
    {opening && <div className="detailGrid"><div><span>全場預估分差（主−客）</span><b>{num(opening.fullMargin)}</b></div><div><span>上半預估分差（主−客）</span><b>{num(opening.halfMargin)}</b></div><div><span>跨季誤差樣本</span><b>{opening.distributionSamples}</b></div><div><span>本季主／客隊已打場次</span><b>{opening.baseline.home.currentGames}／{opening.baseline.away.currentGames}</b></div></div>}
    {regular && <div className="detailGrid"><div><span>全場預估分差（主−客）</span><b>{num(regular.fullMargin)}</b></div><div><span>上半預估總分</span><b>{num(regular.halfTotal)}</b></div><div><span>上半預估分差（主−客）</span><b>{num(regular.halfMargin)}</b></div><div><span>上半誤差樣本</span><b>{regular.halfSamples}</b></div></div>}
    {preseason && <><div className="detailGrid"><div><span>主隊預估得分</span><b>{num(prediction.home)}</b></div><div><span>客隊預估得分</span><b>{num(prediction.away)}</b></div><div><span>全場預估總分</span><b>{num(preseason.fullTotal)}</b></div><div><span>上半預估總分</span><b>{num(preseason.halfTotal)}</b></div></div><p className="muted">季前賽校正 {preseason.trainingSamples} 場；誤差樣本 {preseason.distributionSamples} 筆。左側為 S 分數；勝率與 W／R 列於明細。</p></>}
    {reference && <><div className="noticeBox">跨季基準，尚未校正。</div><div className="detailGrid"><div><span>主隊基準得分</span><b>{num(reference.homePoints)}</b></div><div><span>客隊基準得分</span><b>{num(reference.awayPoints)}</b></div><div><span>基準總分</span><b>{num(reference.total)}</b></div><div><span>來源球季</span><b>{reference.sourceSeasonYear - 1}–{String(reference.sourceSeasonYear).slice(-2)} 例行賽</b></div></div></>}
    </details>}
    {['ready', 'reference'].includes(result?.status) && !current && <p className="muted">{readOnly ? '已保存分析｜目前賽程與盤口尚未核對。' : '舊分析｜盤口已更新、過期或已開賽。'}</p>}
    {result?.status === 'insufficient' && <div className="noticeBox">{opening ? validationPending.length ? '開季市場驗證未通過｜原盤口已保留，請查看各市場的驗證原因。' : '目前沒有可分析的開季市場｜請查看各市場狀態與原因。' : <>資料不足｜{result.training?.availableGames ?? 0}／{result.training?.minimumResiduals ?? 50} 筆同季樣本。</>}</div>}
    {(row.reason || row.jobError) && <p className="muted">{row.jobError || row.reason}</p>}
    <div className="nbaMarketList">{[['fullTotal', '全場大小'], ['fullRunline', '全場讓分'], ['firstHalfTotal', '上半大小'], ['firstHalfRunline', '上半讓分']].map(([key, label]) => {
      const modelMarket = result?.marketAnalyses?.[key];
      const marketDisplay = nbaMarketDisplayState(row, key, now);
      const analyzed = marketDisplay.analyzed;
      const live = row.quote?.[key];
      const market = readOnly ? analyzed || result?.quotes?.[key] : awaiting ? analyzed : live;
      const total = key.endsWith('Total');
      const showHistory = !readOnly && !awaiting && analyzed && !marketDisplay.matches;
      const pointsNote = pointsMarkets.includes(key) && <p className="scoreMeta">
        {key === 'firstHalfRunline' && halfMargin ? '開季校正 K=100' : key.startsWith('firstHalf') ? '本季校正' : '跨季比分誤差加權'}｜{total ? '預估總分' : '預估分差（主減客）'}
        {' '}{num(modelMarket.pointsAdjustment.baselineQuantity)} → <strong>{num(modelMarket.quantity)}</strong>
      </p>;
      const title = price => `${price?.line || '—'}${price && !total ? `｜${price.lineSide === 'home' ? '主隊' : '客隊'}讓分` : ''}`;
      function renderSides(price, { showEstimates, showRecord, allowNew, previousRecord }) {
        if (!price) return null;
        const choices = total ? [
          ['over', '大分', price.overWater, assessment?.positiveExpectedNet],
          ['under', '小分', price.underWater, assessment?.negativeExpectedNet],
        ] : [
          ['away', `${name(row.game.away)}（客）${price.lineSide === 'away' ? '讓分' : '受讓'}`, price.awayWater],
          ['home', `${name(row.game.home)}（主）${price.lineSide === 'home' ? '讓分' : '受讓'}`, price.homeWater],
        ];
        return choices.map(([side, pick, water, legacyEstimate]) => {
          const estimate = showEstimates && modelMarket?.status === 'ready' ? modelMarket.sides[side] : null;
          const scoring = nbaMarketScore(estimate);
          const review = key === 'fullRunline' && side === price.lineSide
            ? (price === analyzed ? marketDisplay.previousReview : marketDisplay.currentReview) : null;
          const observing = (key === 'firstHalfTotal' && side === 'over') || review?.observationOnly;
          return <div className="scoreRow" key={side}><div className={`score ${observing ? 'researchOnlyScore' : scoring?.score >= 8.5 ? 'strongest' : 'pass'}`} title="S 分數"><small>S 分數</small>{scoring ? scoring.score.toFixed(1) : '—'}</div><div className="scoreBody"><div className="scorePick">{pick}{review && <div className="scoreMeta">{review.label}</div>}{observing && <strong className="warningLine">觀察中｜不列入候選或提醒</strong>}</div><div className="scorePrice">水位 {num(water, 3)}</div><div className="scoreMeta">{estimate ? `估計勝率 ${(estimate.winProbability * 100).toFixed(2)}%` : marketDisplay.label}</div>{estimate ? <div className="scoreMeta">W {num(estimate.expectedNet)}%｜R {scoring ? `${num(estimate.robustExpectedNet)}%` : '—'}{!scoring && <div>{nbaMissingScoreReason(estimate, result)}</div>}</div> : showEstimates ? <div className="scoreMeta">每 100 元淨額 {num(legacyEstimate)} 元</div> : null}
            {estimate && <details className="rankingDetails"><summary>估計明細</summary><p>模型估計勝率 {(estimate.winProbability * 100).toFixed(2)}%｜走水 {(estimate.pushProbability * 100).toFixed(2)}%。W／R 為每 100 元含退水淨額。</p></details>}
          </div>{showRecord && <div className="rowActions"><NbaBetRecordButton allowNew={allowNew} entry={{ game: row.game, marketKey: key, side,
            analysisRevision: allowNew ? marketDisplay.analysisRevision : undefined, ...previousRecord,
            line: price.line, lineSide: total ? null : price.lineSide, water, away: name(row.game.away), home: name(row.game.home) }}/></div>}</div>;
        });
      }
      return <div className={`marketBlock actualMarket ${market ? '' : 'nbaUnavailableMarket'}`} key={key}><h3>{label}｜{title(market)}</h3>
        {awaiting && market ? <p className="muted">上次分析的盤口與水位，僅供核對已下的紀錄。</p> : readOnly && market ? <p className="muted">以下為保存時的盤口與水位。</p> : marketDisplay.message && <p className="muted">{marketDisplay.message}</p>}
        {analyzed && (readOnly || awaiting || marketDisplay.matches) && pointsNote}
        {modelMarket?.status === 'insufficient' && openingValidationView(modelMarket.validationDiagnostics, key)?.status === 'FAIL' && <NbaMarketValidation diagnostics={modelMarket.validationDiagnostics} market={key}/>}
        {renderSides(market, { showEstimates: !!analyzed && (readOnly || awaiting || marketDisplay.matches), showRecord: !readOnly, allowNew: !readOnly && (!awaiting || !!marketDisplay.previousRecord),
          previousRecord: awaiting ? { ...marketDisplay.previousRecord, awaitingQuote: true } : undefined })}
        {showHistory && <details className="rankingDetails"><summary>上次分析｜{title(analyzed)}</summary>
          <p className="muted">分析盤口時間 {localTime(analysisQuoteTime)}</p>
          {pointsNote}
          {renderSides(analyzed, { showEstimates: true, showRecord: !live, allowNew: !!marketDisplay.previousRecord, previousRecord: marketDisplay.previousRecord })}
        </details>}
      </div>;
    })}</div>
    {!awaiting && <button className="secondary" disabled={busy || !(canAnalyze || canWait)} onClick={() => onAnalyze(row.game.sourceId)}>{canWait ? '等新盤後分析這一場' : row.result ? '重新分析這一場' : '分析這一場'}</button>}
    <details className="details"><summary>分析明細</summary>
      {pointsMarkets.length > 0 && <p>各盤口箭頭左側是原始預估，右側是計算機率與 W、R、S 的校正值。
        {pointsMarkets.some(key => key.startsWith('full')) && '全場依較早比賽的比分誤差調整跨季與本季模型的權重。'}
        {pointsMarkets.some(key => key.startsWith('firstHalf')) && '上半場只採本季盤口校正。'}
      </p>}
      {halfMargin && <p>上半讓分與受讓共用同一個預估分差。本季有 {halfMargin.localCount} 場校正樣本，保留模型與盤口差距的 {num(100 * halfMargin.weight)}%。
        分差從 {num(halfMargin.unshrunk)} 分調整到 {num(halfAdjustment.quantity)} 分，盤口參考值為 {num(halfAdjustment.line)} 分。</p>}
      {opening && <><p>開季使用上一季已核對的例行賽作基準，以本季較早比賽逐步更新；同日及未來賽果不納入。本季樣本足夠後，會接回原本的本季模型；S 仍需完整壓力樣本。</p>{opening.totalsValidation ? <><p>大小分：兩隊本季皆未滿 10 場時，比分預估維持既有基準；之後使用逐步校正。大小分機率以各自的較早比賽誤差估計，上半場另用前兩節實際比分。</p><p>大小分驗證：{opening.totalsValidation.validationYear} 球季跨時代回溯外部驗證，另核對 2021–2026 既有資料；不是前瞻驗證。讓分維持原 {opening.validationYear} 球季時間切分驗證。各市場分別檢查比分誤差與參考門檻機率；未通過者不產生 W／R／S。</p></> : <p>獨立時間切分驗證球季 {opening.validationYear}；跨季誤差 {opening.distributionSamples} 筆。各市場分別核對比分誤差與參考門檻機率；未通過者保留原盤口，不產生 W／R／S。這不是實際歷史盤口下注勝率。</p>}{opening.limitations.map(text=><p key={text}>{text}</p>)}</>}
      {regular ? <><p>全場大小保留節奏與休息校正；全場讓分採主客比分差。上半場由已核對前兩節比分另行擬合，排除延長賽。</p><p>資料截止 {regular.through}；全場誤差 {regular.fullSamples} 筆，上半場 {regular.halfSamples} 筆。只使用同球季、同賽制且日期較早的結果。</p><p>W 使用最近資料權重（半衰期 30 天）；R 取前三個互不重疊的 30 天區塊與 W 的最低值，每區需 30 筆，不足不產生 R／S。</p>{regular.limitations.map(text => <p key={text}>{text}</p>)}</> : preseason ? <><p>以上一季兩隊得分與失分作為輸入，用較早季前賽擬合總分和分差；全場及上半場分開校正。固定 ridge 縮減係數，沒有直接將大分改選小分。</p><p>訓練球季 {preseason.sourceSeasonYears.join('、')}，資料截止 {preseason.through}。誤差按逐場較早日期產生，同日與未來結果不納入。</p><p>各盤口依當前讓分方、信用盤部分輸贏與雙邊水位，計算勝／負／走水及每 100 元淨額。估計不代表實際歷史下注勝率。</p>{preseason.validation?.map(record => <p key={record.seasonYear}>歷史時間切分 {record.seasonYear} 球季 {record.samples} 場：全場總分平均誤差 {num(record.metrics.fullTotal.modelMAE)}（上季基準 {num(record.metrics.fullTotal.previousRegularBaselineMAE)}）；全場分差 {num(record.metrics.fullMargin.modelMAE)}（基準 {num(record.metrics.fullMargin.previousRegularBaselineMAE)}）。</p>)}{preseason.limitations.map(text => <p key={text}>{text}</p>)}</> : reference ? <><p>主隊預估＝（主隊上季平均得分 {num(reference.home.pointsFor)}＋客隊上季平均失分 {num(reference.away.pointsAgainst)}）÷2；客隊同樣計算。</p><p>主隊 {reference.home.games} 場、客隊 {reference.away.games} 場；資料截止 {reference.through}，全部早於本場。</p>{reference.limitations.map(text => <p key={text}>{text}</p>)}</> : assessment && !opening ? <><p>歷史節奏 {num(assessment.paceProxy?.estimatedPace)}；以兩隊賽前最近五場節奏與前場日期間隔修正總分，不是直接將大分改選小分。</p>
        {['away', 'home'].map(side => <p key={side}>{name(row.game[side])}：節奏樣本 {assessment.paceProxy?.[side]?.count ?? 0} 場；前場 {assessment.restProxy?.[side]?.priorDate || '—'}，日期間隔 {assessment.restProxy?.[side]?.gapDays ?? '—'} 天。</p>)}
        <p>校正 {assessment.calibrationSamples} 筆，截止 {assessment.calibrationThrough}；誤差分布 {assessment.distributionSamples} 筆，截止 {assessment.distributionThrough}。分析盤口 {result.quote?.line}｜{localTime(analysisQuoteTime)}。</p></> : <p>尚無可核對的分析原因。</p>}
      <p>歷史分布估計不是已驗證的賽前勝率或 EV；此 NBA 模型目前不開放下注執行。傷停和陣容尚未納入修正。</p>
      {result?.trainingPipeline && <p>歷史資料更新：{result.trainingPipeline.status || '已核對'}；新增歷史 {result.trainingPipeline.liveGames ?? 0} 場。完賽資料只供較晚日期使用。</p>}
      {result?.personnelEvidence && <p>本場人員來源核對：{result.personnelEvidence.status}；傷停 {result.personnelEvidence.coverage?.injuries}；先發 {result.personnelEvidence.coverage?.lineups}。資料不完整不代表全員健康；目前只保存觀測，不修改模型比分。</p>}
      {result?.status === 'ready' && <p>{result.persistence?.persisted ? '本次預測與原盤口已永久保存，可供日後前瞻驗證。' : '本次預測尚未取得永久保存確認，不能計入前瞻驗證樣本。'}</p>}
      {result?.issues?.map((issue, index) => <p key={index}>{issue.message}</p>)}
    </details>
  </section>;
}

export default function NbaMainWorkspace({ active, openScope, allRun, preparedScope, notificationJob, onAnalyzeAll, otherBusy, onBusyChange, onDateChange, onBatchProgress, onJobChange, onBoardStateChange, onHighScoreStatusChange, allLeagueBetStatuses, onSelectSoccer }) {
  const [selectedDate, setDate] = useState(() => taipeiDate(Date.now()));
  const [allRows, setRows] = useState([]);
  const [view, setView] = useState('board');
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState('');
  const [job, setJobState] = useState(null);
  const [progress, setProgress] = useState(null);
  const [reconnectRevision, setReconnectRevision] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [loadedReaderStatus, setReaderStatus] = useState('waiting');
  const [readOnlyBoard, setReadOnlyBoard] = useState(false);
  const [readerCoverage, setReaderCoverage] = useState(null);
  const [readerDiagnostic, setReaderDiagnostic] = useState(null);
  const [waitingForReader, setWaitingForReader] = useState(false);
  const [historyDate, setHistoryDate] = useState('');
  const openScopeRef = useRef(openScope); openScopeRef.current = openScope;
  const datesKey = openScope?.dates.join(',');
  const openDates = useMemo(() => datesKey === undefined ? null : datesKey.split(',').filter(validDate), [datesKey]);
  // A representative day is kept only for the existing league status indicator.
  const date = openDates ? openDates[0] || taipeiDate(now) : selectedDate;
  // The visible slate owns history and the per-day ledger. Only the live
  // subset can produce reminders, counts, single-game selections or jobs.
  const displayRows = useMemo(() => openDates ? nbaDisplayRows(allRows, openDates, now) : allRows, [allRows, openDates, now]);
  const rows = useMemo(() => openDates ? displayRows.filter(row => !row.awaitingQuote) : displayRows, [displayRows, openDates]);
  const awaitingRows = displayRows.filter(row => row.awaitingQuote);
  const readerStatus = openDates && !rows.length && loadedReaderStatus === 'fresh' ? (awaitingRows.some(row => row.observedAt) ? 'stale' : 'waiting') : loadedReaderStatus;
  const ledgerDates = openDates && [...new Set(displayRows.map(row => row.game.taipeiDate))];
  const readerWait = useRef(null);
  // A new selection or incoming job supersedes a pending local click.
  useEffect(() => () => readerWait.current?.abort(), [active, allRun?.runId, notificationJob?.runId]);
  const notification = useRef(null);
  const rowsRef = useRef(allRows); rowsRef.current = allRows;
  const dateRef = useRef(date); dateRef.current = date;
  const requestRevision = useRef(0);
  const operation = useRef(false);
  const jobRef = useRef(job);
  function setJob(next) {
    jobRef.current = next;
    setJobState(next);
  }
  const explicitDate = useRef(false);
  useEffect(() => {
    const target = nbaNavigationDate(window.location.search);
    if (target && !openScopeRef.current) { explicitDate.current = true; dateRef.current = target; setDate(target); }
  }, []);
  const running = starting || ['starting', 'running'].includes(job?.status);
  // A validated NBA result releases this league even while the all-league
  // workflow is finishing the other leagues. A progress counter alone does
  // not prove its result has been received.
  const batchActive = ['preparing', 'running'].includes(allRun?.state);
  const nbaBatchLoaded = allRun?.state === 'running' && Boolean(allRun.runId)
    && allRun.leagues?.NBA?.resultLoaded === true
    && (job?.supersedesBatchRunId === allRun.runId
      || job?.runId === allRun.runId && job.date === allRun.leagues.NBA.boardDate && job.status === 'completed');
  const busy = running || openScope?.busy || ((otherBusy || batchActive) && !nbaBatchLoaded);
  const trackBoard = active || Boolean(onHighScoreStatusChange) || validNbaJob(job) || Number(allRun?.leagues?.NBA?.total) > 0;
  useEffect(() => { onBusyChange(running); }, [running, onBusyChange]);
  useEffect(() => { onJobChange?.(job); }, [job, onJobChange]);
  useEffect(() => { onDateChange(date, openDates ? false : explicitDate.current); }, [date, onDateChange, openDates]);
  useEffect(() => {
    if (openScopeRef.current || !validDate(preparedScope?.date) || operation.current || preparedScope.date === dateRef.current) return;
    dateRef.current = preparedScope.date; setDate(preparedScope.date); setRows([]); setReaderCoverage(null); setSelected(''); setProgress(null);
  }, [preparedScope]);
  useEffect(() => { try { const saved = JSON.parse(localStorage.getItem(NBA_JOB_STORAGE) || 'null'); if (validNbaJob(saved) && (!explicitDate.current || saved.date === dateRef.current)) { setJob(saved); if (saved.status === 'running' || saved.status === 'starting') setDate(saved.date); } } catch {} }, []);
  useEffect(() => {
    const incoming = notificationJob || (allRun?.runId && Number(allRun.leagues?.NBA?.total) > 0 ? { runId: allRun.runId, date: allRun.leagues.NBA.boardDate, startedAt: allRun.startedAt } : null);
    if (!validNbaJob(incoming) || jobRef.current?.runId === incoming.runId || jobRef.current?.supersedesBatchRunId === incoming.runId
      || Date.parse(jobRef.current?.startedAt || '') > Date.parse(incoming.startedAt || '')
      || !notificationJob && allRun?.state === 'completed' && (openScopeRef.current || incoming.date !== dateRef.current)) return;
    const next = { ...incoming, status: 'running' }; store(next); setJob(next); setDate(next.date);
  }, [allRun?.runId, allRun?.leagues?.NBA?.total, notificationJob]);
  // Keep the outer league summary current when NBA is hidden, including expiry/start time.
  useEffect(() => { setNow(Date.now()); const timer = setInterval(() => setNow(Date.now()), active ? 1000 : 15000); return () => clearInterval(timer); }, [active]);

  async function load(target = dateRef.current, { followLatest = true, signal, recheck = false, selectedGame, preserveError = false } = {}) {
    const scope = openScopeRef.current;
    const loadBoard = value => api(`/api/nba/analysis-board?date=${encodeURIComponent(value)}`, { signal });
    // A single-game wait refreshes only that fixture's day. Never replace the
    // multi-day list with one response or follow another date during the wait.
    if (scope && selectedGame) {
      const board = await loadBoard(target);
      if (signal?.aborted) return null;
      if (board.league !== 'NBA' || board.date !== target || !openScopeRef.current?.dates.includes(target)
        || !board.rows?.some(row => sameNbaAnalysisGame(row.game, selectedGame)))
        throw new Error('所選 NBA 比賽已變更或盤口已關閉，請重新讀取。');
      return board;
    }
    const revision = ++requestRevision.current; setLoading(true); if (!preserveError) setError('');
    // A saved model result is still useful, but cannot vouch for a live price.
    // Drop only the unconfirmed Reader fields, never the accepted analysis or ledger.
    function holdQuotes(reason, scheduleUnavailable = false) {
      setReaderStatus('unverified');
      setReaderCoverage(null);
      if (scheduleUnavailable) setReadOnlyBoard(true);
      setRows(current => current.map(row => ({ ...row, reason,
        ...(scheduleUnavailable ? { readOnly: true, scheduleVerified: false }
          : scope && (row.canAnalyze || row.awaitingQuote) ? { awaitingQuote: true } : {}),
        canAnalyze: false, quote: null, observedAt: null, pageActivityAt: null })));
    }
    if (recheck) holdQuotes('正在重新核對 Reader 盤口');
    try {
      const board = scope ? await loadNbaOpenBoards({ dates: scope.dates, loadBoard, previous: rowsRef.current }) : await loadNbaUpcomingBoard({
        selectedDate: target,
        manual: !followLatest || explicitDate.current || ['running', 'starting'].includes(jobRef.current?.status),
        loadReader: () => api('/api/nba/reader', { signal }),
        loadBoard,
      });
      if (signal?.aborted || revision !== requestRevision.current
        || (scope ? scope.dates.join(',') !== openScopeRef.current?.dates.join(',') : target !== dateRef.current)) return null;
      if (!scope && board.date !== target) {
        dateRef.current = board.date; setDate(board.date); onDateChange(board.date, explicitDate.current);
        setRows([]); setProgress(null); setSelected('');
      }
      if (scope) setNow(Date.now());
      setReaderStatus(board.readerStatus);
      setReadOnlyBoard(board.readOnly === true || board.scheduleStatus === 'unavailable');
      setReaderCoverage({ ...board.readerCoverage, boardDate: scope ? dateRef.current : board.date, readerUpdateRequired: board.readerUpdateRequired === true });
      setRows(current => board.rows.concat(scope ? board.previousRows || [] : []).map(row => {
        const previous = current.find(old => sameNbaAnalysisGame(row.game, old.game)
          && (!old.result || nbaAnalysisMatchesGame(row.game, old.result)));
        const newerSaved = row.result && (!previous?.result || Date.parse(row.result.generatedAt) > Date.parse(previous.result.generatedAt)
          || (row.result.generatedAt && row.result.generatedAt === previous.result.generatedAt
            && row.result.persistence?.persisted === true && previous.result.persistence?.persisted !== true));
        return previous && !newerSaved ? { ...row, result: previous.result, resultRunId: previous.resultRunId, jobState: previous.jobState, jobError: previous.jobError } : row;
      }));
      return board;
    } catch (cause) {
      if (!signal?.aborted && revision === requestRevision.current && target === dateRef.current) {
        setError(cause.message);
        holdQuotes('盤口更新失敗，已保留上次分析。請重新讀取最新盤口。', cause.code === 'NBA_SCHEDULE_UNAVAILABLE');
      }
      return null;
    }
    finally { if (revision === requestRevision.current) setLoading(false); }
  }
  useEffect(() => { if (trackBoard && !operation.current) void load(date); }, [trackBoard, date, datesKey, openScope?.revision]);
  // Quote reads stay live while model jobs run, so earlier league results do not
  // lose their current-price badge while another league is still analysing.
  useEffect(() => { if (!trackBoard) return; const timer = setInterval(() => { if (!operation.current) void load(dateRef.current); }, 30000); return () => clearInterval(timer); }, [trackBoard]);
  const staleDays = openDates ? (readerCoverage?.staleDays || []).filter(row => openDates.includes(row.date)) : [];
  for (const row of awaitingRows) {
    if (row.observedAt && !staleDays.some(day => day.date === row.game.taipeiDate))
      staleDays.push({ date: row.game.taipeiDate, observedAt: row.observedAt });
  }
  const diagnosticDay = staleDays[0]?.date || date;
  const diagnosticObserved = openDates ? staleDays[0]?.observedAt
    : readerStatus === 'stale' ? rowsRef.current[0]?.observedAt : null;
  // Bind a diagnostic to the exact expired capture. A new day or refreshed
  // board must clear the previous warning even before the next effect runs.
  const matchedDiagnostic = diagnosticObserved && readerDiagnostic?.boardDate === diagnosticDay
    && readerDiagnostic.observedAt === diagnosticObserved ? readerDiagnostic : null;
  const readerFailure = matchedDiagnostic?.failure;
  const sourceAt = matchedDiagnostic?.nbaSourceUpdatedAt || awaitingRows.find(row => row.game.taipeiDate === diagnosticDay
    && row.observedAt === diagnosticObserved && row.nbaSourceUpdatedAt === row.pageActivityAt)?.nbaSourceUpdatedAt;
  useEffect(() => {
    setReaderDiagnostic(null);
    if (!active || !diagnosticObserved) return;
    let cancelled = false;
    const read = async () => {
      try {
        const data = await api(`/api/nba/reader?date=${encodeURIComponent(diagnosticDay)}&diagnostic=1`, {}, 15000);
        if (!cancelled) setReaderDiagnostic(data);
      } catch { if (!cancelled) setReaderDiagnostic(null); }
    };
    void read(); const timer = setInterval(read, 30000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [active, diagnosticDay, diagnosticObserved]);
  useEffect(() => {
    // Mobile browsers pause timers and can restore an old page from the back/forward cache.
    // Coalesce focus + visibility events without suppressing a second real return.
    let pending = null;
    const resume = () => {
      if (document.visibilityState === 'hidden') { pending = null; return; }
      if (pending) return;
      if (validNbaJob(jobRef.current)) setReconnectRevision(value => value + 1);
      if (!active || operation.current) return;
      setNow(Date.now());
      const request = load(dateRef.current, { recheck: true });
      pending = request;
      void request.finally(() => { if (pending === request) pending = null; });
    };
    const restored = event => { if (event.persisted) resume(); };
    window.addEventListener('focus', resume); document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', restored); window.addEventListener('online', resume);
    return () => {
      window.removeEventListener('focus', resume); document.removeEventListener('visibilitychange', resume);
      window.removeEventListener('pageshow', restored); window.removeEventListener('online', resume);
    };
  }, [active]);
  useEffect(() => {
    if (!validNbaJob(job) || job.status === 'failed' && !reconnectRevision) return;
    if (job.status === 'completed' && openScopeRef.current && !openScopeRef.current.dates.includes(job.date)) return;
    let activePoll = true; let timer;
    const expected = job.runId || job.requestId;
    const current = () => activePoll && (jobRef.current?.runId || jobRef.current?.requestId) === expected;
    async function poll() {
      try {
        if (!job.runId) {
          const state = await api(`/api/analysis-jobs?requestId=${encodeURIComponent(job.requestId)}`);
          if (!current()) return;
          if (state.runId) { const next = { ...job, runId: state.runId, status: 'running' }; store(next); setJob(next); return; }
          if (state.status === 'failed') throw Object.assign(new Error(state.error || 'NBA 背景工作未送出'), { jobStatus: 'failed' });
        } else {
          const state = await api(`/api/analysis-jobs?runId=${encodeURIComponent(job.runId)}&league=NBA`);
          if (!current()) return;
          const batch = state.status === 'completed' ? state.result : state.progress;
          const finished = state.status === 'completed' || nbaBatchFinished(batch);
          const inScope = openScopeRef.current ? openScopeRef.current.dates.includes(job.date) : job.date === dateRef.current;
          const recheckBoard = finished && job.status !== 'completed' && inScope;
          if (batch && inScope) {
            let next;
            try {
              if (batch.runId && batch.runId !== job.runId) throw new Error('NBA 工作編號與分析結果不符');
              next = mergeNbaAnalysisResults({ ...batch, runId: job.runId }, rowsRef.current, job.date);
            } catch (cause) { throw Object.assign(cause, { jobStatus: 'failed' }); }
            if (recheckBoard) {
              // A line may have moved while the job ran. Until a new board
              // confirms it, the finished score belongs to its saved quote.
              const analyzed = new Map((batch.results || []).map(entry => [entry.task?.game?.id, entry.task?.game]));
              next = next.map(row => {
                const game = analyzed.get(row.game.id);
                if (!game || !sameNbaAnalysisGame(row.game, game)) return row;
                return openScopeRef.current ? nbaPendingRecheck(row)
                  : { ...row, canAnalyze: false, reason: '分析後盤口待核對' };
              });
            }
            setRows(next); rowsRef.current = next;
            setProgress(finished ? null : { summary: nbaCompletionSummary(batch) });
            onBatchProgress?.({ ...batch, runId: job.runId });
          }
          if (finished) {
            const next = { ...job, status: 'completed', outcome: summarizeNbaBatchOutcome(batch) };
            store(next); setJob(next);
            if (job.status !== 'completed' || !openScopeRef.current) setMessage(inScope ? nbaCompletionSummary(batch) : '');
            if (recheckBoard) void load(job.date, { followLatest: false });
            return;
          }
          if (['failed', 'cancelled'].includes(state.status)) throw new Error('NBA 背景工作未完成，可重新分析。');
        }
      } catch (cause) {
        if (!current()) return; setError(cause.message);
        if (cause.jobStatus === 'failed' || cause.status === 401 || job.runId && cause.status === 404 || cause.message.includes('未完成') || cause.message.includes('未送出') || job.runId && cause.message.includes('找不到') || cause.message.includes('登入')) {
          const next = { ...job, status: 'failed' }; store(next); setJob(next); setMessage('分析結果未通過核對，可重新分析。'); return;
        }
      }
      if (current()) timer = setTimeout(poll, 2500);
    }
    void poll(); return () => { activePoll = false; clearTimeout(timer); };
  }, [job?.runId, job?.requestId, job?.date, reconnectRevision, datesKey]);

  async function start(id = '', selectedGame = null) {
    if (operation.current || busy) return; operation.current = true; setStarting(true); setError(''); setProgress(null); setMessage('正在核對盤口…');
    const controller = new AbortController();
    readerWait.current = controller;
    try {
      prepareNbaNotification(notification.current);
      let board = await load(selectedGame?.taipeiDate || dateRef.current, { followLatest: !id, selectedGame, signal: controller.signal });
      if (controller.signal.aborted || !board) { setMessage(''); return; }
      if (board.readOnly === true || board.scheduleStatus === 'unavailable') {
        setMessage('NBA 賽程暫時無法核對，已保存分析僅供查閱。'); return;
      }
      if (board.readerUpdateRequired) { setMessage('來源行情尚未確認，請更新 Reader 後同步盤口。'); return; }
      let tasks = board.tasks.filter(task => !id || task.nbaQuery.id === id);
      // Manual single-game re-analysis (including from a ranking), or a repeat
      // slate analysis, must wait for a new source observation. Merely requesting
      // the latest DB row again can return exactly the same three-minute quote.
      const needsNewCapture = tasks.length > 0 && (Boolean(id)
        || board.rows.some(row => row.canAnalyze && row.result));
      if (needsNewCapture || !tasks.length && board.readerStatus === 'stale'
        && board.rows.some(row => (!id || row.game.sourceId === id) && nbaRowCanWaitForReader(row, Date.now()))) {
        setWaitingForReader(true);
        setMessage('正在等 Reader 新一批 NBA 盤口，最多 75 秒。收到後才會重新計算，不使用舊盤。');
        let result;
        try {
          result = await waitForNbaReader(board, id, { signal: controller.signal,
            read: (date, signal, remaining) => load(date, { followLatest: false, selectedGame,
              signal: AbortSignal.any([signal, AbortSignal.timeout(remaining)]) }) });
        } finally {
          setWaitingForReader(false);
        }
        if (controller.signal.aborted || board.date !== (selectedGame?.taipeiDate || dateRef.current)) { setMessage(''); return; }
        if (!result.tasks?.length) { setMessage(result.reason); return; }
        board = result.board;
        tasks = result.tasks;
      }
      if (!tasks.length) { setMessage(board.readerStatus === 'stale' && readerFailure ? '' : '目前無可分析盤口，請查看各場狀態。'); return; }
      const requestId = `nba-analysis-${crypto.randomUUID()}`;
      const handle = { requestId, date: board.date, status: 'starting', startedAt: new Date().toISOString() };
      // Invalidate any pending poll immediately, including a late batch result
      // received before this POST returns its independent run ID.
      if (nbaBatchLoaded) handle.supersedesBatchRunId = allRun.runId;
      jobRef.current = handle;
      if (!store(handle)) setMessage('此裝置無法保存工作編號，完成前請保持網站開啟。');
      let started;
      try { started = await api('/api/analysis-jobs', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': requestId }, body: JSON.stringify({ league: 'NBA', date: board.date, tasks }) }, 75000); }
      catch (cause) {
        if (backgroundStartWasDefinitivelyRejected(cause) || cause.jobStatus === 'failed') {
          const failed = { ...handle, status: 'failed' }; store(failed); setJob(failed); setError(cause.message); return;
        }
        setJob(handle); setError(`${cause.message}；正在查詢原工作，未重複送出。`); return;
      }
      const next = { ...handle, runId: started.runId || '', status: started.runId ? 'running' : 'starting' }; store(next); setJob(next);
      setRows(current => current.map(row => tasks.some(task => task.game.id === row.game.id) ? { ...row, jobState: 'queued', jobError: '' } : row));
      setMessage('分析中，結果會逐場顯示。');
    } catch (cause) { setMessage(''); setError(cause.message); }
    finally { readerWait.current = null; operation.current = false; setStarting(false); }
  }
  const changeDate = value => { if (!validDate(value)) return; readerWait.current?.abort(); explicitDate.current = true; onDateChange(value, true); dateRef.current = value; requestRevision.current += 1; setRows([]); setReaderCoverage(null); setProgress(null); setSelected(''); setDate(value); };
  async function analyze(id = '') {
    if (!openScope) return start(id);
    if (busy || operation.current) return;
    if (!id) {
      prepareNbaNotification(notification.current);
      setError(''); setMessage(''); setProgress(null);
      try { await openScope.analyze(); } catch (cause) { setError(cause.message); }
      return;
    }
    const row = rows.find(item => item.game.sourceId === id);
    if (!row || !nbaOpenRow(row, openDates)) { setMessage('所選盤口已失效，請讀取最新盤口。'); return; }
    await start(id, row.game);
    void load(dateRef.current, { preserveError: true });
  }
  async function refresh() {
    if (!openScope) return load();
    try { await openScope.refresh(); } catch (cause) { setError(cause.message); }
  }
  const betReminder = useMemo(() => buildNbaBetReminder(rows, openDates || date, now), [rows, date, openDates, now]);
  const openStatus = !openScope ? null : openScope.analyzing || running ? 'running'
    : openScope.loading || (!rows.length && loading) ? 'loading'
    : openScope.error || !rows.length && (error || readerCoverage?.errors?.length) ? 'error'
    : !rows.length && staleDays.length ? 'stale'
    : !rows.length ? 'empty'
    : !betReminder.analysisGameCount ? 'pending'
    : awaitingRows.length || rows.length > betReminder.analysisGameCount || readerCoverage?.status === 'PARTIAL'
      || rows.some(row => row.result?.marketAnalyses && Object.keys(openingMarketLabels).some(key =>
        row.quote?.[key] && row.result.marketAnalyses[key]?.status !== 'ready')) ? 'partial' : 'ready';
  const openingMarketCoverage = useMemo(() => nbaOpeningMarketCoverage(rows, date, job), [rows, date, job]);
  const coverage = readerCoverage?.boardDate === date ? readerCoverage : null;
  const readerUpdateRequired = coverage?.readerUpdateRequired === true;
  const missingQuoteRows = rows.filter(row => !row.quote && row.game.status === 'scheduled' && !row.game.completed
    && row.game.timeConfirmed === true && Date.parse(row.game.startTime) > now);
  const partialReader = coverage?.status === 'PARTIAL' || missingQuoteRows.length > 0;
  const fullOnly = coverage?.status === 'PARTIAL' && coverage.gameCount > 0
    && coverage.missingMarkets?.length === coverage.gameCount
    && coverage.missingMarkets.every(({ markets }) => markets.length === 2
      && markets.includes('firstHalfRunline') && markets.includes('firstHalfTotal'));
  useEffect(() => {
    onBoardStateChange?.({ date, readerStatus, analysisGameCount: betReminder.analysisGameCount, openingMarketCoverage,
      openStatus, openGameCount: rows.length });
  }, [date, readerStatus, betReminder.analysisGameCount, openingMarketCoverage, onBoardStateChange, openStatus, rows.length]);
  return <NbaBetRecordProviders date={date} openDates={ledgerDates} archiveDate={view === 'records' ? historyDate || date : null} active={active} candidates={betReminder.candidates} quotesCurrent={betReminder.quotesCurrent && !awaitingRows.length} analysisReady={!running} boardReady={Boolean(coverage) && !openScope?.analyzing && !openScope?.loading && !openScope?.error && !coverage.errors?.length} onHighScoreStatusChange={onHighScoreStatusChange}><div hidden={!active} aria-label="NBA 主站分析">
    <nav className="mainTabs"><button className={view === 'board' ? 'active' : ''} onClick={() => setView('board')}>{openScope ? '全部開盤' : '今日盤口'}</button><button className={view === 'results' ? 'active' : ''} onClick={() => setView('results')}>分析結果</button><button className={view === 'ranking' ? 'active' : ''} onClick={() => setView('ranking')}>影子排名</button><button className={view === 'records' ? 'active' : ''} onClick={() => setView('records')}>下注紀錄</button><button className={view === 'data' ? 'active' : ''} onClick={() => setView('data')}>賽程與球員</button><button className={view === 'validation' ? 'active' : ''} onClick={() => setView('validation')}>模型驗證</button></nav>
    {error && <div className="errorBox" role="alert">{error}{error.includes('登入') && <a href="/login?next=/?sport=NBA">重新登入</a>}<button className="mini" onClick={() => setError('')}>關閉</button></div>}
    {message && (!openScope || !message.startsWith('NBA 已處理') || !openScope.analyzing && rows.some(row => row.resultRunId === job?.runId && job?.runId))
      && <div className="noticeBox" role="status">{message}{message.startsWith('NBA 已處理') && <small>這是上次分析結果；目前盤口同步狀態請見下方。</small>}</div>}

    {!['data', 'validation', 'records'].includes(view) && <><section className="heroCard nbaHero"><div className="heroCopy"><h2>NBA 盤口分析</h2></div>
      <div className="heroControls">
        {!openScope && <label>台灣日期<input type="date" value={date} disabled={busy && !waitingForReader} onInput={event => changeDate(event.currentTarget.value)} onChange={event => changeDate(event.target.value)}/></label>}
        <button className="secondary" disabled={openScope?.loading || loading || starting} onClick={refresh}>{openScope?.loading || loading ? '讀取中…' : '讀取最新盤口'}</button>
        <button className="primary giant" disabled={busy || readOnlyBoard} onClick={() => analyze()}>{waitingForReader ? '等待新盤…' : starting ? '送出中…' : running || openScope?.analyzing ? '分析中…' : '分析全部 NBA'}</button>
        {waitingForReader && <button className="secondary" onClick={() => readerWait.current?.abort()}>取消等待</button>}
        <button className="secondary allLeagueAnalyzeButton" disabled={running || openScope?.busy || otherBusy || batchActive} onClick={() => { prepareNbaNotification(notification.current); onAnalyzeAll(); }}>一鍵分析全部聯盟</button>
        <details className="nbaMoreControls"><summary>單場分析與其他操作</summary><div className="heroControls">
        <label>選擇單場比賽<select value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}><option value="">請選擇一場</option>{rows.map(row => <option key={row.game.id} value={row.game.sourceId}>{name(row.game.away)} @ {name(row.game.home)}｜{localTime(row.game.startTime)}</option>)}</select></label>
        <button className="primary" disabled={busy || readOnlyBoard || !rows.some(row => row.game.sourceId === selected)} onClick={() => analyze(selected)}>只分析這一場</button>
        {!openScope && <button className="secondary" disabled={busy || loading} onClick={() => { explicitDate.current = false; onDateChange(dateRef.current, false); void load(); }}>跟隨最新盤日</button>}
        {!openScope && <button className="secondary" disabled={starting || !job} onClick={() => { setDate(job.date); setReconnectRevision(value => value + 1); }}>載入先前分析</button>}
        <a className="secondary readerDownload" href="/downloads/Tai888-Reader-v2.1.94-EPL-UCL.zip" download>下載 Reader v2.1.94</a>
        </div></details>
        <details className="nbaMoreControls"><summary>完成通知設定</summary><AnalysisNotificationControl ref={notification}/></details>
      </div><div className={`providerState ${!readOnlyBoard && readerStatus === 'fresh' && !partialReader ? 'ready' : 'missing'}`}><strong>{openStatus === 'loading' ? '正在搜尋 NBA 賽前盤口' : readOnlyBoard ? '已保存分析｜賽程暫時無法核對' : readerStatus === 'fresh' ? partialReader ? '已同步部分盤口｜缺漏待查' : '盤口已同步' : readerUpdateRequired ? '盤口待確認，請更新 Reader' : readerStatus === 'stale' ? '盤口已過期，請同步 Reader' : '盤口待同步'}</strong></div>
      {(!openScope || batchActive) && <AllLeagueProgress run={allRun} betStatuses={allLeagueBetStatuses} onSelectSoccer={onSelectSoccer}/>}
    </section>
      {openScope?.error && <div className="errorBox" role="alert">{openScope.error}</div>}
      {coverage?.errors?.map(reason => <div key={reason} className="noticeBox" role="status">{reason}</div>)}
      {readerStatus === 'fresh' && partialReader && <div className="noticeBox" role="status" aria-label="NBA 盤口缺漏" style={{ color: '#ffe5ac', background: '#30281a', borderColor: '#856729' }}>
        {fullOnly ? <>
          <strong>已收到 {coverage.gameCount} 場全場盤｜上半讓分 0/{coverage.gameCount}、上半大小 0/{coverage.gameCount}</strong>
          <p>若台盤已顯示上半報價，請在讀盤電腦重新整理 NBA 標準盤，按 Reader「立即同步一次」，再回來按「讀取最新盤口」。</p>
        </> : <strong>已收到的盤口可查看與分析，以下缺漏仍待查</strong>}
        {missingQuoteRows.length > 0 && <p>{missingQuoteRows.map(row => `${name(row.game.away)}／${name(row.game.home)}`).join('、')}：未配對到目前盤口。</p>}
        {coverage?.missingMarkets?.map(gap => <p key={`${gap.boardDate}:${gap.awayCode}:${gap.homeCode}:${gap.boardTime}`}>{gap.boardDate && `${gap.boardDate.slice(5)} ${gap.boardTime}｜`}{NBA_TEAM_LABELS[gap.awayCode] || gap.awayCode}／{NBA_TEAM_LABELS[gap.homeCode] || gap.homeCode}：未收到{gap.markets.map(key => openingMarketLabels[key]).join('、')}。</p>)}
        <p>缺資料不代表莊家未開盤。Reader 診斷與原始盤面會自動回傳。</p><a href="/reader-diagnostics">查看自動診斷</a>
      </div>}
      {readerUpdateRequired && <p className="noticeBox" role="status">舊版 Reader 無法確認最新來源行情。請在讀盤電腦使用「下載 Reader v2.1.94」更新後，重新整理 Tai888 的 NBA 盤面並同步。</p>}
      {(staleDays.length > 0 || !openScope && readerStatus === 'stale' && !readerUpdateRequired) &&
        <div className={readerFailure ? 'errorBox' : 'noticeBox'} role={readerFailure ? 'alert' : 'status'}
          aria-label="NBA 盤口已過期" style={readerFailure ? undefined : { color: '#ffe5ac', background: '#30281a', borderColor: '#856729' }}>
          {staleDays.map(day => <p key={day.date}>{day.date.slice(5).replace('-', '/')} 的盤口已過期｜最後讀盤 {localTime(day.observedAt)}（台灣）</p>)}
          {!openScope && <p>最後收到 NBA 盤口 {localTime(rows[0]?.observedAt)}（台灣）</p>}
          {sourceAt && <p>原盤最後更新 {localTime(sourceAt)}（台灣）。Reader 再次掃描不會延長原盤的 3 分鐘有效期。</p>}
          {readerFailure && <strong>最近 NBA 同步失敗｜{localTime(readerFailure.at)}（台灣）</strong>}
          <p>過期盤口暫不評分。{readerFailure?.message || '在 Tai888 美籃標準盤開啟 Reader，按「修復讀取」。'}</p>
          <a href="/reader-diagnostics">查看同步診斷紀錄</a>
          {readerFailure && <p><a href="/downloads/Tai888-Reader-v2.1.94-EPL-UCL.zip" download>在讀盤電腦下載 Reader v2.1.94</a></p>}
        </div>}
      {progress && running && <div className="progressBox" role="status">{progress.summary}</div>}
      {view === 'ranking' && <NbaShadowRanking rows={displayRows} date={openDates || date} now={now} onAnalyze={analyze} busy={busy} readOnly={readOnlyBoard}/>}
      {view === 'ranking' && <NbaPointsComparison date={date} />}
      {(view === 'ranking' || view === 'records' ? [] : view === 'results' ? displayRows.filter(row => row.result || row.jobState) : displayRows).map(row => <NbaGameCard key={row.game.id} row={row} now={now} onAnalyze={analyze} busy={busy}/>)}
      {!displayRows.length && <section className="emptyBoard"><div>🏀</div><h2>{openScope?.loading || loading ? '讀取 NBA 賽程與盤口中…' : error || openScope?.error ? 'NBA 賽程核對失敗，請更新盤口重試' : staleDays.length ? '等待 Reader 更新 NBA 盤口' : openScope ? '目前尚未讀到可核對的 NBA 賽前盤口' : '此日期沒有 NBA 賽事'}</h2></section>}
    </>}
    {view === 'records' && <><div className="nbaRecordDate"><label>紀錄日期（台灣）<input type="date" value={openScope ? historyDate || date : date} disabled={busy} onChange={event => openScope ? setHistoryDate(event.target.value) : changeDate(event.target.value)}/></label></div><NbaBetRecords/></>}
    {view === 'data' && <NbaDataWorkspace/>}
    {view === 'validation' && <NbaForwardValidationPanel/>}
  </div></NbaBetRecordProviders>;
}
