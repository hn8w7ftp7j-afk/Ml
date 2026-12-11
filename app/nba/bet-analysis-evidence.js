import { useEffect, useMemo, useRef, useState } from 'react';
import { loadNbaGivingReferences } from '../../lib/nba/bet-reference-client.js';
import { nbaGivingScoreReport, nbaGivingReferenceReport, nbaRecordedAnalysis } from '../../lib/nba/bet-score-breakdown.js';

const captureTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
});

export function NbaBetAnalysisEvidence({ bet, compact = false }) {
  const saved = nbaRecordedAnalysis(bet);
  if (!saved) return <small className="nbaBetEvidence">登記時分析未核對</small>;
  const when = Date.parse(saved.capturedAt);
  return <>
    <small className="nbaBetEvidence">登記時 S {saved.score ?? '—'}｜W {saved.weighted}｜R {saved.robust}</small>
    {!compact && <small className="nbaBetEvidence">模型 {saved.model || '—'}｜網站版本 {saved.engine || '—'}
      {Number.isFinite(when) && `｜分析保存於 ${captureTime.format(when)}（台灣）`}</small>}
  </>;
}

function ReportRow({ label, row }) {
  return <tr><th scope="row">{label}</th><td>{row.games}</td><td>{row.bets}</td><td>{row.settled}</td>
    <td>{row.winRate == null ? '—' : `${(row.winRate * 100).toFixed(2)}%`}</td></tr>;
}

function ScoreTable({ report: { rows, total }, reference = false }) {
  return <table aria-label={reference ? 'NBA 全場讓分隊舊紀錄參考分數' : 'NBA 全場讓分隊各 S 分數績效'}>
    <thead><tr>{[reference ? '參考 S' : 'S 分數', '場數', '注數', '已結算', '有效勝率'].map(title => <th key={title} scope="col">{title}</th>)}</tr></thead>
    <tbody>{rows.map(row => <ReportRow key={row.label} label={row.label} row={row}/>)}</tbody>
    <tfoot><ReportRow label="合計" row={total}/></tfoot>
  </table>;
}

function LegacyScoreReferences({ bets }) {
  const [result, setResult] = useState(null);
  const pending = useRef(null);
  useEffect(() => () => pending.current?.abort(), []);
  // Settlement changes must update the results even when the same immutable
  // records and their original pre-registration analyses remain in scope.
  const current = useMemo(() => {
    if (!result || result.loading || result.failed) return result;
    try { return { report: nbaGivingReferenceReport(bets, result.references) }; }
    catch { return { failed: true }; }
  }, [bets, result]);

  async function load() {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setResult({ loading: true });
    try {
      const references = await loadNbaGivingReferences(bets, { signal: controller.signal });
      if (!controller.signal.aborted) setResult({ references });
    } catch {
      if (!controller.signal.aborted) setResult({ failed: true });
    } finally {
      pending.current = null;
    }
  }

  return <section className="nbaLegacyScores" aria-label="舊紀錄同盤參考">
    <h4>舊紀錄｜登記前最後一次同盤分析（參考）</h4>
    <p>核對登記前最後一筆賽前分析的隊伍、方向、盤口和水位，無法證明是當時看到的分數。參考分數不計入上方 S 分組。</p>
    <button type="button" className="mini secondary" disabled={current?.loading} aria-expanded={!!current?.report}
      onClick={current?.report ? () => setResult(null) : load}>
      {current?.loading ? '核對中…' : current?.failed ? '重新查詢' : current?.report ? '收起參考結果' : `查詢舊紀錄（${bets.length} 注）`}
    </button>
    {current?.failed && <p role="alert">未能完整核對舊紀錄，請重試。上方登記紀錄不受影響。</p>}
    {current?.report && <>
      <p role="status">有參考 S {current.report.scoredBets} 注｜同盤未評分 {current.report.unscored} 注｜無法核對同盤 {current.report.unmatched} 注</p>
      <ScoreTable report={current.report} reference/>
    </>}
  </section>;
}

export function NbaGivingScoreBreakdown({ bets, scope, inline = false }) {
  const report = useMemo(() => nbaGivingScoreReport(bets), [bets]);
  const { total, rows, scoredBets, legacyBets } = report;
  // Keep references on identical periodic reads. A changed filter, cancelled
  // ticket or new ID remounts the lookup and aborts the previous request.
  const referenceKey = useMemo(() => JSON.stringify([scope, legacyBets.map(bet => bet.id)]), [scope, legacyBets]);
  const Container = inline ? 'div' : 'details';
  const Heading = inline ? 'h4' : 'summary';
  return <Container className="nbaGivingScores">
    <Heading>NBA 全場讓分隊｜各 S 分數勝率
      <small>{total.games} 場・{total.bets} 注，其中 {scoredBets} 注有可核對的 S 分數</small>
    </Heading>
    {rows.length ? <>
      <ScoreTable report={report}/>
      <p>依台灣登記日統計，已取消不計。同場多注只算一場，合計另按場次去重。勝率按結算本金加權，部分輸贏按比例計算，走盤部分不計。</p>
      {scoredBets < total.bets && <p>「未評分」代表登記時沒有 S。「未核對」代表未保存分析或無法核對原盤。兩者都保留在合計。</p>}
      {legacyBets.length > 0 && <LegacyScoreReferences key={referenceKey} bets={legacyBets}/>}
    </> : <p>這段期間沒有 NBA 全場讓分隊的有效紀錄。</p>}
  </Container>;
}
