'use client';

import { useEffect, useState } from 'react';
import s from './analyst.module.css';
import m from './markets.module.css';

const leagues = ['NBA', 'EPL', 'UCL', 'NHL', 'MLB', 'NPB', 'KBO', 'CPBL'];
const names = { EPL: '英超 EPL', UCL: '歐冠 UCL' };
const sourceNames = { lines: '籃球、棒球', soccer: '英超、歐冠', nhl: 'NHL' };
const states = { CURRENT: '已同步', CATCHING_UP: '補載中', SOURCE_MISSING: '缺少來源', SOURCE_UNAVAILABLE: '讀取失敗' };
const status = { FINAL: '已完賽', QUEUED: '排隊中', PENDING: '待賽果', UNVERIFIED: '未核實', REVIEWED: '已復盤' };
const outcomes = { WIN: '贏', FULL_WIN: '全贏', PARTIAL_WIN: '部分贏', HALF_WIN: '半贏', LOSS: '輸',
  FULL_LOSS: '全輸', HALF_LOSS: '半輸', PARTIAL_LOSS: '部分輸', MIXED: '混合', PUSH: '走水', VOID: '作廢' };
const reasons = {
  NHL_CONTRACT_RULES_UNVERIFIED: '加時、點球及作廢規則待核對',
  SOCCER_1X2_PAYOUT_UNVERIFIED: '僅核對勝平負，派彩規則待確認',
  SOCCER_PERIOD_UNVERIFIED: '來源未確認全場或上半場',
  SOCCER_HALF_TIME_CONFLICT: '兩端半場比分不一致',
  SOCCER_SOURCE_CONTRACT_UNVERIFIED: '當時適用的結算條件待核對',
  RESULT_EXTRA_PERIODS_REQUIRE_REVIEW: '有延長賽或點球，待核對正規時間比分',
  RESULT_NORMAL_FINAL_UNCONFIRMED: '正規時間完賽狀態未核實',
  FIRST_FIVE_UNVERIFIED: '前五局比分未核實', HALF_SCORE_UNVERIFIED: '上半比分未核實',
  AWAITING_FINAL: '等待完賽', SOCCER_LIVE: '比賽中', SOCCER_SCHEDULED: '尚未開賽',
  NHL_NOT_FINAL: '等待完賽', INVALID_CREDIT_CONTRACT: '信用盤結算條件待確認',
};
function reasonText(code) {
  if (!code) return '';
  if (Object.hasOwn(reasons, code)) return reasons[code];
  if (/NOT_CAPTURED|QUOTE_MISSING/.test(code)) return '此時未讀到該盤';
  if (/LOCKED/.test(code)) return '當時封盤';
  if (/NOT_PREGAME|PREGAME_TIME/.test(code)) return '未確認於開賽前取得';
  if (/AMBIGUOUS|IDENTITY|UNMATCHED|NO_SCHEDULE_MATCH/.test(code)) return '無法唯一核對場次與隊伍';
  if (/INVALID|UNPARSED|INTEGRITY|HASH/.test(code)) return '原始盤口或憑證未通過核對';
  if (/CONFLICT|DISAGREE|MISMATCH/.test(code)) return '資料來源不一致';
  if (/HALF|PERIOD/.test(code)) return '時段或分段比分待確認';
  if (/MISSING|UNAVAILABLE/.test(code)) return '缺少可核對的來源';
  return /^[A-Z0-9_]{1,72}$/.test(code) ? '待核對 · ' + code : '資料待核對';
}
const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const time = value => Number.isFinite(Date.parse(value)) ? timeFormat.format(new Date(value)) : '—';
const score = pair => Array.isArray(pair) && pair.length === 2 && pair.every(Number.isFinite) ? pair.join('：') : '—';
const count = n => Number.isFinite(n) ? n.toLocaleString('zh-TW') : '—';
const signed = n => Number.isFinite(n) ? (n > 0 ? '+' : '') + Number(n.toFixed(6)) : '—';
const water = value => Number.isFinite(value) ? value.toFixed(3) : '—';
const before = (observed, start) => {
  const delta = Date.parse(start) - Date.parse(observed);
  if (!Number.isFinite(delta)) return '開賽時間待核對';
  if (delta <= 0) return '已到開賽時間';
  const mins = Math.floor(delta / 60000);
  return '賽前 ' + (mins >= 60 ? Math.floor(mins / 60) + ' 小時 ' : '') + (mins ? mins % 60 + ' 分' : '不到 1 分');
};

// Keyed by filter or game so an old response cannot populate a new selection.
function useArchive(query, field) {
  const [data, setData] = useState(null);
  const [request, setRequest] = useState({ offset: 0 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    const params = new URLSearchParams(query);
    params.set('offset', request.offset);
    setBusy(true);
    setError('');
    async function load() {
      try {
        const res = await fetch('/api/analyst/markets?' + params, { cache: 'no-store', signal: controller.signal });
        if (res.redirected || [401, 403].includes(res.status)) {
          if (active) { setData(null); setError('請回首頁登入後再查看盤口。'); }
          return;
        }
        const body = await res.json();
        if (res.status === 503 && body?.error === '復盤索引尚未就緒，原始讀盤另行保存。') {
          if (active) setError(body.error);
          return;
        }
        if (!res.ok || !body?.ok || !Array.isArray(body[field]) || body.offset !== request.offset
          || (body.nextOffset != null && (!Number.isSafeInteger(body.nextOffset) || body.nextOffset <= request.offset))
          || (field === 'observations' && String(body.game?.id) !== params.get('game'))) throw Error();
        if (!active) return;
        setData(old => {
          if (!request.offset || !old) return body;
          const unique = new Map([...old[field], ...body[field]].map(item => [String(item.id), item]));
          return { ...body, [field]: [...unique.values()] };
        });
      } catch {
        if (active) setError(controller.signal.aborted ? '盤口讀取逾時，請重試。' : '暫時無法取得盤口資料，請重試。');
      } finally {
        clearTimeout(timer);
        if (active) setBusy(false);
      }
    }
    load();
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [query, field, request]);
  return { data, busy, error, reset: () => setRequest({ offset: 0 }),
    more: () => setRequest({ offset: data.nextOffset }), retry: () => setRequest({ ...request }) };
}

function Updates({ page, noun }) {
  return <>
    {page.error && <div role="alert" className={s.warning}>{page.error} {page.data && '仍顯示先前資料。'} <button onClick={page.retry}>重試</button></div>}
    {page.busy && <p role="status" className={s.meta}>正在讀取{noun}…</p>}
    {!page.busy && !page.error && page.data?.nextOffset != null &&
      <button className={m.more} onClick={page.more}>載入更多{noun}</button>}
  </>;
}

// No cross-period, cross-side or arbitrary pairing of alternative lines.
function comparison(current, all, previous) {
  if (!current.side || !current.pick || !Number.isFinite(current.water) || !previous) return null;
  const same = d => d.market === current.market && d.side === current.side && d.pick && Number.isFinite(d.water);
  const options = previous.filter(same);
  const exact = options.filter(d => d.line === current.line && d.pick === current.pick);
  if (exact.length === 1) {
    const change = current.water - exact[0].water;
    return change ? <small className={m.move}>水位 {signed(change)}</small> : null;
  }
  if (!exact.length && options.length === 1 && all.filter(same).length === 1)
    return <small className={m.move}>前盤 {options[0].pick} · {water(options[0].water)}</small>;
  return null;
}

function Snapshot({ item, previous, start, first }) {
  const directions = item.directions || [];
  const earlier = Date.parse(previous?.observedAt) < Date.parse(item.observedAt) ? previous.directions : null;
  return <details className={m.snapshot} open={first}>
    <summary>
      <span>{time(item.observedAt)}</span>
      <small>{before(item.observedAt, start)}</small>
    </summary>
    {earlier && <p className={s.meta}>與前次 {time(previous.observedAt)} 比較</p>}
    {!directions.length ? <p className={s.meta}>尚無可核對的方向。</p> : <>
      <div className={m.columns}><span>盤口與方向</span><span>水位</span><span>比分</span><span>結果／每單位</span></div>
      {directions.map((d, i) => {
        const priced = d.status === 'REVIEWED' && Number.isFinite(d.net);
        const reason = reasonText(d.reason);
        return <div className={m.quote} key={i}>
          <div><small>{d.market}</small><b>{d.pick || '—'} {d.line != null && !String(d.pick).includes(d.line) && d.line}</b></div>
          <span>{water(d.water)}</span>
          <span>{d.score || '—'}</span>
          <div><span>{outcomes[d.outcome] || status[d.status] || '未核實'}</span>
            <b className={priced && d.net > 0 ? s.gain : priced && d.net < 0 ? s.loss : ''}>{priced ? signed(d.net) : '—'}</b></div>
          {comparison(d, directions, earlier)}
          {(d.note || reason) && <small className={m.note}>{d.note || reason}</small>}
        </div>;
      })}
    </>}
  </details>;
}

function Timeline({ id }) {
  const page = useArchive('game=' + encodeURIComponent(id), 'observations');
  const { game, observations = [] } = page.data || {};
  return <div className={m.timeline}>
    {game && <>
      <div className={s.row}><h3>{game.label}</h3><button onClick={page.reset} disabled={page.busy}>更新此場</button></div>
      <p>全場 {score(game.full)} {game.league !== 'NHL' && <>　{['EPL', 'UCL', 'NBA'].includes(game.league) ? '上半' : '前五局'} {score(game.half)}</>}</p>
      <p className={s.meta}>開賽 {time(game.startTime)}　賽果來源 {game.source || '—'}　核對 {time(game.checked)}</p>
      <p className={s.meta}>首次 {time(game.firstAt)}　最近 {time(game.lastAt)}　已處理 {count(game.graded)} / {count(game.captures)} 次</p>
      <p className={s.meta}>已復盤 {count(game.reviewed)} 個方向　未核實或缺漏 {count(game.missing)} 項</p>
      {game.reason && <p className={s.amber}>{reasonText(game.reason)}</p>}
      {game.league === 'NHL' && <p className={s.warning}>NHL 分列正規時間及加時、點球後比分。結算與作廢規則尚待確認，不計損益。</p>}
      <p className={s.meta}>由新到舊，比分依客隊、主隊排列。每單位損益是模擬值，缺少盤口、賽果或適用規則時以「—」標示。</p>
      {observations.map((item, i) => <Snapshot key={item.id} item={item} previous={observations[i + 1]}
        start={game.startTime} first={i === 0}/>)}
      {!observations.length && <p>此場尚無可讀取的盤口觀測。</p>}
    </>}
    <Updates page={page} noun="較早紀錄"/>
  </div>;
}

function Archive({ query }) {
  const page = useArchive(query, 'games');
  const { games = [], sources = [], serverTime } = page.data || {};
  const [expanded, setExpanded] = useState(false);
  const [selected, setSelected] = useState(null);
  return <>
    <div className={s.row}>
      <small>台灣時間 {time(serverTime)}　{page.data ? '已載入 ' + games.length + ' 場' : ''}</small>
      <button disabled={page.busy} onClick={() => { setSelected(null); setExpanded(false); page.reset(); }}>更新全盤</button>
    </div>
    {page.data && <div className={m.sources}>
      {Object.entries(sourceNames).map(([id, name]) => {
        const src = sources.find(v => v.source === id);
        return <span key={id} className={src?.state === 'CURRENT' ? '' : s.amber}>
          {name} · {states[src?.state] || '未核實'} <small>{time(src?.checked)}</small>
        </span>;
      })}
    </div>}
    {(expanded ? games : games.slice(0, 4)).map(g => <details key={g.id} className={s.entry}
      open={selected === g.id} onToggle={e => { const open = e.currentTarget.open;
        setSelected(active => open ? g.id : active === g.id ? null : active); }}>
      <summary>
        <span><small>{names[g.league] || g.league}　{g.boardDate} · {count(g.captures)} 次</small>
          <strong>{g.label || '場次待核對'}</strong></span>
        <span className={s.end}><small className={g.status === 'FINAL' ? s.action : s.amber}>{status[g.status] || '未核實'}</small>
          <b>{score(g.full)}</b></span>
      </summary>
      {selected === g.id && <Timeline id={g.id}/>}
    </details>)}
    {page.data && !games.length && <p className={s.meta}>目前篩選範圍內尚無觀測紀錄。可調整日期或查看來源狀態。</p>}
    {!page.error && !page.busy && !expanded && games.length > 4
      ? <button className={m.more} onClick={() => setExpanded(true)}>顯示其餘 {games.length - 4} 場</button>
      : <Updates page={page} noun="場次"/>}
  </>;
}

export default function MarketReviews({ revision = 0 }) {
  const [league, setLeague] = useState('');
  const [day, setDay] = useState('');
  const params = new URLSearchParams();
  if (league) params.set('league', league);
  if (day) params.set('date', day);
  const query = params.toString();
  return <section id="markets" className={s.card} aria-labelledby="markets-title">
    <div className={s.row}><h2 id="markets-title">全盤復盤</h2><a href="/reader-diagnostics">Reader 診斷 ↗</a></div>
    <p className={s.meta}>不論是否下注或執行分析，均依 Reader 實際存檔的盤口復盤。展開場次可比較不同時間的盤口與水位。</p>
    <details className={m.scope}>
      <summary>收錄範圍與缺漏</summary>
      <p>Reader 必須連線並讀到盤口才有紀錄。來源同步時間只代表存檔檢查時間，無法保證每場、每個盤口或每次變動都已收到。</p>
      <p>NBA、MLB、NPB、KBO、CPBL 主表只列出盤口狀態變動。英超、歐冠及 NHL 依各次觀測顯示。無紀錄的時段不補值。</p>
      <p>賽後依核實的分段比分及結算條件計算。未核實的項目保留原因，模擬損益不列入實際下注績效。</p>
    </details>
    <div className={m.filters}>
      <label>聯盟<select aria-label="全盤聯盟" value={league} onChange={e => setLeague(e.target.value)}>
        <option value="">全部聯盟</option>
        {leagues.map(id => <option value={id} key={id}>{names[id] || id}</option>)}
      </select></label>
      <label>盤口日期（台灣）<input type="date" value={day} onChange={e => setDay(e.target.value)}/></label>
      <button disabled={!day && !league} onClick={() => { setLeague(''); setDay(''); }}>清除篩選</button>
    </div>
    <Archive key={revision + query} query={query}/>
  </section>;
}
