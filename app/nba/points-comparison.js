'use client';

import { useEffect, useState } from 'react';

const rate = n => n == null ? '—' : (n * 100).toFixed(2) + '%';
const cash = n => n == null ? '—' : n.toLocaleString('zh-TW', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const toDate = n => new Date(n).toISOString().slice(0, 10);
const shift = (date, weeks) => toDate(Date.parse(date + 'T00:00:00Z') + weeks * 7 * 86400000);

function Stats({ rows, watch = false }) {
  const oldKey = watch ? 'observePrevious' : 'previous';
  const newKey = watch ? 'observeCurrent' : 'current';
  return <div style={{ overflowX: 'auto' }}>
    <table style={{ width: '100%', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
      <thead><tr><th>期間</th><th>模型</th><th>注數</th><th>贏／已結</th><th>待結</th><th>勝率</th><th>淨額（元）</th></tr></thead>
      <tbody>{rows.flatMap(row => [oldKey, newKey].map((key, index) => {
        const value = row[key];
        return <tr key={(row.date || 'week') + key}>
          {index === 0 && <th rowSpan={2} scope="rowgroup">{row.date ? row.date.slice(5).replace('-', '/') : '整週'}</th>}
          <td>{index ? '新版' : '舊版'}</td><td>{value.bets}</td><td>{value.wins}／{value.settled}</td><td>{value.pending}</td>
          <td>{rate(value.rate)}</td><td>{cash(value.net)}</td>
        </tr>;
      }))}</tbody>
    </table>
  </div>;
}

function ComparisonWeek({ date }) {
  const [day, setDay] = useState(date);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    async function read() {
      try {
        const res = await fetch('/api/nba/points-comparison?date=' + encodeURIComponent(day), {
          credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
        });
        const body = await res.json();
        if (!res.ok || body.ok !== true || body.report?.range?.date !== day) {
          throw new Error(res.status === 401 ? '請重新登入後查詢。' : '本週資料尚未核對完成，請稍後重試。');
        }
        if (!controller.signal.aborted) setData({ day, report: body.report });
      } catch (error) {
        if (!controller.signal.aborted) setData({ day, error: error.message === '請重新登入後查詢。' ? error.message : '本週資料暫時無法核對，請稍後重試。' });
      }
    }
    read();
    return () => controller.abort();
  }, [day, refresh]);
  const report = data?.day === day ? data.report : null;
  const days = report?.days.filter(d => d.date === day || d.previous.bets || d.current.bets || d.observePrevious.bets || d.observeCurrent.bets);
  return <>
    <div className="rankingViewTabs">
      <button type="button" onClick={() => setDay(shift(day, -1))}>上一週</button>
      <button type="button" onClick={() => setDay(date)}>所選賽事週</button>
      <button type="button" onClick={() => setDay(shift(day, 1))}>下一週</button>
      <button type="button" onClick={() => setRefresh(n => n + 1)}>更新</button>
    </div>
    {data?.day !== day ? <p role="status">正在核對 {day} 所在週的雙版紀錄…</p> :
      data.error ? <p role="alert" className="errorBox">{data.error}</p> : <>
        <p>{report.range.from} 至 {report.range.through}（台北）｜共 {report.pairedMarkets} 個同盤市場，{report.verifiedMarkets} 個已核對賽果</p>
        {report.invalidGames > 0 && <p role="alert">另有 {report.invalidGames} 場資料不一致，已排除。</p>}
        {!report.pairedMarkets ? <p className="muted">這週還沒有保存兩版同時分析的賽前盤口。舊紀錄不會回填成新版預測。</p> : <>
          <Stats rows={[report.week, ...days]} />
          <details><summary>上半場大分｜獨立觀察</summary>
            <p className="muted">以下為達標後的模擬結果，未列入上表。</p>
            <Stats rows={[report.week, ...days]} watch />
          </details>
        </>}
      </>}
    <p className="muted">比較同一批賽前入庫盤口。舊版用原預測，新版用比分誤差加權。兩版依各自首次達到 S ≥ 7.2、W 和 R 為正的盤口計算，同場同市場同方向只記一次。上半場大分單獨觀察。</p>
    <p className="muted">每注模擬 10,000 元，按有效本金退水 1.5%。勝率為全贏和部分贏的筆數除以已結注數，含走水。僅計入前瞻驗證已核對的賽果，與實際下注帳本分開。</p>
  </>;
}

export default function NbaPointsComparison({ date }) {
  const [open, setOpen] = useState(false);
  return <details className="rankingDetails" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>NBA 新舊模型比較｜每日與每週</summary>
    {open && date && <ComparisonWeek key={date} date={date} />}
  </details>;
}
