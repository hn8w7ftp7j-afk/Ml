'use client';

import { useState } from 'react';
import s from './analyst.module.css';

const ranges={1440:'24 小時以上',720:'12–24 小時',360:'6–12 小時',180:'3–6 小時',60:'1–3 小時',
  30:'30–60 分',15:'15–30 分',5:'5–15 分',0:'最後 5 分鐘'};
const sides={home:'主隊',away:'客隊',over:'大',under:'小'};
const n=x=>Number.isFinite(x)?Number(x.toFixed(4)):'—';

function Results({data}) {
  const [split,setSplit]=useState(false);
  const [pick,setPick]=useState('');
  const list=split?data.waterGroups:data.groups;
  const label=g=>g.market+' · '+(sides[g.side]||g.side);
  const choices=[...new Set(list.map(label))];
  const selected=choices.includes(pick)?pick:choices[0];
  return <>
    <p>{data.league}　{data.observedGames} 場有賽前紀錄　{data.windows} 個場次時段　{data.missingWindows} 個時段尚無可用復盤</p>
    {!list.length?<p className={s.amber}>此範圍尚無能核對損益的樣本。</p>:<>
      <div className={s.filters}>
        <select value={selected} aria-label="比較盤別方向" onChange={e=>setPick(e.target.value)}>
          {choices.map(c=><option key={c}>{c}</option>)}
        </select>
        <button onClick={()=>setSplit(!split)}>{split?'合併水位':'分水位查看'}</button>
      </div>
      {list.filter(g=>label(g)===selected).sort((a,b)=>b.bucket-a.bucket).map(g=>
        <div key={g.bucket+'/'+g.waterBand} className={s.review}>
          <div className={s.row}>
            <strong>賽前 {ranges[g.bucket]} {split && ' · '+g.waterBand}</strong>
            <span>{g.games} 場</span>
          </div>
          <p>平均水位 {n(g.meanWater)}　單位均損益 {n(g.meanNet)}</p>
          <small>同場配對 {g.paired} 場　與首次讀盤相比 {n(g.meanDelta)}　標準誤 {n(g.deltaSE)}</small>
        </div>)}
    </>}
  </>;
}

export default function Timing() {
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  async function load(e) {
    e.preventDefault();
    const params=new URLSearchParams(new FormData(e.currentTarget));
    setBusy(true);setError('');setData(null);
    try {
      const r=await fetch('/api/analyst/markets?'+params,{cache:'no-store',signal:AbortSignal.timeout(35000)});
      const response=await r.json();
      if(r.ok && response.ok) setData(response);
      else setError(response.error||'時段統計無法讀取');
    } catch { setError('時段統計無法讀取，請稍後再試。'); }
    finally { setBusy(false); }
  }
  return <details id="timing" className={s.card}>
    <summary><b>賽前時段與水位比較</b></summary>
    <p className={s.meta}>每場每個時段只取首次實際讀到的盤，沒有讀到就不補價。以同場、同市場、同方向比對首次讀盤。排除無法核實損益或同時有多條盤線的項目。</p>
    <form className={s.filters} onSubmit={load} onChange={()=>{setData(null);setError('');}}>
      <select name="timing" aria-label="時段統計聯盟" disabled={busy}>
        {['NBA','EPL','UCL','NHL','MLB','NPB','KBO','CPBL'].map(l=><option key={l}>{l}</option>)}
      </select>
      <select name="days" aria-label="時段統計天數" defaultValue="30" disabled={busy}>
        {[7,30,90,365,0].map(d=><option key={d} value={d}>{d?'近 '+d+' 天':'累計'}</option>)}
      </select>
      <select name="sample" aria-label="資料分期" disabled={busy}>
        <option value="all">全部期間</option><option value="history">探索期</option><option value="forward">後續驗證期</option>
      </select>
      <button disabled={busy} type="submit">{busy?'統計中…':'查看時段比較'}</button>
    </form>
    {error && <p role="alert" className={s.warning}>{error}</p>}
    {data && <Results data={data}/>}
    <p className={s.meta}>以台灣時間 2027/01/02 10:15 開賽為分界。較早場次用於探索，後續場次另行觀察。這是歷史報價模擬，無法代表實際可成交的價格或模型當時的選擇。變盤頻率與資料缺漏都可能影響比較。</p>
  </details>;
}
