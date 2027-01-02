'use client';

import { useEffect, useState } from 'react';
import AnalysisNotificationControl from '../analysis-notification-control.js';
import s from './analyst.module.css';
import MarketReviews from './MarketReviews.js';
import ExtraQuotes from "./ExtraQuotes.js";
import Timing from "./Timing.js";

const statuses = { reviewed: '已復盤', partial: '部分結算', pending: '待結算' };
const outcomes = { WIN: '贏', HALF_WIN: '部分贏', LOSS: '輸', HALF_LOSS: '部分輸', PUSH: '走水', VOID: '作廢', MIXED: '混合結算' };
const dateFormat = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const date = value => Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : '—';
const num = (value, decimals = 2) => Number.isFinite(value)
  ? value.toLocaleString('zh-TW', { maximumFractionDigits: decimals }) : '—';
const pct = value => Number.isFinite(value) ? num(value * 100) + '%' : '—';
const color = value => value > 0 ? s.gain : value < 0 ? s.loss : '';
const money = value => (value > 0 ? '+' : '') + num(value);
const unique = rows => [...new Set(rows.map(row => row.league))].sort();

function useReport() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [request, setRequest] = useState({});
  const refresh = () => setRequest({});
  const loadAll = () => setRequest({ offset: data.nextOffset, at: data.report.generatedAt });

  useEffect(() => {
    const update = () => { if (!document.hidden) setRequest(current => current.at ? current : {}); };
    const timer = setInterval(update, 120000);
    document.addEventListener('visibilitychange', update);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const timeout = setTimeout(() => controller.abort(), 45000);
    setBusy(true);
    async function page(offset) {
      const params = offset ? '?' + new URLSearchParams({ offset, at: request.at }) : '';
      const response = await fetch('/api/analyst' + params, { cache: 'no-store', signal: controller.signal });
      if (response.status === 401 || response.status === 403 || response.redirected) {
        if (active) setData(null);
        throw new Error('請回首頁重新登入，確認帳號可查看復盤。');
      }
      const body = await response.json().catch(() => null);
      if (response.status === 409 || (body?.ok && offset && body.report?.generatedAt !== request.at)) {
        throw new Error('報告已更新，請重新整理後再載入場次。');
      }
      if (!response.ok || !body?.ok || !body.report?.summary || !Array.isArray(body.report.games)) {
        throw new Error(body?.error || '暫時無法取得復盤，請重新整理。');
      }
      if (body.nextOffset != null && (!body.report.games.length || body.nextOffset !== offset + body.report.games.length)) {
        throw new Error('場次頁碼異常，請重新整理。');
      }
      return body;
    }
    async function load() {
      try {
        let offset = request.offset || 0;
        do {
          const body = await page(offset);
          if (!active) return;
          if (!offset) setData(body);
          else setData(previous => ({
            ...previous, nextOffset: body.nextOffset,
            report: { ...previous.report, games: previous.report.games.concat(body.report.games) },
          }));
          setError('');
          offset = body.nextOffset;
        } while (request.at && offset != null);
      } catch (cause) {
        if (active) setError(controller.signal.aborted ? '復盤讀取逾時，請重新整理。' : cause.message);
      } finally {
        clearTimeout(timeout);
        if (active) setBusy(false);
      }
    }
    load();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [request]);
  return { data, busy, error, refresh, loadAll, expanded: Boolean(request.at) };
}

function Freshness({ data }) {
  const age = Date.parse(data.serverTime) - Date.parse(data.cronAt);
  const stale = !Number.isFinite(age) || age > 720000 || age < -60000;
  return <>
    <p className={s.meta}>台灣時間　報告 {date(data.report.generatedAt)}　排程 {date(data.cronAt)}</p>
    {stale && <p role="alert" className={s.warning}>
      {!Number.isFinite(age) ? '尚無可核對的排程時間' : age < 0 ? '排程時間異常' : '排程已超過 12 分鐘未更新'}，背景復盤與通知可能延遲。
    </p>}
    {data.issues?.map((issue, i) => <p key={i} className={s.warning}>{issue}</p>)}
  </>;
}

function Totals({ report: { summary: t, lastDay, lastWeek } }) {
  return <section className={s.totals} aria-label="紀錄總覽">
    <div className={s.row}>
      <h2>下注與模擬分析 · 近 30 天</h2>
      <a href="#games">已復盤 {t.reviewed} / {t.games} 場 ↓</a>
    </div>
    <dl className={s.numbers}>
      <div><dt>淨盈虧</dt><dd className={color(t.net)}>{money(t.net)}</dd></div>
      <div><dt>報酬率 ROI</dt><dd className={color(t.roi)}>{pct(t.roi)}</dd></div>
      <div><dt>最大回撤</dt><dd>{num(t.maxDrawdown)}</dd></div>
      <div><dt>目前連虧場數</dt><dd>{num(t.lossStreak)}</dd></div>
    </dl>
    <p className={s.meta}>已結算 {t.settled} / {t.recorded} 筆下注紀錄　本金 {num(t.stake)}
      {t.selfReported > 0 && <span className={s.amber}>　含自行回報 {t.selfReported} 筆</span>}
    </p>
    <details>
      <summary>短期績效與統計範圍</summary>
      {[['近 24 小時', lastDay], ['近 7 天', lastWeek]].map(([label, period]) => period && <p key={label}>
        {label}　結算 {period.settled} 筆　淨盈虧 <b className={color(period.net)}>{money(period.net)}</b>　ROI {pct(period.roi)}
      </p>)}
      <p className={s.meta}>短期績效依結算時間統計。最大回撤是期間內從損益高點到後續低點的最大跌幅，連虧按已結清的場次計算。</p>
      <p className={s.meta}>已核對 {t.analysisSettled} / {t.analysisCount} 筆模擬分析，不列入盈虧。{t.partial} 場部分結算，{t.pending} 場尚待結算。</p>
    </details>
  </section>;
}

function Findings({ alerts = [], suggestions = [], showGame, busy }) {
  const [all, setAll] = useState(false);
  return <div className={s.findings}>
    <section className={s.card}>
      <div className={s.row}>
        <h2>異常提醒 <small>{alerts.length}</small></h2>
        <a href="/reader-diagnostics">Reader 診斷 ↗</a>
      </div>
      {!alerts.length && <p className={s.meta}>本次資料未觸發警示，未取得的資料仍需確認。</p>}
      {alerts.slice(0, all ? alerts.length : 3).map((alert, i) => <article key={alert.id ?? i} className={s.alert}>
        <h3><span className={alert.severity === 'P0' ? s.loss : s.amber}>{alert.severity}</span> {alert.title}</h3>
        <p>{alert.detail}</p>
        <p className={s.action}>{alert.action}</p>
        {alert.gameId && <button disabled={busy} onClick={() => showGame(alert)}>查看此場</button>}
      </article>)}
      {alerts.length > 3 && <button aria-expanded={all} onClick={() => setAll(value => !value)}>
        {all ? '收合提醒' : '再看 ' + (alerts.length - 3) + ' 則提醒'}
      </button>}
    </section>
    <section className={s.card}>
      <h2>今日改善建議</h2>
      {suggestions.length ? <ol className={s.suggestions}>{suggestions.map((text, i) => <li key={i}>{text}</li>)}</ol>
        : <p className={s.meta}>目前沒有足夠證據提出調整。</p>}
      <p className={s.meta}>建議供檢討使用，不會自動下注或更動正式模型。</p>
    </section>
  </div>;
}

function Markets({ markets = [], forecasts = [] }) {
  const leagues = unique([...markets, ...forecasts]);
  return <details className={s.card}>
    <summary><b>各市場表現</b><small>{markets.length} 組下注紀錄</small></summary>
    <p className={s.meta}>同一場可能有多個方向。只有能核對賽前 EV 的紀錄才比較預期和實際盈虧。樣本少時請保留判斷。</p>
    {!leagues.length && <p>尚無可拆分的市場資料。</p>}
    {leagues.map(league => <details key={league} className={s.entry}>
      <summary><b>{league}</b></summary>
      {markets.filter(m => m.league === league).map((m, i) => <article key={i} className={s.record}>
        <div className={s.row}><strong>{m.label || m.market}</strong><b className={color(m.roi)}>ROI {pct(m.roi)}</b></div>
        <p>已結算 {m.settled} / {m.recorded} 筆　淨盈虧 {money(m.net)}　最大回撤 {num(m.maxDrawdown)}</p>
        <p className={s.meta}>有效勝率 {pct(m.winRate)}　有輸贏 {m.decidedCount} 筆</p>
        <p className={s.meta}>可比較 {m.evCount} 筆　預期 {money(m.expectedNet)}　實際 {money(m.evNet)}</p>
      </article>)}
      {forecasts.some(f => f.league === league) && <>
        <h3>模擬分析</h3>
        <p className={s.meta}>Brier 分數衡量機率預測誤差，越低越好。NBA 部分贏也算贏，走水算未贏。足球計算勝和負三項，請在同類市場內比較。</p>
        {forecasts.filter(f => f.league === league).map((f, i) => <p key={i} className={s.row}>
          <span>{f.label || f.market}</span><span>Brier {num(f.brier, 4)} · {f.brierCount} 筆</span>
        </p>)}
      </>}
    </details>)}
  </details>;
}

function Record({ row: r }) {
  const bet = r.source === 'BET';
  const result = r.status === 'MANUAL_REVIEW' ? '需人工確認'
    : r.status === 'SETTLED' ? (outcomes[r.outcome] || '已結算') : '待結算';
  return <article className={s.record}>
    <div className={s.row}>
      <h3><span className={bet ? s.action : s.meta}>{bet ? '下注' : '模擬'}</span> {r.market} {r.pick} {r.line != null && !String(r.pick).includes(r.line) && r.line}</h3>
      <strong className={bet ? color(r.net) : ''}>{result} {bet && r.status === 'SETTLED' && money(r.net)}</strong>
    </div>
    {r.reason && <p className={s.meta}>{r.reason === 'NO_CHECK' ? '尚無核對紀錄' : '上次核對 ' + date(r.checkedAt) + ' · ' + r.reason}</p>}
    <p>水位 {r.water ?? '—'}　S {num(r.score)}　EV {pct(r.ev)}　R {pct(r.robustEv)}</p>
    {!bet && typeof r.selected === 'boolean' && <p className={s.meta}>{r.selected ? '賽前入選' : '賽前未入選'}</p>}
    <p className={s.meta}>紀錄 {date(r.recordedAt)}　{bet && '本金 ' + num(r.stake) + '　'}期間比分 {r.periodScore || '—'} {r.selfReported && '（自行回報）'}</p>
    {(Number.isFinite(r.winProbability) || Number.isFinite(r.brier)) &&
      <p className={s.meta}>{Number.isFinite(r.winProbability) && '預測勝率 ' + pct(r.winProbability) + '　'}Brier {num(r.brier, 4)}</p>}
    <p className={s.meta}>模型 {r.modelVersion || '—'}　QA {r.qa || '—'}　結算 {date(r.settledAt)}</p>
  </article>;
}

function Game({ game }) {
  const [open, setOpen] = useState(false);
  return <details className={s.entry} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span><small>{game.league}　{date(game.startTime)}</small>
        <strong>{game.title || game.gameId}</strong></span>
      <span className={s.end}><small className={game.status === 'reviewed' ? s.action : s.amber}>{statuses[game.status]}</small>
        <b>{game.finalScore || '—'}</b></span>
    </summary>
    <p className={s.review}>{game.review}</p>
    <p className={s.meta}>賽事 {game.gameId}　{game.records.length} 筆紀錄</p>
    {open && game.records.map((r, i) => <Record key={r.id ?? i} row={r}/>)}
  </details>;
}

function Games({ data, busy, error, refresh, loadAll, expanded, focus }) {
  const { games, summary } = data.report;
  const [league, setLeague] = useState('');
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(15);
  useEffect(() => {
    if (!focus) return;
    setLeague(focus.league);
    setStatus('');
    setQuery(String(focus.gameId));
    setLimit(15);
    document.getElementById('games')?.scrollIntoView();
  }, [focus]);
  function filter(setter) {
    return event => { setter(event.target.value); setLimit(15); };
  }
  const matches = games.filter(g => (!league || g.league === league) && (!status || g.status === status)
    && [g.title, g.gameId, date(g.startTime)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  if (query && matches.some(g => String(g.gameId) === query)) {
    matches.sort((a, b) => Number(String(b.gameId) === query) - Number(String(a.gameId) === query));
  }
  return <section className={s.card} id="games">
    <div className={s.row}><h2>逐場復盤</h2><span role="status">{matches.length} 場</span></div>
    <p className={s.meta}>此區只顯示已保存的下注與模擬分析。未下注的原盤與 NHL 請查看上方<a href="#markets">全盤復盤</a>。賽果核對可能延遲。比分依客隊、主隊排列，缺少資料以「—」標示。</p>
    {expanded && <p className={s.meta}>瀏覽完整報告時暫停自動更新。重新整理可回到最新報告。</p>}
    {error && expanded && <p className={s.warning}>{error}</p>}
    <div className={s.row}>
      <span className={s.meta}>篩選已載入的 {games.length} / {summary.games} 場</span>
      {data.nextOffset != null && !error && <button disabled={busy} onClick={loadAll}>{busy ? '載入中…' : '載入全部場次'}</button>}
      {(expanded || error) && <button disabled={busy} onClick={refresh}>更新報告</button>}
      {(league || query || status) && <button onClick={() => { setLeague(''); setQuery(''); setStatus(''); setLimit(15); }}>清除篩選</button>}
    </div>
    <div className={s.filters}>
      <select aria-label="聯盟" value={league} onChange={filter(setLeague)}>
        <option value="">全部聯盟</option>
        {unique(games).map(id => <option key={id}>{id}</option>)}
      </select>
      <select aria-label="復盤狀態" value={status} onChange={filter(setStatus)}>
        <option value="">全部狀態</option>
        {Object.entries(statuses).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <input aria-label="搜尋賽事" type="search" placeholder="隊名、賽事編號或月/日" value={query} onChange={filter(setQuery)}/>
    </div>
    {matches.slice(0, limit).map(g => <Game key={g.league + ':' + g.gameId} game={g}/>)}
    {!matches.length && <p>{busy ? '載入中…' : games.length ? '已載入的場次中沒有符合篩選條件的賽事。' : '目前沒有可復盤的賽事紀錄。'}</p>}
    {matches.length > limit && <button onClick={() => setLimit(n => n + 15)}>再顯示 {Math.min(matches.length - limit, 15)} 場</button>}
  </section>;
}

export default function AnalystPage() {
  const state = useReport();
  const { data, busy, error, refresh } = state;
  const [focus, setFocus] = useState(null);
  const [archiveRevision, setArchiveRevision] = useState(0);
  const report = data?.report;
  function showGame({ league, gameId }) {
    setFocus({ league, gameId });
    if (data.nextOffset != null && !report.games.some(g => g.league === league && g.gameId === gameId)) state.loadAll();
  }
  return <main className={s.page}>
    <header>
      <div className={s.row}>
        <a href="/">← 分析首頁</a>
        <button onClick={() => { refresh(); setArchiveRevision(n => n + 1); }} disabled={busy}>{busy ? '更新中…' : '重新整理'}</button>
      </div>
      <h1>AI 分析師中心</h1>
      {data && <Freshness data={data}/>}
    </header>
    {error && <p className={s.warning} role="alert">{error} {data && '下方保留上次取得的報告。'}</p>}
    {!data && busy && <p className={s.card} role="status">正在核對賽果和賽前紀錄…</p>}
    <MarketReviews revision={archiveRevision}/>
    <Timing/>
    <ExtraQuotes/>
    {report && <>
      <Totals report={report}/>
      <Findings alerts={report.alerts} suggestions={report.suggestions} showGame={showGame} busy={busy}/>
    </>}
    <div className={s.notify}><AnalysisNotificationControl analyst/></div>
    {report && <>
      <Markets markets={report.markets} forecasts={report.forecasts}/>
      <Games {...state} focus={focus}/>
    </>}
  </main>;
}
