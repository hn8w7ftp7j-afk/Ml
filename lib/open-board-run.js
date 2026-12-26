import { isSoccerAnalysisLeague } from './analysis-leagues.js';
import { LEAGUE_IDS } from './leagues.js';
import { openBoardScopes, selectOpenTasks, openJobRequest, packOpenJobs, openMapLimit } from './open-board-plan.js';
import { nbaRowCanWaitForReader, waitForNbaReader } from './nba/reader-analysis-wait.js';
import { nbaDayPastTipoff } from './nba/analysis-ui-policy.js';

const describe = x => x.league + ' ' + x.date.slice(5).replace('-', '/');
const reason = e => String(e?.message || e).slice(0, 240);
async function loadBatch({league, date}, {request, prepareBaseball, notify}, selected) {
  if (league === 'NBA') {
    const read = (day, signal, timeout=60000) => request('/api/nba/analysis-board?date=' + day, {signal}, timeout);
    const board = await read(date);
    if (board.readOnly || board.scheduleStatus === 'unavailable') throw Error('賽程暫時無法核對');
    if (nbaDayPastTipoff(board, date)) return {league, date, tasks:[]};
    if (board.readerUpdateRequired) throw Error('請先更新 Reader');
    const stale = board.readerStatus === 'stale' && board.rows?.some(row => nbaRowCanWaitForReader(row, Date.now()));
    if (stale || (board.tasks?.length && board.rows?.some(row => row.canAnalyze && row.result))) {
      notify(describe({league,date}) + ' 正在等 Reader 下一次讀盤');
      const update = await waitForNbaReader(board, '', {signal:new AbortController().signal, read});
      if (!update.tasks) throw Error(update.reason || '未收到新盤口');
      return {...update.board, tasks:update.tasks};
    }
    return board;
  }
  if (isSoccerAnalysisLeague(league)) {
    const query = new URLSearchParams({league, date, openOnly:'1'});
    return request('/api/soccer/analysis-tasks?' + query, {}, 60000);
  }
  return prepareBaseball(league, date, () => notify(describe({league,date}) + ' 等待最新盤口'), selected?.gamePk);
}

export async function launchOpenBoards(inventory, requested, selected, deps) {
  const {notify, startJob, remember, issue} = deps;
  const scopes = openBoardScopes(inventory, requested).filter(s => !selected ||
    (s.league === selected.league && s.date === selected.date));
  for (const id of requested) if (inventory.errors?.[id]) issue(inventory.errors[id]);
  const batches = await openMapLimit(scopes, 4, async scope => {
    try {
      const batch = await loadBatch(scope, deps, selected);
      const tasks = selectOpenTasks(batch, scope).filter(t => !selected || Number(t.game.gamePk) === Number(selected.gamePk));
      if (batch.tasks.length > tasks.length && !selected) issue(describe(scope) + ' 部分場次已開賽或身分待核對');
      if (batch.readerStatus && !['fresh','empty','missing'].includes(batch.readerStatus) && !tasks.length)
        issue(describe(scope) + ' 無即時 Reader 盤口');
      return {...scope,tasks};
    } catch (e) { issue(describe(scope) + ' ' + reason(e)); return null; }
  });
  const jobs = [];
  // Recheck the clock after all preflights, including a possible Reader wait.
  const live = batches.filter(Boolean).map(b => ({...b,tasks:b.tasks.filter(t => Date.parse(t.game.gameDate) > Date.now())}));
  const seen = new Set(), conflicts = new Set();
  for (const batch of live) for (const task of batch.tasks) {
    const key = batch.league + ':' + task.game.gamePk;
    if (seen.has(key)) conflicts.add(key);
    seen.add(key);
  }
  if (conflicts.size) {
    for (const batch of live) batch.tasks = batch.tasks.filter(task => !conflicts.has(batch.league + ':' + task.game.gamePk));
    issue('同一場比賽出現在不同日期，已排除並等待核對');
  }
  const rounds = packOpenJobs(live);
  if (selected && !rounds.length) issue('這場目前沒有可核對的賽前盤口，未分析其他場次');
  if (rounds.length) notify('正在送出 ' + live.reduce((n,b)=>n+b.tasks.length,0) + ' 場賽前分析');
  await openMapLimit(rounds, 2, async round => {
    try {
      const state = await startJob(openJobRequest(round));
      if (!state?.runId) throw Error('尚未收到背景工作編號');
      const job = {runId:state.runId, scopes:round.map(({league,date,tasks}) => ({league,date,count:tasks.length}))};
      jobs.push(job);
      remember(job);
    } catch (e) { issue(round.map(describe).join('、') + ' ' + reason(e)); }
  });
  return jobs;
}

export async function readOpenJob(job, {request, onBaseball, issue}) {
  const path = '/api/analysis-jobs?runId=' + encodeURIComponent(job.runId);
  const state = await request(path + '&summary=1',{},30000);
  if (state.runId !== job.runId) throw Error('分析工作編號不符');
  if (['failed','cancelled','canceled','expired'].includes(state.status)) {
    issue(job.scopes.map(describe).join('、') + ' 背景工作未完成');
    return [];
  }
  if (state.status !== 'completed') return null;
  const batches = state.result?.batches || [state.result];
  return Promise.all(job.scopes.map(async scope => {
    const {league,date,count} = scope;
    const result = batches.find(x => x?.league === league && x.date === date);
    if (Number(result?.total) !== count || result.results?.length !== count)
      throw Error(describe(scope) + ' 回傳結果不完整');
    if (LEAGUE_IDS.includes(league)) {
      const full = await request(path + '&league=' + league,{},45000);
      if (full.runId !== job.runId || full.status !== 'completed' || full.result?.league !== league
        || full.result.date !== date || Number(full.result.total) !== count) throw Error('棒球結果與盤日不符');
      onBaseball(job.runId, full.result);
    }
    const saved = r => (league !== 'NBA' && !isSoccerAnalysisLeague(league)) || r.saved === true;
    if (league === 'NBA') {
      const expired = result.results.filter(r => !r.ok && ['NBA_ANALYSIS_QUOTE_EXPIRED','NBA_ANALYSIS_EXPIRED_DURING_REQUEST'].includes(r.code)).length;
      if (expired) issue(describe(scope) + ' 有 ' + expired + ' 場原盤過期或已開賽，未使用舊盤評分。請確認 Reader 最新同步。');
      const reference = result.results.filter(r => r.ok && r.analysisStatus === 'reference').length;
      if (reference) issue(describe(scope) + ' 有 ' + reference + ' 場僅供參考，未列入已保存分析。');
    }
    if (result.results.some(r => r.ok && !saved(r) && !(league === 'NBA' && r.analysisStatus === 'reference')))
      issue(describe(scope) + ' 部分研究結果尚未確認保存');
    const done = result.results.filter(r => r.ok && !r.blocked && saved(r)).length;
    return {...scope, done};
  }));
}
