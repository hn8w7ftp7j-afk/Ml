import { useEffect, useMemo, useState } from 'react';
import { BET_PERIODS, filterBetLedgerByPeriod } from '../../lib/bet-stats.js';
import { loadNbaPerformanceLedger } from '../../lib/performance-ledger-client.js';
import { NbaGivingScoreBreakdown } from './bet-analysis-evidence.js';

// The NBA records tab only loads one board date. Read the complete native
// ledger on demand before applying the same registration-date filter.
function LookupResult({ request, period }) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    let mounted = true;
    const controller = new AbortController();
    loadNbaPerformanceLedger(async (url, options, timeout) => {
      const timer = setTimeout(() => controller.abort(), timeout);
      try { return await request(url, { ...options, signal: controller.signal }); }
      finally { clearTimeout(timer); }
    }).then(page => {
      if (mounted) setResult(page);
    }).catch(() => {
      if (mounted) setResult({ failed: true });
    });
    return () => { mounted = false; controller.abort(); };
  }, [request]);
  const bets = useMemo(() => result?.bets && filterBetLedgerByPeriod(result.bets, period), [result, period]);
  if (!result) return <p role="status">正在讀取完整 NBA 帳本…</p>;
  if (result.failed) return <p role="alert">未能完整讀取 NBA 帳本，請重新查詢。</p>;
  return <>
    {result.pagination.invalidRecords > 0 && <p role="alert">有 {result.pagination.invalidRecords} 筆無法核對的紀錄，已排除。</p>}
    <NbaGivingScoreBreakdown bets={bets} scope={period} inline/>
  </>;
}

export function NbaGivingScoreLookup({ records, date, request }) {
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState('ALL');
  const [refresh, setRefresh] = useState(0);
  // Invalidate when the user cancels, restores or settles a record, but not
  // on every identical 30-second readback from the one-day ledger.
  const key = JSON.stringify([date, refresh, records.map(r => [r.id, r.status, r.settlement?.status])]);
  return <div className="nbaGivingLookup">
    <button type="button" className="mini secondary" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? '收起全場讓分隊 S 統計' : '查看全場讓分隊 S 統計'}
    </button>
    {open && <>
      <div className="nbaGivingControls">
        <label>台灣登記日<select value={period} onChange={event => setPeriod(event.currentTarget.value)}>
          {BET_PERIODS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
        <button type="button" className="mini secondary" onClick={() => setRefresh(n => n + 1)}>重新查詢</button>
      </div>
      <LookupResult key={key} request={request} period={period}/>
    </>}
  </div>;
}
