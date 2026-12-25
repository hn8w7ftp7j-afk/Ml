'use client';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { nbaManualRecordStats } from '../../lib/nba/manual-bet-stats.js';
import { nbaBetRevisionFields, readNbaBetRetries, storeNbaBetRetries, stageNbaBetRetry, clearNbaBetRetry } from '../../lib/nba/manual-bet-retry.js';
import { NbaBetAnalysisEvidence } from './bet-analysis-evidence.js';
import { NbaGivingScoreLookup } from './giving-score-lookup.js';
import { summarizeHighScoreBets } from '../../lib/league-bet-status.js';
const Ledger = createContext(null);
const noRecords = [];
export function useNbaBetLedger() {
  return useContext(Ledger);
}
const marketNames = { fullTotal: '全場大小', fullRunline: '全場讓分', firstHalfTotal: '上半大小', firstHalfRunline: '上半讓分' };
const key = value => [value.date, value.gameId, value.marketKey, value.side].join('|');
const pick = value => value.side === 'over' ? '大分' : value.side === 'under' ? '小分' : `${value[value.side]} ${value.side === value.lineSide ? '讓分' : '受讓'}`;
const results = { WIN: '全贏', LOSS: '全輸', PARTIAL_WIN: '部分贏', PARTIAL_LOSS: '部分輸', PUSH: '走水' };
const money = value => value.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
async function request(url, options = {}) {
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000), ...options });
  const result = await response.json();
  if (!response.ok || result.ok !== true) throw Object.assign(new Error(result.error || '永久紀錄讀寫失敗。'), { status: response.status });
  return result;
}
function useNbaReminder({ date, records, ledgerStatus, attempts, candidates, analysisReady,
  boardReady, quotesCurrent, onHighScoreStatusChange, byDate = false }) {
  const confirmedKeys = new Set(records.filter(record => record.status !== 'CANCELLED').map(key));
  const candidateKey = candidate => key({ date: byDate ? candidate.game.taipeiDate : date, gameId: candidate.game.id, marketKey: candidate.marketKey, side: candidate.side });
  const awaitingReceipt = candidates.some(candidate => attempts.has(candidateKey(candidate)));
  const summary = summarizeHighScoreBets(candidates, {
    analysisReady: boardReady && analysisReady,
    ledgerReady: ledgerStatus === 'ready' && !awaitingReceipt,
    isRecorded: candidate => confirmedKeys.has(candidateKey(candidate)),
  });
  if (summary.total > 0 && !quotesCurrent && ['unbet', 'all_bet'].includes(summary.state)) summary.label += '｜盤口待更新';
  const callback = useRef(onHighScoreStatusChange); callback.current = onHighScoreStatusChange;
  const published = useRef('');
  useEffect(() => {
    const next = { league: 'NBA', date, ...summary };
    const signature = JSON.stringify(next);
    if (!callback.current || published.current === signature) return;
    published.current = signature; callback.current(next);
  }, [date, summary.state, summary.label, summary.total, summary.unbet, summary.recorded]);
}

// Each open date has its own existing durable ledger, retry journal and write
// lock. Only the read view spans dates. The history tab uses its own day.
function LedgerSnapshot({ publish }) {
  const ledger = useNbaBetLedger();
  useEffect(() => {
    publish(ledger.date, ledger);
  }, [publish, ledger.date, ledger.status, ledger.records, ledger.pending, ledger.failed,
    ledger.error, ledger.settlementNotice]);
  useEffect(() => () => publish(ledger.date, null), [publish, ledger.date]);
  return null;
}
function NbaOpenLedgers({ date, openDates, archiveDate, active, children, ...reminder }) {
  const [snapshots, setSnapshots] = useState(new Map());
  const publish = useCallback((day, value) => setSnapshots(previous => {
    const next = new Map(previous);
    if (value) next.set(day, value);
    else next.delete(day);
    return next;
  }), []);
  const days = [...new Set([...openDates, ...(archiveDate ? [archiveDate] : [])])];
  const byDate = new Map(days.map(day => [day, snapshots.get(day)]));
  const ledgers = openDates.map(day => byDate.get(day)).filter(Boolean);
  const records = ledgers.flatMap(ledger => ledger.records);
  const attempts = new Map(ledgers.flatMap(ledger => [...ledger.attempts]));
  const status = ledgers.some(ledger => ledger.status === 'failed') ? 'failed'
    : ledgers.length === openDates.length && ledgers.every(ledger => ledger.status === 'ready') ? 'ready' : 'loading';
  useNbaReminder({ ...reminder, date, records, ledgerStatus: status, attempts, byDate: true });
  return <>
    {days.map(day => <NbaBetRecordProvider key={day} active={active} date={day}>
      <LedgerSnapshot publish={publish}/>
    </NbaBetRecordProvider>)}
    <Ledger.Provider value={{ date: archiveDate || date, byDate, records, attempts, status,
      load: () => Promise.all(ledgers.map(ledger => ledger.load())),
      pending: new Set(ledgers.flatMap(ledger => [...ledger.pending])),
      settling: ledgers.some(ledger => ledger.settling) }}>
      {children}
    </Ledger.Provider>
  </>;
}
export function NbaBetRecordProviders(props) {
  return Array.isArray(props.openDates) ? <NbaOpenLedgers {...props}/> : <NbaBetRecordProvider {...props}/>;
}
export function NbaBetRecordProvider({ date, active, candidates = [], analysisReady = true, boardReady = true, quotesCurrent = true, onHighScoreStatusChange, children }) {
  const [records, setRecords] = useState([]), [status, setStatus] = useState('loading');
  const [recordsDate, setRecordsDate] = useState('');
  const [error, setError] = useState(''), [pending, setPending] = useState(new Set()), [failed, setFailed] = useState(new Set());
  const [settlementNotice, setSettlementNotice] = useState('');
  const revision = useRef(0), writeRevision = useRef(0), inFlight = useRef(new Set());
  const attempts = useRef(new Map());
  const deferredRead = useRef(null);
  const dateRef = useRef(date); dateRef.current = date;
  const settlementKey = `${date}|settle`;
  const settling = pending.has(settlementKey);
  const ledgerStatus = recordsDate === date ? status : 'loading';
  const statusRef = useRef(ledgerStatus); statusRef.current = ledgerStatus;
  const load = useCallback(async ({ background = false } = {}) => {
    // A refresh must not invalidate an in-flight durable save or settlement.
    if ([...inFlight.current].some(identity => identity.startsWith(`${date}|`))) {
      if (!background) deferredRead.current = date;
      return;
    }
    deferredRead.current = null;
    const current = ++revision.current, writes = writeRevision.current;
    const matches = () => current === revision.current && writes === writeRevision.current && dateRef.current === date;
    if (!background || statusRef.current !== 'ready') setStatus('loading');
    setError('');
    try {
      const result = await request(`/api/nba/bet-records?date=${encodeURIComponent(date)}`);
      if (!Array.isArray(result.records) || result.records.some(row => !row?.id || row.date !== date || !row.gameId
        || !marketNames[row.marketKey] || !row.side || !['OPEN', 'CANCELLED'].includes(row.status))) {
        throw new Error('下注帳本日期或紀錄不完整，請重新同步。');
      }
      if (matches()) {
        for (const record of result.records) {
          if (attempts.current.delete(key(record))) clearNbaBetRetry(record);
        }
        storeNbaBetRetries(date, attempts.current);
        setRecords(result.records); setRecordsDate(date); setStatus('ready');
      }
    } catch (cause) { if (matches()) { setError(cause.message); setRecordsDate(date); setStatus('failed'); } }
  }, [date]);
  useEffect(() => {
    for (const attempt of readNbaBetRetries(date)) attempts.current.set(key(attempt), attempt);
    setRecords([]); setRecordsDate(''); setStatus('loading'); setFailed(new Set()); setSettlementNotice('');
    void load();
    return () => { revision.current++; deferredRead.current = null; };
  }, [date, load]);
  useEffect(() => {
    const refresh = () => { if (document.visibilityState !== 'hidden') void load({ background: true }); };
    const timer = setInterval(refresh, 30000);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load]);
  const currentRecords = recordsDate === date ? records : noRecords;
  useNbaReminder({ date, records: currentRecords, ledgerStatus, attempts: attempts.current,
    candidates, analysisReady, boardReady, quotesCurrent, onHighScoreStatusChange });
  async function save(entry) {
    const payload = { date, gameId: entry.game.id, marketKey: entry.marketKey, side: entry.side,
      away: entry.away, home: entry.home, startTime: entry.game.startTime,
      line: entry.line, lineSide: entry.lineSide ?? null, water: entry.water, stake: 10000, alreadyPlaced: true,
      ...nbaBetRevisionFields(entry.analysisRevision) };
    const identity = key(payload);
    if (records.some(row => key(row) === identity)) return;
    return mutate(attempts.current.get(identity) || payload, identity);
  }
  async function changeStatus(record, action) { return mutate({ action, id: record.id }, key(record)); }
  // A date switch can invalidate the POST response while the replacement GET
  // is blocked by that same write. Drain one read only after the last writer.
  function finishWrite(identity) {
    inFlight.current.delete(identity);
    setPending(new Set(inFlight.current));
    if (dateRef.current === date && deferredRead.current === date
      && ![...inFlight.current].some(value => value.startsWith(`${date}|`))) {
      void load({ background: true });
    }
  }
  async function settle() {
    // Settlement returns a whole-day snapshot. Serialize it against writes on that date.
    if (ledgerStatus !== 'ready' || dateRef.current !== date || [...inFlight.current].some(identity => identity.startsWith(`${date}|`))) return;
    const current = revision.current; writeRevision.current++; inFlight.current.add(settlementKey);
    setPending(new Set(inFlight.current)); setError(''); setSettlementNotice('');
    try {
      const result = await request('/api/nba/bet-records', { method: 'POST', signal: AbortSignal.timeout(60000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'settle', date }) });
      if (current === revision.current && dateRef.current === date) {
        if (!Array.isArray(result.records) || !result.summary) throw new Error('結算回傳格式不完整，請重新同步帳本。');
        setRecords(result.records);
        setSettlementNotice(`本次處理 ${result.summary.checked} 筆，已結算 ${result.summary.settled} 筆；未完賽或尚待官方確認的紀錄仍保留待結算${result.summary.deferred ? `，另 ${result.summary.deferred} 筆將於下次核對` : ''}。`);
      }
    } catch (cause) { if (current === revision.current && dateRef.current === date) setError(cause.message); }
    finally { finishWrite(settlementKey); }
  }
  async function mutate(payload, identity) {
    if (ledgerStatus !== 'ready' || dateRef.current !== date || inFlight.current.has(settlementKey) || inFlight.current.has(identity)) return;
    const current = revision.current; writeRevision.current++; inFlight.current.add(identity);
    setPending(new Set(inFlight.current)); setError('');
    if (!payload.action) {
      attempts.current.set(identity, payload);
      storeNbaBetRetries(date, attempts.current);
      stageNbaBetRetry(payload);
    }
    try {
      const result = await request('/api/nba/bet-records', { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      if (!result.record?.id || result.persistence !== 'durable_database' || key(result.record) !== identity
        || !['OPEN', 'CANCELLED'].includes(result.record.status)
        || (payload.action && (result.record.id !== payload.id || result.record.status !== (payload.action === 'cancel' ? 'CANCELLED' : 'OPEN')))) {
        throw new Error('未取得這筆下注的永久保存確認，請重新讀取紀錄。');
      }
      if (attempts.current.delete(identity)) {
        clearNbaBetRetry(result.record);
        storeNbaBetRetries(date, attempts.current);
      }
      if (current === revision.current && dateRef.current === date) {
        setRecords(old => [result.record, ...old.filter(row => key(row) !== identity)]);
        setFailed(old => new Set([...old].filter(value => value !== identity)));
      }
    } catch (cause) {
      if (cause.status === 400 && attempts.current.delete(identity)) {
        clearNbaBetRetry(payload);
        storeNbaBetRetries(date, attempts.current);
      }
      // An interrupted response is not proof of a failed write. Re-read the
      // server ledger without automatically re-submitting any transaction.
      if (!payload.action && cause.status !== 400 && current === revision.current && dateRef.current === date) deferredRead.current = date;
      if (current === revision.current && dateRef.current === date) { setError(cause.message); setFailed(old => new Set([...old, identity])); }
    }
    finally { finishWrite(identity); }
  }
  return <Ledger.Provider value={{ date, records: currentRecords, status: ledgerStatus, error, load, save, changeStatus, pending, failed, attempts: attempts.current, settle, settling, settlementNotice }}>
    {error && active && <div className="errorBox" role="alert">{error}</div>}{children}
  </Ledger.Provider>;
}
export function NbaBetRecordButton({ entry, allowNew = true, readOnly = false }) {
  const scope = useNbaBetLedger();
  const ledger = scope.byDate ? scope.byDate.get(entry.game.taipeiDate || entry.date) : scope;
  if (!ledger) return <span role="status">帳本同步中…</span>;
  const identity = key({ ...entry, gameId: entry.game.id, date: ledger.date });
  const recorded = ledger.records.find(row => key(row) === identity);
  const saving = ledger.pending.has(identity);
  const cancelled = recorded?.status === 'CANCELLED';
  const retry = !recorded && ledger.attempts.get(identity);
  const incompleteOriginal = entry.previousAnalysis && (!entry.line || !Number.isFinite(entry.water)
    || entry.water <= 0 || entry.water > 5 || (entry.marketKey.endsWith('Runline') && !['away', 'home'].includes(entry.lineSide)));
  const missingRevision = entry.awaitingQuote && (!entry.previousAnalysis || !nbaBetRevisionFields(entry.analysisRevision).analysisRevision);
  const missing = !recorded && !retry && (readOnly || !allowNew || incompleteOriginal || missingRevision);
  const failed = ledger.failed.has(identity);
  const unavailable = ledger.status !== 'ready';
  let actionLabel = entry.awaitingQuote && entry.previousAnalysis ? '補登已下的原盤' : '紀錄實際下注';
  if (saving) actionLabel = '儲存中…';
  else if (ledger.status === 'loading') actionLabel = '帳本同步中…';
  else if (ledger.status !== 'ready') actionLabel = '帳本待同步';
  else if (cancelled) actionLabel = '重新紀錄下注';
  else if (recorded) actionLabel = '取消下注';
  else if (retry) actionLabel = '依原盤重試';
  else if (ledger.failed.has(identity)) actionLabel = '記錄失敗｜重試';
  return <div className="nbaRecordAction">
    {missing && <span className="nbaReceiptState" role="status">{saving ? '儲存中…' : unavailable ? actionLabel
      : incompleteOriginal ? '原盤口或水位不完整，無法登記'
      : missingRevision ? '上次分析尚未確認保存，暫不能補登'
      : failed ? '儲存失敗，查無已保存紀錄' : '查無已保存紀錄'}</span>}
    {entry.previousAnalysis && !recorded && !retry && !missing && !saving && !unavailable &&
      <span className="nbaReceiptState">按上次分析登記｜{entry.line}・水位 {entry.water.toFixed(3)}</span>}
    {recorded && <div className="nbaSavedBet">
      <strong className={`nbaBetStatus ${cancelled ? 'cancelled' : 'recorded'}`}>{cancelled ? '已取消' : '已下注 ✓'}</strong>
      <span>原下注盤口｜{marketNames[recorded.marketKey]}｜{pick(recorded)} {recorded.line}</span>
      <small>下注水位 {recorded.water}｜{recorded.stake.toLocaleString('zh-TW')} 元</small>
      <NbaBetAnalysisEvidence bet={recorded} compact/>
    </div>}
    {retry && !saving && <div className="nbaSavedBet"><strong>紀錄待確認</strong><span>{marketNames[retry.marketKey]}｜{pick(retry)} {retry.line}</span><small>原水位 {retry.water}</small></div>}
    {!readOnly && !missing && <button className={`mini ${ledger.status !== 'ready' ? 'secondary' : recorded && !cancelled ? 'cancel' : 'green'}`} title={cancelled ? '恢復原本的 10,000 元紀錄與原盤口、水位，不會送單' : recorded ? '只取消網站紀錄，不會撤銷實際下注' : '保存你已自行完成的下注；每筆固定 10,000 元，不會送單'} disabled={ledger.status !== 'ready' || ledger.settling || saving} onClick={() => recorded ? ledger.changeStatus(recorded, cancelled ? 'restore' : 'cancel') : ledger.save(entry)}>{actionLabel}</button>}
    {readOnly && !missing && (saving || unavailable) && <span className="nbaReceiptState">{actionLabel}</span>}
    {ledger.status === 'failed' && <button className="mini secondary" onClick={ledger.load}>重新同步帳本</button>}
  </div>;
}
export function NbaBetRecords() {
  const scope = useNbaBetLedger();
  const ledger = scope.byDate ? scope.byDate.get(scope.date) : scope;
  if (!ledger) return <p role="status">帳本同步中…</p>;
  const stats = nbaManualRecordStats(ledger.records);
  const unresolved = [...ledger.attempts.values()].filter(attempt => attempt.date === ledger.date
    && !ledger.records.some(record => key(record) === key(attempt)));
  const writePending = [...ledger.pending].some(identity => identity.startsWith(`${ledger.date}|`));
  return <section className="panel" aria-label="NBA 下注紀錄"><div className="panelHead"><h2>NBA｜下注紀錄</h2><div><button className="mini secondary" disabled={writePending || ledger.status !== 'ready'} onClick={ledger.settle}>{ledger.settling ? '核對官方賽果中…' : '核對賽果並結算'}</button><button className="mini secondary" onClick={ledger.load}>重新讀取</button></div></div>
    <p>{ledger.date}｜每筆固定 10,000 元｜{ledger.status === 'ready' ? `已結算 ${stats.settled} 筆｜待結算 ${stats.pending} 筆` : '帳本尚未完成同步'}</p>
    {ledger.status === 'ready' && <p>實際紀錄：{stats.wins} 贏／{stats.losses} 輸／{stats.pushes} 走水｜勝率 {stats.winRate == null ? '—' : `${(stats.winRate * 100).toFixed(2)}%`}｜損益 {money(stats.profit)} 元｜ROI {stats.roi == null ? '—' : `${(stats.roi * 100).toFixed(2)}%`}</p>}
    <details className="rankingDetails"><summary>紀錄與結算說明</summary><p>僅記錄已自行完成的下注，不會送單。勝率按正負結算筆數計算，走水與取消紀錄不計；損益依保存的原盤口、水位及有效輸贏金額 1.5% 退水。本人申報紀錄不列入模型驗證樣本。</p></details>
    <NbaGivingScoreLookup records={ledger.records} date={ledger.date} request={request}/>
    {ledger.settlementNotice && <p role="status">{ledger.settlementNotice}</p>}
    {ledger.error && <p className="errorBox" role="alert">{ledger.error}</p>}
    {unresolved.length > 0 && <section aria-label="待確認的網站紀錄">
      <h3>待確認 {unresolved.length} 筆</h3>
      <p className="muted">尚未計入績效。請先核對原盤口與水位，重試只會保存網站紀錄。</p>
      {unresolved.map(attempt => <div className="nbaArchivedRecord" key={key(attempt)}>
        <strong>{attempt.away}（客）@ {attempt.home}（主）</strong>
        <NbaBetRecordButton allowNew={false} entry={{ ...attempt, game: { id: attempt.gameId } }}/>
      </div>)}
    </section>}
    {ledger.records.map(record => <div className="nbaArchivedRecord" key={record.id}><strong>{record.away}（客）@ {record.home}（主）</strong><p>{marketNames[record.marketKey]}｜{pick(record)}｜{record.line}｜水位 {record.water}</p><p>實際金額 {record.stake.toLocaleString('zh-TW')} 元｜{record.status === 'CANCELLED' ? '已取消紀錄' : '已下注 ✓'}</p>
      <NbaBetAnalysisEvidence bet={record}/>
      {record.settlement && <p>{results[record.settlement.result]}｜{record.settlement.scores.period === 'FIRST_HALF' ? '上半' : '全場含延長'}比分 {record.settlement.scores.away}：{record.settlement.scores.home}｜損益 {money(record.settlement.profit)} 元｜退水 {money(record.settlement.rebate)} 元</p>}<button className={`mini ${record.status === 'CANCELLED' ? 'secondary' : 'cancel'}`} disabled={ledger.status !== 'ready' || ledger.settling || ledger.pending.has(key(record))} onClick={() => ledger.changeStatus(record, record.status === 'CANCELLED' ? 'restore' : 'cancel')}>{ledger.pending.has(key(record)) ? '保存中…' : record.status === 'CANCELLED' ? '重新紀錄下注' : '取消下注'}</button><small>保存時間 {new Date(record.recordedAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}{record.note ? `｜${record.note}` : ''}</small></div>)}
    {!ledger.records.length && !unresolved.length && <p>{ledger.status === 'loading' ? '帳本同步中…' : ledger.status === 'ready' ? '此日期尚無已記錄的下注。' : '帳本尚未同步完成。'}</p>}
  </section>;
}
