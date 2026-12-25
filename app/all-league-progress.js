'use client';
import { analysisLeagueIdsForRun } from '../lib/analysis-leagues.js';
import { allLeagueAnalysisProgress, allLeagueLivePhase, allLeagueAnalysisOutcomeText, allLeagueStatusLabel, allLeagueStateForDisplay } from '../lib/all-league-analysis-v117.js';
import LeagueBetBadge from './league-bet-badge.js';
import { isSoccerAnalysisLeague } from '../lib/analysis-leagues.js';
import { nhlAnalysisResultHref } from '../lib/nhl/analysis-link.js';
import { soccerAnalysisResultHref } from '../lib/soccer/analysis-link.js';

export default function AllLeagueProgress({ run, betStatuses = {}, onSelectSoccer }) {
  if (!run) return null;
  const progress = allLeagueAnalysisProgress(run);
  return <div className="allLeagueState" aria-live="polite">
    <div><strong>全部聯盟工作｜已結束 {progress.terminal}/{progress.total}</strong><span>{allLeagueAnalysisOutcomeText(progress)}</span>
      <span>{['preparing', 'running'].includes(run.state) ? allLeagueLivePhase(progress) : '保存的工作結果'}｜不代表 Reader 即時狀態</span></div>
    <div className="allLeaguePills">{analysisLeagueIdsForRun(run).map(id => {
      const row = allLeagueStateForDisplay(run.leagues[id]);
      return <span key={id} className={`batch-${row.status}`} title={row.message || ''}>{id} {row.boardDate || '—'}｜{allLeagueStatusLabel(row.status, row)}<LeagueBetBadge summary={betStatuses[id]?.date === row.boardDate ? betStatuses[id] : null}/>{id === 'NHL' && row.boardDate && <a href={nhlAnalysisResultHref(row.boardDate, run.runId || '')}>查看 NHL</a>}{isSoccerAnalysisLeague(id) && row.boardDate && <a href={soccerAnalysisResultHref(id, row.boardDate, run.runId || '')} onClick={event => { if (!onSelectSoccer || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; event.preventDefault(); onSelectSoccer(id, { date: row.boardDate, runId: run.runId || '' }); }}>查看{id === 'EPL' ? '英超' : '歐冠'}</a>}</span>;
    })}</div>
    {analysisLeagueIdsForRun(run).map(id => [id, allLeagueStateForDisplay(run.leagues[id])]).filter(([, row]) => row.message && ['failed', 'partial', 'no_open_markets', 'waiting_reader', 'insufficient_data'].includes(row.status)).map(([id, row]) => <small key={id}>{id}：{row.message}</small>)}
  </div>;
}
