'use client';
import { useState } from 'react';
import { NbaBetRecordButton, useNbaBetLedger } from './bet-records.js';
import { buildNbaShadowRanking, buildNbaPreviousRanking, buildNbaShadowOrder, isNbaObservationOnly, NBA_RANK_MARKETS } from '../../lib/nba/shadow-ranking.js';
import { NBA_TEAM_LABELS, nbaCupFinalLabel } from '../../lib/nba/labels.js';
import { resolveNbaReaderTeam } from '../../lib/nba/reader-teams.js';
import { isNbaOpeningModelVersion } from '../../lib/nba/analysis-job-display.js';
const name = team => NBA_TEAM_LABELS[team?.abbreviation] || team?.name || '球隊待核對';
const num = (value, digits = 2) => Number.isFinite(value) ? value.toFixed(digits) : '—';
const pct = value => Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : '—';
const time = value => new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value));

const captureClock = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const clock = value => Number.isFinite(Date.parse(value)) ? captureClock.format(new Date(value)) : '未確認';
const originalRead = value => Number.isFinite(Date.parse(value)) ? time(value) + '（台灣）' : '時間未確認';
const totalLabels = { fullTotal: '全場大小（兩隊合計）', firstHalfTotal: '上半大小（兩隊合計）' };
function sourceClock(row) {
  // Older readers counted a successful DOM rescan as page activity. It is
  // not evidence that the site itself has refreshed its prices.
  const label = { DOCUMENT_LOAD: '原盤載入', NBA_MARKET_CHANGE: 'NBA 盤面變動', NBA_QUOTE_RENDER: 'NBA 報價重繪' }[row.nbaSourceUpdateKind];
  const lag = Date.parse(row.observedAt) - Date.parse(row.nbaSourceUpdatedAt);
  if (!label || !Number.isFinite(lag) || row.nbaSourceUpdatedAt !== row.pageActivityAt) return '來源行情時間未確認';
  const seconds = Math.round(Math.abs(lag) / 1000);
  return `${label} ${clock(row.nbaSourceUpdatedAt)}${seconds ? `（掃描${lag > 0 ? '前' : '後'} ${seconds} 秒）` : ''}`;
}
// History is indexed by the time printed on the Reader board, which can
// differ from the scheduled tip-off time. Never substitute the game time.
function quoteHistory(row, date) {
  const board = row?.quote;
  if (board?.league !== 'NBA' || board.boardDate !== date || row.game.taipeiDate !== date
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(board.boardTime)
    || !board.away?.id || board.away.id !== row.game.away?.id || !board.home?.id || board.home.id !== row.game.home?.id
    || resolveNbaReaderTeam(board.awayCode)?.id !== board.away.id
    || resolveNbaReaderTeam(board.homeCode)?.id !== board.home.id) return null;
  const key = encodeURIComponent([board.boardTime, board.awayCode, board.homeCode].join('|'));
  return `/market-line-history?league=NBA&from=${date}&through=${date}&gameKey=${key}`;
}
function readerMarketText(row, entry, now) {
  const game = row?.game, board = row?.quote;
  if (row?.readerUpdateRequired) return '目前 Reader｜來源行情未確認，請更新 Reader';
  if (row?.awaitingQuote && !board && !row.readOnly && row.scheduleVerified !== false) {
    const expired = [row.observedAt, row.pageActivityAt].some(at => now - Date.parse(at) > 180000);
    return expired ? '目前 Reader｜盤口已過期，等待新盤' : '目前 Reader｜等待核對新盤';
  }
  if (row?.readOnly || row?.scheduleVerified === false || game?.status !== 'scheduled' || game.completed
    || !game.timeConfirmed || !(Date.parse(game.startTime) > now) || !board || board.league !== 'NBA'
    || board.boardDate !== row.result.date || board.home?.id !== game.home?.id || board.away?.id !== game.away?.id)
    return '目前 Reader｜本場盤口尚未核對';
  const fresh = at => Date.parse(at) <= now && now - Date.parse(at) < 180000;
  if (row.awaitingQuote || !fresh(row.observedAt) || !fresh(row.pageActivityAt)) return '目前 Reader｜盤口待更新';
  if (board.marketStatus === 'locked' && board.availabilityEvidence === 'EXPLICIT_SOURCE_LOCK') return '目前 Reader｜來源已鎖盤';
  const quote = board[entry.marketKey];
  if (!quote) return '目前 Reader｜尚未讀到此市場盤口';
  const water = quote[`${entry.side}Water`];
  if (!row.canAnalyze || board.marketStatus !== 'open' || !quote.line || !Number.isFinite(water)
    || (board.marketStates && board.marketStates[entry.marketKey] !== 'AVAILABLE')) return '目前 Reader｜此市場尚未核對';
  if (entry.marketKey.endsWith('Total')) return `目前 Reader｜${entry.side === 'over' ? '大分' : '小分'} ${quote.line}｜水位 ${num(water, 3)}`;
  if (!['home','away'].includes(quote.lineSide)) return '目前 Reader｜讓分方尚未核對';
  const side = entry.side === quote.lineSide ? '讓方' : `${name(game[entry.side])}受讓`;
  return `目前 Reader｜${name(game[quote.lineSide])}讓 ${quote.line}｜${side}水位 ${num(water, 3)}`;
}

export default function NbaShadowRanking({ rows, date, now, onAnalyze, busy, readOnly = false }) {
  const [view, setView] = useState('ranking');
  const [filter, setFilter] = useState('all');
  const ledger = useNbaBetLedger();
  // Keep the game and original analysis in the ledger and history while
  // polling. A saved price must never re-enter the live ranking on its own.
  const displayRows = rows.map(row => readOnly ? { ...row, readOnly: true }
    : row.awaitingQuote ? { ...row, canAnalyze: false } : row);
  const liveRows = displayRows.filter(row => !row.awaitingQuote);
  const waitingGames = displayRows.length - liveRows.length;
  const ranking = buildNbaShadowRanking(liveRows, date, now, filter);
  const previous = buildNbaPreviousRanking(displayRows, date, now, filter);
  const hasOpening = rows.some(row => isNbaOpeningModelVersion(row.result?.modelVersion));
  const groups = buildNbaShadowOrder(ranking.entries);
  const previousGroups = buildNbaShadowOrder(previous.entries);
  const previousDirections = view === 'order' ? previousGroups.reduce((count, group) => count + group.entries.length, 0) : previous.entries.length;
  const previousGames = view === 'order' ? previousGroups.length : previous.gameCount;
  const visibleDirections = view === 'order' ? groups.reduce((count, group) => count + group.entries.length, 0) : ranking.entries.length;
  const scoredDirections = ranking.entries.filter(entry => entry.score != null).length;
  const unverified = row => row.readOnly === true || row.scheduleVerified === false;
  const hasReadOnlyRows = readOnly || rows.some(unverified);
  const changedOnly = !waitingGames && !hasReadOnlyRows && ranking.currentGames === 0 && ranking.outdatedGames > 0 && previousDirections > 0;
  const entryReadOnly = entry => readOnly || rows.some(row => row.game.id === entry.game.id && unverified(row));
  const shownEntries = view === 'order'
    ? [...groups, ...previousGroups].flatMap(group => group.entries)
    : [...ranking.entries, ...previous.entries];
  const shown = new Set(shownEntries.map(entry => entry.stableKey));
  const upcoming = new Map(displayRows.filter(({game}) => game.league === 'NBA' && !game.completed
    && (!game.status || game.status === 'scheduled') && Date.parse(game.startTime) > now).map(row => [row.game.id, row]));
  // A recorded direction can lose its score or its market after a refresh.
  // Its original ticket stays visible separately from qualified model entries.
  const gameDate = game => Array.isArray(date) ? game?.taipeiDate : date;
  const savedOnly = ledger.records.filter(record => record.date === gameDate(upcoming.get(record.gameId)?.game) && record.status !== 'CANCELLED'
    && (filter === 'all' || record.marketKey === filter) && upcoming.has(record.gameId)
    && !shown.has(`${record.gameId}:${record.marketKey}:${record.side}`));
  const pendingOnly = [...(ledger.attempts?.values() ?? [])].filter(attempt => attempt.date === gameDate(upcoming.get(attempt.gameId)?.game)
    && (filter === 'all' || attempt.marketKey === filter) && upcoming.has(attempt.gameId)
    && !shown.has(`${attempt.gameId}:${attempt.marketKey}:${attempt.side}`)
    && !ledger.records.some(row => row.date === attempt.date && row.gameId === attempt.gameId
      && row.marketKey === attempt.marketKey && row.side === attempt.side));
  const renderEntry = (entry, index) => {
    const locked = entryReadOnly(entry);
    const row = displayRows.find(item => item.game.id === entry.game.id);
    const cup = nbaCupFinalLabel(entry.game);
    const history = !locked && quoteHistory(row, gameDate(entry.game));
    return <div className="rankRow nbaRankRow" key={entry.stableKey} data-nba-rank-key={entry.stableKey}>
      <b>{entry.previousAnalysis ? null : view === 'order' ? entry.betOrderIndex : entry.score == null ? null : index + 1}</b>
      <strong className={`rankScore nbaRankScore ${entry.previousAnalysis || entry.observationOnly ? 'researchOnlyScore' : entry.score >= 8.5 ? 'strongest' : ''}`}
        style={entry.previousAnalysis ? { color: '#a6bbcd' } : undefined} title={entry.previousAnalysis ? '原盤 S 分數' : '固定 S 分數'}>
        {entry.score == null ? '—' : entry.score.toFixed(1)}<small>{entry.previousAnalysis ? '歷史 S' : 'S 分數'}</small>
      </strong>
      <div><span>{name(entry.game.away)}（客）@ {name(entry.game.home)}（主）</span>
        {entry.previousAnalysis && <div className="warningLine">歷史盤｜不列入即時候選</div>}
        <div className="scorePick">{entry.previousAnalysis ? '上次分析｜' : '分析盤口｜'}{totalLabels[entry.marketKey] || entry.market}｜{entry.side === 'home' || entry.side === 'away' ? `${name(entry.game[entry.side])} ${entry.role}` : entry.role}｜{entry.line}</div>
        {entry.previousAnalysis && <div className="scoreMeta">原讀盤 {originalRead(entry.observedAt)}</div>}
        {entry.favoriteReview && <div className="scoreMeta">{entry.favoriteReview.label}</div>}
        {entry.observationOnly && <strong className="warningLine">觀察中｜不列入候選或提醒</strong>}
        <div className="scoreMeta">W {num(entry.expectedNet)}%｜R {entry.robustExpectedNet == null ? '—' : `${num(entry.robustExpectedNet)}%`}</div>
        {entry.score == null && <div className="scoreMeta">{entry.scoreUnavailableReason}</div>}
        <div className="scoreMeta">估計勝率 {pct(entry.winProbability)}｜水位 {num(entry.water, 3)}</div>
        {entry.previousAnalysis && <div className="scoreMeta">{readerMarketText(row, entry, now)}</div>}
        {!entry.previousAnalysis && <><div className="scoreMeta">Reader 讀盤 {clock(row.observedAt)}（台灣）</div>
          <div className="scoreMeta">{sourceClock(row)}</div></>}
        <small>開賽 {time(entry.game.startTime)}（台灣）{cup && `｜${cup}`}</small>
        {history && <div className="scoreMeta"><a href={history} target="_blank" rel="noopener noreferrer">查看本場盤口變動</a></div>}
        <details className="rankingDetails"><summary>估計明細</summary><p>分析用盤口 {clock(row.result.source?.quoteObservedAt || row.result.observedAt)}（台灣）｜走水 {pct(entry.pushProbability)}｜誤差樣本 {entry.samples ?? '—'} 筆。W／R 為每 100 元含退水淨額。</p>
          <p>讀盤時間為 Reader 掃描時間。原盤時間記錄 NBA 頁面最近一次載入、報價重繪或變動，個別盤口可能維持原價。實際盤口或水位不同時，這筆評分不適用。</p>
        </details>
        {locked && <NbaBetRecordButton readOnly entry={entry}/>}
      </div>{!locked && <div className="rankActionStack">
        <NbaBetRecordButton allowNew={!entry.previousAnalysis || entry.canRecordPrevious} entry={{ ...entry, awaitingQuote: row.awaitingQuote === true, away: name(entry.game.away), home: name(entry.game.home) }}/>
        {!row.awaitingQuote && <button className="mini secondary" disabled={busy} onClick={() => onAnalyze(entry.game.sourceId)}>重新分析</button>}
      </div>}
    </div>;
  };
  return <section className="panel nbaShadowRanking" aria-label="NBA 影子排名">
    <div className="rankingViewTabs" aria-label="影子排名檢視"><button className={view === 'ranking' ? 'active' : ''} onClick={() => setView('ranking')}>全部方向</button><button className={view === 'order' ? 'active' : ''} onClick={() => setView('order')}>候選順序</button></div>
    <div className="panelHead"><h2>{view === 'order' ? hasOpening ? '候選順序｜通過門檻・W/R 為正' : '候選順序｜7.0 分以上・W/R 為正' : '全部方向'}</h2><span className="state shadow">模型估計</span></div>
    {hasReadOnlyRows && <p className="noticeBox" role="status">賽程待核對的賽事僅供查閱已保存分析，不代表目前盤口；暫不開放新增下注紀錄或重新分析。</p>}
    {view === 'ranking' && (filter === 'all' || filter === 'firstHalfTotal') && <p className="muted">上半場大分觀察中。仍顯示評分，也可手動紀錄實際下注，暫不列入候選順序與高分提醒。</p>}
    {(filter === 'all' || filter === 'fullRunline') && ranking.entries.some(entry => entry.favoriteReview) &&
      <p className="muted">全場讓分另核對主客場和休息差。觀察盤保留原分數，不列入候選或提醒，也不改選受讓。</p>}
    {hasOpening && <p className="muted">開季跨季模型：S ≥ 7.2、W &gt; 0、R &gt; 0 才列入候選順序。各市場須通過對應驗證才產生評分。</p>}
    <div className="rankingViewTabs" aria-label="NBA 排名盤口篩選">
      {[['all', '全部方向'], ...NBA_RANK_MARKETS].map(([key, label]) => <button key={key} className={filter === key ? 'active' : ''} aria-pressed={filter === key} onClick={() => setFilter(key)}>{label}</button>)}
    </div>
    {!changedOnly && (!waitingGames || liveRows.length > 0) && <p className="rankingMeta">{Array.isArray(date) ? '全部開盤' : date}｜{waitingGames ? `即時分析 ${ranking.currentGames} 場` : `${ranking.currentGames} 場分析`}｜{visibleDirections} 個方向｜{view === 'order' ? '依開賽時間｜非推薦' : scoredDirections === visibleDirections ? '依 S 分數由高到低' : `${scoredDirections} 個已評分｜未評分方向不列名次`}</p>}
    {waitingGames > 0 && <p className="rankingMeta" role="status">{waitingGames} 場等待新盤。{previousDirections > 0 ? '上次分析與原下注紀錄保留在下方。' : '新盤確認後再更新排名。'}</p>}
    {changedOnly && <p className="rankingMeta" role="status">目前盤口待重新分析。下方保留上次分析與原下注紀錄。</p>}
    {!changedOnly && !hasReadOnlyRows && ranking.outdatedGames > 0 && <p className="muted">{ranking.outdatedGames} 場分析已失效，請更新盤口並重新分析。</p>}
    {ranking.pendingGames > 0 && <p className="muted">{ranking.pendingGames} 場待分析。</p>}
    {ledger.status === 'ready' && <button type="button" className="mini secondary" onClick={() => ledger.load()}
      disabled={ledger.settling || ledger.pending?.size > 0}>重新核對紀錄</button>}
    {pendingOnly.length > 0 && <section aria-label="待確認方向"><h3>待確認方向</h3>{pendingOnly.map(attempt => {
      const row = upcoming.get(attempt.gameId);
      return <div className="nbaArchivedRecord" key={`${attempt.gameId}:${attempt.marketKey}:${attempt.side}`}>
        <strong>{attempt.away}（客）@ {attempt.home}（主）</strong>
        <NbaBetRecordButton entry={{ ...attempt, game: row.game }} allowNew={false} readOnly={unverified(row)}/>
      </div>;
    })}</section>}
    {view === 'ranking' ? ranking.entries.map(renderEntry) : groups.map((group, index) => <div className="betOrderGame" key={group.key}>
      <div className="betOrderGameHead"><div><span>第 {index + 1} 場</span><strong>{name(group.entries[0].game.away)}（客）@ {name(group.entries[0].game.home)}（主）</strong></div><time>{time(group.gameDate)}（台灣）</time></div>
      {group.entries.map(renderEntry)}
    </div>)}
    {previousDirections > 0 && <section aria-label="NBA 上次分析排名">
      <h3>{hasReadOnlyRows ? '已保存分析｜賽程待核對' : '上次分析｜歷史盤口'}</h3>
      <p className="muted">{previousGames} 場｜{previousDirections} 個方向。分數、W／R 和估計勝率均按上次盤口與水位計算。{hasReadOnlyRows ? '投注狀態依已儲存紀錄顯示。' : '已完成下注且盤口與水位相符時，才按上次分析登記。'}</p>
      {view === 'ranking' ? previous.entries.map(renderEntry) : previousGroups.map(group => <div className="betOrderGame" key={group.key}>
        <div className="betOrderGameHead"><div><span>歷史盤口</span><strong>{name(group.entries[0].game.away)}（客）@ {name(group.entries[0].game.home)}（主）</strong></div><time>{time(group.gameDate)}（台灣）</time></div>
        {group.entries.map(renderEntry)}
      </div>)}
    </section>}
    {savedOnly.length > 0 && <section aria-label="已下注方向"><h3>已下注方向</h3>{savedOnly.map(record => {
      const row = upcoming.get(record.gameId), entry = {game:row.game,marketKey:record.marketKey,side:record.side};
      return <div className="nbaArchivedRecord" key={record.id}>
        <strong>{record.away}（客）@ {record.home}（主）</strong>
        {isNbaObservationOnly(record.marketKey, record.side) && <strong className="warningLine">觀察中｜僅顯示已下注紀錄</strong>}
        <NbaBetRecordButton entry={entry} allowNew={false} readOnly={unverified(row)}/>
      </div>;
    })}</section>}
    {view === 'order' && !waitingGames && !groups.length && !previousGroups.length && !savedOnly.length && !pendingOnly.length && <div className="emptySmall">目前沒有符合門檻的方向。</div>}
    {view === 'order' && <details className="rankingDetails"><summary>順序說明</summary><p>依開賽時間排列；同場依全場讓分、全場大小、上半讓分、上半大小排序，同市場按分數排序。場次編號與方向序號分開顯示。</p></details>}
    {view === 'ranking' && !waitingGames && !ranking.entries.length && !previous.entries.length && !savedOnly.length && !pendingOnly.length && <div className="emptySmall">{filter === 'all' ? '尚無目前盤口的分析結果。' : '此盤口尚無有效分析結果。'}</div>}
    <details className="rankingDetails"><summary>排序說明</summary>{hasOpening && <p>開季跨季模型的 R 為至少兩個較早例行賽球季的壓力淨額與 W 的最小值；此模型候選門檻為 S ≥ 7.2。既有模型保留各自的原有規則。</p>}<p>全部方向保留大小分與讓分雙邊，包括淨額為負的方向；候選順序僅列通過各模型分數門檻且 W、R 均大於 0 的方向。沿用固定 S 公式，全部方向按 S、W、R 排序。W 是目前模型淨額；R 為各模型的歷史壓力淨額與 W 的最小值，樣本期間與最低樣本數詳見各場分析明細。R 不是統計信賴下限，NBA 評分仍屬影子估計。</p><p>勝率與淨額是模型估計，尚未證實實際下注獲利；每 100 元淨額含 1.5% 退水。</p></details>
  </section>;
}
