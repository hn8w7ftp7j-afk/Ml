import { gzipSync, gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import { durableDatabaseUrl } from './database-url.js';
import { analystDevices, sendPush } from './analysis-push.js';
import { loadAnalystSource } from './analyst-source.js';
import { sendReaderNotice } from './analyst-reader-alert.js';
import { buildAnalystReport } from './analyst-report.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const encoded = value => gzipSync(JSON.stringify(value), { level: 3 }).toString('base64');
const decoded = value => JSON.parse(gunzipSync(Buffer.from(value, 'base64')).toString());
let db;
const sqlClient = () => db ||= neon(durableDatabaseUrl());
const known = new Set(['NBA','MLB','NPB','KBO','CPBL','NHL','EPL','UCL']);

// Two current reports keep pagination consistent while the next scan commits.
// The underlying point-in-time and settlement ledgers remain authoritative.
export async function prepareMonitor(sql) {
  await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('analyst_reports_v1'))`,
    sql`CREATE TABLE IF NOT EXISTS analyst_reports_v1 (
      stamp timestamptz PRIMARY KEY, snapshot text NOT NULL, incidents jsonb NOT NULL)`,
    sql`CREATE TABLE IF NOT EXISTS analyst_daily_v1 (
      taipei_day date PRIMARY KEY, stamp timestamptz NOT NULL, digest text NOT NULL)`,
  ]);
}

// Reader diagnostics are event reports, not heartbeats. Silence alone does not
// establish an outage. Only report observations with recent device timestamps.
// Group by authenticated source and event time. An outbox replay cannot undo a
// later recovery. Never include device keys in alerts, persisted reports or logs.
const recent = 15 * 60000;
const lookback = 60 * 60000;
function soccerGap(events, league, now) {
  let baseline = false, inGap = false, episodes = 0, misses = 0, first = 0, lastGap;
  for (const e of events) {
    const { item, at } = e;
    if (!e.enabled) {
      baseline = inGap = false;
      episodes = misses = 0;
      continue;
    }
    if (item.state === 'synced') {
      baseline = item.rawGameCount > 0 && item.marketCount > 0;
      inGap = false;
      misses = 0;
      continue;
    }
    if (!baseline) continue;
    if (!inGap && now - at <= recent) episodes++;
    inGap = true;
    if (item.state === 'missing') {
      if (!misses++) first = at;
    } else misses = 0;
    lastGap = e;
  }
  const latest = events.at(-1);
  if (!lastGap || now - lastGap.at > recent) return;
  const sustained = misses >= 3 && latest.at - first >= 180000;
  if (!sustained && episodes < 2) return;
  const recovered = !inGap && baseline;
  const reason = sustained ? 'MISSING_AFTER_SYNC' : 'REPEATED_GAPS';
  return { code:'READER', observedAt:lastGap.created, id:'READER:' + league + ':' + reason,
    league, severity:recovered ? 'P2' : 'P1',
    title:league + (sustained ? ' 同步後連續未辨識到盤口' : ' 讀盤反覆中斷') + (recovered ? '，最近已再同步' : ''),
    detail:sustained ? '同一台 Reader 連續 ' + misses + ' 次未辨識到盤口，持續 ' + Math.floor((latest.at-first)/60000) + ' 分鐘。'
      : '同一台 Reader 近 15 分鐘有 ' + episodes + ' 次中斷，期間曾恢復同步。',
    action:'請核對足球分頁、原盤時間和 Reader 版本。沒有新報價時，保留的排名僅供查閱。' };
}

export function readerSignals(rows, now) {
  const streams = new Map(), alerts = new Map();
  for (const row of rows) {
    const at = Date.parse(row.created);
    if (!Number.isFinite(at) || at > now + 60000 || now - at > lookback) continue;
    for (const [league,item] of Object.entries(row.leagues || {})) {
      if (!known.has(league) || !item || item.state === 'idle') continue;
      const key = JSON.stringify([row.device_id, league]);
      if (!streams.has(key)) streams.set(key, {league, byTime:new Map()});
      const { byTime } = streams.get(key);
      if (!byTime.has(at)) byTime.set(at,{at,created:row.created,item,enabled:row.enabled !== 'false' && row.enabled !== false});
    }
  }
  for (const {league,byTime} of streams.values()) {
    const events = [...byTime.values()].sort((a,b)=>a.at-b.at);
    const { at, created, item } = events.at(-1);
    if (now - at > recent) continue;
    let alert;
    if (item.state === 'error' || item.state === 'disconnected') {
      const reason = /^[\w-]{1,80}$/.test(item.errorCode || '') ? item.errorCode : item.state;
      alert = { code:'READER', observedAt:created, id:'READER:' + league + ':' + reason, league, severity:'P1',
        title:league + ' Reader 最近回報異常', detail:new Date(created).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'}) + ' · ' + reason,
        action:'核對原盤和最近一次成功同步時間。確認前不要沿用舊盤。' };
    } else if (league === 'EPL' || league === 'UCL') {
      alert = soccerGap(events,league,now);
    }
    const prev = alerts.get(league);
    if (alert && (!prev || alert.severity < prev.severity ||
      alert.severity === prev.severity && Date.parse(alert.observedAt) > Date.parse(prev.observedAt))) alerts.set(league,alert);
  }
  return [...alerts.values()];
}

export async function readSignals(sql, now) {
  // Fetch only the small counters used above. Full diagnostics can contain
  // dozens of frames per report. Only a previous success can anchor a gap.
  const reports = await sql`SELECT device_id, payload->>'createdAt' AS created, payload->>'autoEnabled' AS enabled,
    (SELECT jsonb_object_agg(k, jsonb_build_object('state',v->'state','errorCode',v->'errorCode',
      'rawGameCount',v->'rawGameCount','marketCount',v->'marketCount'))
      FROM jsonb_each(payload->'leagues') AS l(k,v)) AS leagues
    FROM sports_reader_diagnostics_v1 WHERE received_at >= NOW() - INTERVAL '61 minutes'
    AND expires_at > NOW() ORDER BY received_at DESC LIMIT 600`;
  return readerSignals(reports, now);
}

export async function computeReport(sql, now) {
  const [source, alerts] = await Promise.all([
    loadAnalystSource({ now, days:30 }), readSignals(sql, now).catch(() => null),
  ]);
  if (!alerts) source.issues.push('READER_DIAGNOSTICS_UNAVAILABLE');
  const report = buildAnalystReport(source, { now });
  if (alerts?.length) {
    report.alerts.push(...alerts);
    report.alerts.sort((a,b) => a.severity.localeCompare(b.severity));
    report.suggestions.unshift('先檢查 ' + alerts.map(a=>a.league).join('、') + ' 的 Reader 回報，核對盤口時間再採用分析。');
  }
  return report;
}

export function nextIncidents(alerts, previous, stamp) {
  return Object.fromEntries(alerts.map(a => {
    const id = hash(a.severity + ':' + a.id);
    return [id, previous?.[id] || stamp];
  }));
}

// A group of simultaneous new alerts produces one generic lock-screen message.
// The sendPush lease deduplicates per device, retrying transient delivery errors.
export async function notify(incidents, alerts, devices = analystDevices, send = sendPush) {
  const reader = alerts.filter(a=>a.code==='READER');
  const general = { ...incidents };
  for (const a of reader) delete general[hash(a.severity + ':' + a.id)];
  const groups = new Map(reader.map(a=>[Math.floor(Date.parse(a.observedAt)/900000),a.observedAt]));
  const attempts = await Promise.allSettled([
    notifyGeneral(general,devices,send),
    ...[...groups.values()].map(createdAt => sendReaderNotice(Date.parse(createdAt),devices,send)),
  ]);
  return attempts.reduce((sum,r)=>({
    sent:sum.sent+(r.value?.sent || 0), failed:sum.failed+(r.value?.failed ?? 1)
  }),{sent:0,failed:0});
}

async function notifyGeneral(incidents, devices, send) {
  const batch = Object.values(incidents).sort().at(-1);
  if (!batch) return { sent:0, failed:0 };
  const pending = await devices();
  const results = await Promise.allSettled(pending.map(({id}) => send(id, {
    title:'AI 分析師中心', body:'有異常需要核對，請開啟復盤查看原因與建議。',
    tag:'analyst-' + batch, url:'/analyst',
  }, 'analyst:' + id + ':' + batch)));
  return { sent:results.filter(r=>r.value?.status === 'sent').length,
    failed:results.filter(r=>r.status === 'rejected' || r.value?.status === 'expired').length };
}

// Only aggregate diagnostics for private operations and scheduled reports.
// No money amounts, contracts, team names, raw payloads, credentials or device IDs.
export function monitorStats(report, delivery, incidents) {
  const pick = ({games,reviewed,pending,partial,settled,evCount,lossStreak,roi}) =>
    ({games,reviewed,pending,partial,settled,evCount,lossStreak,roiPct:Number.isFinite(roi) ? +(100*roi).toFixed(2) : null});
  const counts = {}, pendingReasons = {};
  for (const game of report.games) for (const item of game.records) {
    if (!item.reason || item.status==='SETTLED' || Date.parse(report.generatedAt)-Date.parse(game.startTime)<86400000) continue;
    const code = game.league + '/' + item.reason;
    pendingReasons[code] = (pendingReasons[code] || 0) + 1;
  }
  for (const a of report.alerts) {
    const key = [a.severity,a.code,known.has(a.league) ? a.league : ''].filter(Boolean).join('/');
    counts[key] = 1 + (counts[key] || 0);
  }
  return { at:report.generatedAt, day:pick(report.lastDay), week:pick(report.lastWeek), month:pick(report.summary),
    analyses:report.summary.analysisCount, evaluated:report.summary.analysisSettled,
    sources:report.alerts.filter(a=>a.code==='SOURCE' && /^(NBA |足球|棒球|READER_)/.test(a.detail)).map(a=>a.detail.slice(0,42)),
    counts, pendingReasons, newAlerts:Object.values(incidents).filter(x=>x === report.generatedAt).length,
    markets:report.markets.filter(m=>m.settled && known.has(m.league)).sort((a,b)=>b.settled-a.settled).slice(0,12)
      .map(m=>[m.league,String(m.label).slice(0,20),m.settled,pick(m).roiPct,m.evCount]),
    push:delivery };
}

export async function runMonitor({sql = sqlClient(), now = Date.now(), compute = computeReport, deliver = notify} = {}) {
  await prepareMonitor(sql);
  const report = await compute(sql, now);
  const stamp = report.generatedAt;
  const [last] = await sql`SELECT stamp, incidents FROM analyst_reports_v1 ORDER BY stamp DESC LIMIT 1`;
  if (last && +new Date(last.stamp) >= now) return { skipped:true };
  const incidents = nextIncidents(report.alerts, last?.incidents, stamp);
  const digest = encoded({ ...report, games:undefined });
  const [,saved] = await sql.transaction([
    sql`SELECT pg_advisory_xact_lock(hashtext('analyst_reports_v1'))`,
    sql`INSERT INTO analyst_reports_v1 (stamp,snapshot,incidents)
      SELECT ${stamp}::timestamptz, ${encoded(report)}, ${JSON.stringify(incidents)}::jsonb
      WHERE (SELECT max(stamp) FROM analyst_reports_v1) IS NOT DISTINCT FROM ${last?.stamp ?? null}::timestamptz
      ON CONFLICT DO NOTHING RETURNING stamp`,
    sql`DELETE FROM analyst_reports_v1 WHERE stamp NOT IN (SELECT stamp FROM analyst_reports_v1 ORDER BY stamp DESC LIMIT 2)`,
    sql`INSERT INTO analyst_daily_v1 (taipei_day, stamp, digest)
      SELECT (stamp AT TIME ZONE 'Asia/Taipei')::date, stamp, ${digest} FROM analyst_reports_v1
      WHERE stamp=${stamp} AND (stamp AT TIME ZONE 'Asia/Taipei')::time >= TIME '09:00'
      ON CONFLICT DO NOTHING`,
    sql`DELETE FROM analyst_daily_v1 WHERE taipei_day < (NOW() AT TIME ZONE 'Asia/Taipei')::date - 90`,
  ]);
  if (!saved.length) return { skipped:true };
  const delivery = await deliver(incidents,report.alerts).catch(() => ({sent:0,failed:1}));
  return monitorStats(report, delivery, incidents);
}

export function reportPage(report, offset, cronAt, now) {
  const games = [];
  let bytes = 0;
  for (const game of report.games.slice(offset,offset+100)) {
    bytes += Buffer.byteLength(JSON.stringify(game));
    if (bytes > 3000000 && games.length) break;
    games.push(game);
  }
  const end = offset + games.length;
  return { ok:true, serverTime:new Date(now).toISOString(), cronAt, nextOffset:end < report.games.length ? end : null,
    report:{ ...report, games } };
}

export async function readMonitor({offset=0,at=null,now=Date.now(),sql=sqlClient()}={}) {
  await prepareMonitor(sql);
  const [last] = await sql`SELECT stamp,snapshot FROM analyst_reports_v1
    WHERE ${at}::timestamptz IS NULL OR stamp=${at}::timestamptz ORDER BY stamp DESC LIMIT 1`;
  if (at && !last) return null;
  const cronAt = last ? new Date(last.stamp).toISOString() : null;
  // A foreground request must never publish, send notifications, or make a
  // stopped cron appear healthy. Before the first run compute a read-only view.
  const report = last ? decoded(last.snapshot) : await computeReport(sql,now);
  const page = reportPage(report,offset,cronAt,now);
  if (!last && page.nextOffset !== null) {
    // Until the first durable snapshot there is nothing to pin a second
    // request to. Keep the first page visible and never mix two reports.
    page.nextOffset = null;
    page.issues = ['首份排程報告建立後，即可載入其餘場次。'];
  }
  return page;
}
