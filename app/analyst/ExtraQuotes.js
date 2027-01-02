'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { filterRows, leagues, readFragments, scope, time } from '../../lib/review/extra.js';
import s from './analyst.module.css';

const label = league => ({ EPL: '英超 EPL', UCL: '歐冠 UCL' })[league] || league;
const errors = {
  AUTH: '登入狀態未確認，請先回首頁登入。',
  LIMIT: '原始盤面查詢次數已達上限，請稍後再試。',
};
const rowSize = 8;

function CapturedRow({ section, row }) {
  return <div className={s.review}>
    <div className={s.row}>
      <b>{section.title || '區段未標示'}</b>
      <small>表 {section.index + 1}{row && ' · 列 ' + (row.number + 1)}</small>
    </div>
    {section.truncated && <small className={s.amber}>時段文字截斷，無法確定盤別</small>}
    <p className={s.meta}>原表頭　{section.headers.map(h => h || '空欄').join(' ｜ ') || '未保存'}</p>
    {row?.locked && <strong className={s.amber}>來源標記鎖盤</strong>}
    {!row ? <p>只有表頭，沒有保存列。</p> : !row.cells.length ? <p>此列缺少內容。</p> :
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 6 }}>
        {row.cells.map((cell, i) => <span key={i} style={{ border: '1px solid var(--line)', borderRadius: 6,
          padding: '3px 8px', whiteSpace: 'pre-wrap', background: '#081928' }}>
          <small>{i + 1}　</small>{cell.map(v => v || '空白').join('　') || '空欄'}
        </span>)}
      </div>}
  </div>;
}

function Fragment({ item, keyword, locked }) {
  const rows = useMemo(() => item.error ? [] : filterRows(item, keyword, locked), [item, keyword, locked]);
  const [index, setIndex] = useState(0);
  const title = label(item.league) + ' · ' + item.observed;
  if (item.error) return <p className={s.warning}>{title}　{errors[item.error] || '片段無法核實，未列入搜尋。'}</p>;
  const count = Math.ceil(rows.length / rowSize);
  return <details className={s.entry} open={Boolean(rows.length)}>
    <summary><span>
      <strong>{title}</strong>
      <small>{item.partCount != null && `片段 ${item.partIndex + 1}／${item.partCount} · `}
        {rows.length ? `符合 ${rows.length} 列或表頭` : '沒有符合的列或表頭'}</small>
    </span></summary>
    <div className={s.row}>
      <small>存入 {item.persisted} · 識別 {item.id.slice(0, 10)}</small>
      {count > 1 && <span>
        <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>前一頁</button>
        <small>　{index + 1}／{count}　</small>
        <button type="button" disabled={index + 1 >= count} onClick={() => setIndex(index + 1)}>後一頁</button>
      </span>}
    </div>
    {rows.slice(index * rowSize, (index + 1) * rowSize).map(({ section, row }) =>
      <CapturedRow key={section.index + '-' + row?.number} section={section} row={row}/>)}
  </details>;
}

export default function ExtraQuotes() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [keyword, setKeyword] = useState('');
  const [locked, setLocked] = useState(false);
  const request = useRef(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

  async function load(filters, pages = ['']) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const timer = setTimeout(() => controller.abort(), 45000);
    setError('');
    setBusy(true);
    try {
      const page = await readFragments({ ...filters, after: pages.at(-1) }, controller.signal);
      if (request.current === controller) setData({ ...page, pages, filters: { ...filters, until: page.until } });
    } catch (cause) {
      if (request.current !== controller) return;
      if (cause.message === 'AUTH') setData(null);
      setError(errors[cause.message] || (controller.signal.aborted ? '查詢逾時，請重試。' : '盤面暫時無法核實，請重試。'));
    } finally {
      clearTimeout(timer);
      if (request.current === controller) setBusy(false);
    }
  }

  function search(event) {
    event.preventDefault();
    setData(null);
    try { load(scope(Object.fromEntries(new FormData(event.currentTarget)))); }
    catch { setError('請檢查聯盟和日期，存入截止時間不能晚於現在。'); }
  }

  return <details className={s.card} id="extra-quotes">
    <summary><b>原始盤口與水位紀錄</b></summary>
    <p>可查 Reader 留存的額外盤口、相同報價及鎖盤列。來源可能只擷取部分欄位，未核實內容不計入復盤或績效。</p>
    <form className={s.filters} onSubmit={search}>
      <label><small>聯盟</small><select name="league" style={{ width: '100%' }}>
        <option value="">全部聯盟</option>{leagues.map(l => <option key={l} value={l}>{label(l)}</option>)}
      </select></label>
      <label><small>讀取日（台北）</small><input type="date" name="day"/></label>
      <label style={{ gridColumn: '1/-1' }}><small>存入截止時間（台北，可留空）</small>
        <input type="datetime-local" name="until"/></label>
      <button type="submit" disabled={busy}>{busy ? '查詢中…' : '查詢原始盤面'}</button>
    </form>
    {error && <p className={s.warning} role="alert">{error}</p>}
    {data && <>
      <p className={s.meta} role="status">{label(data.filters.league) || '全部聯盟'} · {data.filters.from || '不限讀取日'}
        <br/>截至 {time(data.until)} 存入，由新到舊，第 {data.pages.length} 組。</p>
      <div className={s.row}>
        <button type="button" disabled={busy || data.pages.length < 2} onClick={() => load(data.filters, data.pages.slice(0, -1))}>較新一組</button>
        <button type="button" disabled={busy} onClick={() => load(data.filters, data.pages)}>重讀本組</button>
        <button type="button" disabled={busy || !data.next} onClick={() => load(data.filters, [...data.pages, data.next])}>較早一組</button>
      </div>
      {data.fragments.length === 0 ? <p className={s.warning}>此範圍未查到保存片段，無法據此判斷有沒有開盤。</p> : <>
        <div className={s.filters}>
          <input type="search" aria-label="篩選本組原始盤面" placeholder="搜尋本組隊名、時間、盤別或水位"
            value={keyword} maxLength={100} onChange={event => setKeyword(event.target.value)} style={{ gridColumn: '1/-1' }}/>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, gridColumn: '1/-1' }}>
            <input type="checkbox" style={{ width: 19, height: 19, minHeight: 19 }} checked={locked}
              onChange={event => setLocked(event.target.checked)}/>只看有鎖盤標記的列
          </label>
        </div>
        <p className={s.meta}>只搜尋本組 {data.fragments.length} 個片段，空格可組合條件。相同報價及重複列均保留。欄位依原始順序編號，缺欄時請勿按表頭位置推算盤別。</p>
        {data.fragments.map(item => <Fragment key={item.id + keyword + locked} item={item} keyword={keyword} locked={locked}/>)}
      </>}
    </>}
  </details>;
}
