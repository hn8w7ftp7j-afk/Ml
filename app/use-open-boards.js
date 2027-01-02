'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ACTIVE_ANALYSIS_LEAGUE_IDS as ids } from '../lib/analysis-leagues.js';
import { openBoardScopes, openMapLimit } from '../lib/open-board-plan.js';
import { launchOpenBoards, readOpenJob } from '../lib/open-board-run.js';

const key = 'reader-open-jobs-v1';
const noSoccerPrices = '這次沒核對到可用新盤，未啟動分析。已保存的達標結果可在排名查看。';
const message = error => String(error?.message || error).slice(0,240);
const sleep = ms => new Promise(resolve=>setTimeout(resolve,ms));
function savedJobs() {
  try {
    const jobs = JSON.parse(sessionStorage.getItem(key) || '[]');
    return jobs.filter(j => typeof j?.runId === 'string' && Array.isArray(j.scopes) &&
      j.scopes.every(s => ids.includes(s.league) && /^\d{4}-\d\d-\d\d$/.test(s.date) && s.count > 0));
  } catch { return []; }
}
export function useOpenBoards(options) {
  const {enabled} = options;
  const latest = useRef(options);
  latest.current = options;
  const pending = useRef(null), running = useRef(false), resumed = useRef(false);
  const [inventory, setInventory] = useState(null);
  const [revision, bump] = useState(0);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(null);
  const discover = useCallback(async () => {
    if (pending.current) return pending.current;
    const promise = latest.current.request('/api/reader/open-dates',{},25000)
      .catch(e=>({dates:{},errors:Object.fromEntries(ids.map(id=>[id,message(e)]))}));
    pending.current = promise;
    const data = await promise;
    pending.current = null;
    setInventory(old => JSON.stringify(old) === JSON.stringify(data) ? old : data);
    return data;
  }, []);
  const refresh = useCallback(async id => {
    const data = await discover();
    bump(n=>n+1);
    return openBoardScopes(data,[id]).map(s=>s.date);
  }, [discover]);

  const run = useCallback(async (requested, selected = null, resume = null) => {
    if (running.current) return false;
    running.current = true;
    setBusy(true);
    const issues = [], results = [], stored = new Map();
    let label = resume ? '正在接回跨日分析' : '正在核對各日已開盤口';
    const update = () => setProgress({label,issues:[...issues],results:[...results],requested});
    const notify = value => { label = value; update(); };
    const issue = value => { if (!issues.includes(value)) issues.push(value); update(); };
    function persist() {
      try { sessionStorage.setItem(key,JSON.stringify([...stored.values()])); }
      catch { issue('無法在此分頁保存進度，分析期間請勿關閉網頁'); }
    }
    const remember = job => { stored.set(job.runId,job); persist(); };
    update();
    try {
      const deps = {...latest.current, issue, notify, remember};
      if (resume) resume.forEach(remember);
      const jobs = resume || await launchOpenBoards(await discover(),requested,selected,deps);
      if (!jobs.length) {
        const soccer = requested.length > 0 && requested.every(id => id === 'EPL' || id === 'UCL');
        notify(issues.length ? '未送出分析，請查看下方原因' : soccer ? noSoccerPrices : '目前沒有可分析的賽前盤口');
        return false;
      }
      const count = jobs.flatMap(j=>j.scopes).reduce((n,s)=>n+s.count,0);
      const report = () => notify('伺服器分析中，已回傳 ' + results.reduce((n,s)=>n+s.count,0) + ' / ' + count + ' 場');
      report();
      await openMapLimit(jobs,4,async job => {
        let failures = 0;
        for (;;) {
          try {
            const outcome = await readOpenJob(job,{...latest.current, issue});
            if (outcome) {
              stored.delete(job.runId);
              persist();
              results.push(...outcome);
              report();
              bump(n=>n+1);
              break;
            }
            failures = 0;
          } catch (e) {
            if (++failures > 3) { issue(message(e) + '，重新整理可接回進度'); break; }
          }
          await sleep(4000 * (failures + 1));
        }
      });
      const done = results.reduce((n,s)=>n+s.done,0);
      notify('分析回傳 ' + done + ' / ' + count + ' 場' + (count>done ? '，部分場次待核對' : ''));
      return done > 0;
    } catch (e) { issue(message(e)); notify('分析未完成'); return false; }
    finally { running.current = false; setBusy(false); bump(n=>n+1); }
  }, [discover]);

  useEffect(() => {
    if (!enabled) return;
    if (!resumed.current) {
      resumed.current = true;
      const jobs = savedJobs();
      if (jobs.length) void run([...new Set(jobs.flatMap(j=>j.scopes.map(s=>s.league)))],null,jobs);
    }
    const poll = () => { if (!document.hidden) void discover(); };
    void discover();
    const timer = setInterval(poll,45000);
    document.addEventListener('visibilitychange',poll);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange',poll); };
  },[enabled,discover,run]);
  // This notice describes one completed lookup, not the next Reader snapshot.
  useEffect(() => {
    if (busy || progress?.label !== noSoccerPrices || progress.issues.length) return;
    const timer = setTimeout(() => setProgress(value => value === progress ? null : value), 8000);
    return () => clearTimeout(timer);
  }, [busy, progress]);
  const callbacks = useMemo(()=>Object.fromEntries(ids.map(id=>[id,{
    refresh:()=>refresh(id),analyze:()=>run([id]),
  }])),[run,refresh]);
  const dates = useMemo(()=>Object.fromEntries(ids.map(id=>[id,
    openBoardScopes(inventory,[id]).map(s=>s.date)])),[inventory]);
  const scopes = useMemo(()=>Object.fromEntries(ids.map(id=>[id,{
    ...callbacks[id],dates:dates[id],loading:!inventory,error:inventory?.errors?.[id] || '',revision,busy,analyzing: busy && !!progress?.requested?.includes(id),
  }])),[dates,inventory,revision,busy,callbacks,progress]);
  return {scope:id=>scopes[id],run,busy,progress, dismiss:()=>setProgress(null)};
}

export function OpenBoardProgress({boards}) {
  const value = boards.progress;
  if (!value) return null;
  return <section className="noticeBox" role="status" style={{overflowWrap:'anywhere'}}>
    <strong>{value.requested.length === ids.length ? '全部聯盟' : value.requested.join('、')}｜{value.label}</strong>
    {value.results.length > 0 && <p>{value.results.map(s => s.league + ' ' + s.date.slice(5).replace('-', '/') + ' ' + s.done + '/' + s.count).join('　')}</p>}
    {value.issues.map(text=><p key={text}>{text}</p>)}
    {!boards.busy && <button className="secondary" onClick={boards.dismiss}>收起</button>}
  </section>;
}
