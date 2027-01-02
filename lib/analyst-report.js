// Read-only diagnostics. The source owns contract verification and settlement.
// Never infer a bet from a forecast, reprice a saved pick or alter eligibility.
const DAY = 86_400_000;
const roles = { GIVING: '讓分方', RECEIVING: '受讓方', PICKEM: '平手盤', OVER: '大分', UNDER: '小分' };
const finite = Number.isFinite;
const num = n => finite(n) ? n : null;
const sum = (rows, f) => rows.reduce((n, row) => n + f(row), 0);
const money = n => n.toLocaleString('zh-TW', { maximumFractionDigits: 2, signDisplay: 'exceptZero' });
const percent = n => (100 * n).toFixed(1) + '%';
const key = r => JSON.stringify([r.league, r.gameId]);
const bet = r => r.source === 'BET';
const settled = r => r.status === 'SETTLED';
const pregame = r => Date.parse(r.recordedAt) < Date.parse(r.startTime);
const time = r => Date.parse(r.settledAt);
const iso = ms => finite(ms) ? new Date(ms).toISOString() : null;

function group(rows, by) {
  const groups = new Map();
  for (const row of rows) {
    const k = by(row);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }
  return [...groups.values()];
}

function dimensions({ league, market, direction }) {
  const suffix = roles[direction];
  return { league, market, direction: direction ?? null, label: suffix ? market + ' · ' + suffix : market };
}

// Within the observation window, simultaneous settlements move the equity
// curve together. Only completely settled games can extend the loss run.
// A tied batch with mixed results can't establish an order within the batch.
function risk(bets, done) {
  const complete = group(bets, key).filter(g => g.every(settled));
  const result = { closedGames: complete.length, maxDrawdown: null, lossStreak: null };
  if (!done.length || !done.every(r => finite(time(r)))) return result;
  const batches = rows => group(rows.sort((a, b) => a.at - b.at), r => r.at);
  let equity = 0, peak = 0;
  result.maxDrawdown = 0;
  for (const batch of batches(done.map(r => ({ at: time(r), net: r.net })))) {
    equity += sum(batch, r => r.net);
    peak = Math.max(peak, equity);
    result.maxDrawdown = Math.max(result.maxDrawdown, peak - equity);
  }
  for (const batch of batches(complete.map(g => ({
    at: Math.max(...g.map(time)), net: sum(g, r => r.net),
  })))) {
    result.lossStreak = batch.every(g => g.net < 0) ? (result.lossStreak ?? 0) + batch.length : 0;
  }
  return result;
}

function summary(rows) {
  const games = group(rows, key), bets = rows.filter(bet), done = bets.filter(settled);
  const reviewed = games.filter(g => g.every(settled)).length;
  const partial = games.filter(g => g.some(settled) && !g.every(settled)).length;
  const stake = sum(done, r => r.stake), net = sum(done, r => r.net);
  const decided = done.filter(r => finite(r.winFraction) && finite(r.lossFraction) && !r.selfReported
    && r.winFraction + r.lossFraction > 0);
  const winMass = sum(decided, r => r.stake * r.winFraction);
  const lossMass = sum(decided, r => r.stake * r.lossFraction);
  const matched = done.filter(r => finite(r.ev));
  const expected = sum(matched, r => r.ev * r.stake);
  return {
    games: games.length, reviewed, partial, pending: games.length - reviewed - partial,
    recorded: bets.length, settled: done.length, stake: done.length ? stake : null,
    net: done.length ? net : null, roi: stake ? net / stake : null,
    decidedCount: decided.length, winRate: decided.length ? winMass / (winMass + lossMass) : null,
    selfReported: done.filter(r => r.selfReported).length,
    analysisCount: rows.length - bets.length, analysisSettled: rows.filter(r => !bet(r) && settled(r)).length,
    evCount: matched.length, expectedNet: matched.length ? expected : null,
    evNet: matched.length ? sum(matched, r => r.net) : null,
    meanEv: matched.length ? expected / sum(matched, r => r.stake) : null,
    ...risk(bets, done),
  };
}

function review(rows) {
  const row = rows.find(bet) ?? rows[0];
  const done = rows.filter(settled), tickets = done.filter(bet);
  const status = !done.length ? 'pending' : done.length === rows.length ? 'reviewed' : 'partial';
  const notes = [];
  if (tickets.length) {
    const matched = tickets.filter(r => finite(r.ev));
    notes.push('紀錄 ' + tickets.length + ' 筆，淨損益 ' + money(sum(tickets, r => r.net)));
    if (matched.length) {
      notes.push('其中 ' + matched.length + ' 筆有賽前 W，預期 ' + money(sum(matched, r => r.ev * r.stake))
        + '，實際 ' + money(sum(matched, r => r.net)));
    } else notes.push('缺少可核對的賽前 W，無法判斷預期落差');
    const worst = tickets.filter(r => r.net < 0).sort((a, b) => a.net - b.net)[0];
    if (worst) notes.push('先核對' + worst.market + ' ' + (worst.pick ?? '') + ' 的盤口與水位，單筆 ' + money(worst.net));
  }
  const forecasts = done.filter(r => !bet(r));
  if (forecasts.length) {
    const worst = forecasts.filter(r => finite(r.brier)).sort((a, b) => b.brier - a.brier)[0];
    notes.push('比對 ' + forecasts.length + ' 筆分析，不計實際損益');
    if (worst) notes.push('本場 Brier 誤差最大為' + worst.market + ' ' + (worst.pick ?? '') + '（' + worst.brier.toFixed(3) + '），需累積同類樣本再評估');
  }
  if (rows.some(r => r.status === 'MANUAL_REVIEW')) notes.push('有資料待人工核對，已排除該筆');
  if (rows.some(r => r.status === 'OPEN')) notes.push('尚有賽果或結算待確認');
  return {
    league: row.league, gameId: row.gameId, title: [row.away, row.home].map(v => v || '未識別').join(' @ '),
    startTime: row.startTime, status, review: notes.join('。'),
    settledAt: iso(Math.max(...done.map(time).filter(finite))),
    finalScore: done.find(r => r.market.startsWith('全場') && r.periodScore)?.periodScore ?? null,
    records: rows.map(({ gameId, league, startTime, away, home, ...r }) => r),
  };
}

// Monitoring signals only. Count independent game identities, not tickets.
// The gap check is descriptive and deliberately not a model selection test.
function checkMarket(rows, stats, alert) {
  const { league, market, label, direction } = stats;
  const id = [league, market, direction ?? 'unknown'].join(':');
  const name = league + ' ' + label;
  const action = '核對原盤、賽前版本和賽果。保留原規則做樣本外比較，勿追損加碼。';
  if (stats.closedGames >= 20 && stats.lossStreak >= 5 && stats.net < 0) {
    alert('LOSS', id, 'P2', name + ' 連續虧損',
      stats.closedGames + ' 場結清，最近連續 ' + stats.lossStreak + ' 場淨虧損。這是風險提示，尚無法判定模型失效。', action, { league, market });
  }
  const paired = group(rows.filter(r => settled(r) && finite(r.ev)), key);
  if (paired.length < 30 || stats.evNet >= 0 || stats.expectedNet <= 0) return;
  const gaps = paired.map(g => sum(g, r => r.net - r.stake * r.ev));
  const mean = sum(gaps, n => n) / gaps.length;
  const se = Math.sqrt(sum(gaps, n => (n - mean) ** 2) / (gaps.length - 1) / gaps.length);
  if (mean < -3 * se) alert('DRIFT', id, 'P2', name + ' 實績低於賽前預期',
    paired.length + ' 場可比，預期 ' + money(stats.expectedNet) + '，實際 ' + money(stats.evNet)
      + '。每場平均落差超過 3 倍樣本標準誤，仍須排除相關性與多重比較。', action, { league, market });
}

function recommendations(stats, day, alerts, markets) {
  const notes = [];
  if (alerts.length) notes.push('優先處理「' + alerts[0].title + '」。' + alerts[0].action);
  if (day.settled) {
    notes.push('近 24 小時結算 ' + day.settled + ' 筆，淨損益 ' + money(day.net) + '，ROI ' + percent(day.roi)
      + (day.net < 0 ? '。先看同場多筆是否集中虧損，避免追損。' : '。核對贏單的賽前證據，保留相同條件做後續驗證。'));
  } else notes.push('近 24 小時沒有已知結算時間的新紀錄。先核對賽程、賽果來源與待結算清單。');
  if (stats.evCount < stats.settled) notes.push('有 ' + (stats.settled - stats.evCount)
    + ' 筆已結算紀錄缺少可核對的賽前 W。下次保留原盤、分析時間及模型版本，勿事後回填。');
  const loss = markets.filter(m => m.closedGames >= 20 && m.net < 0).sort((a, b) => a.net - b.net)[0];
  if (loss) notes.push('優先複查 ' + loss.league + ' ' + loss.label + '，已結算 ' + loss.settled
    + ' 筆淨損益 ' + money(loss.net) + '。依版本切分並用後續未見賽事驗證，避免依歷史排名調參。');
  else notes.push('保留目前設定，將全場與上半、讓分與大小分開追蹤。單場輸贏不足以證明模型優劣。');
  return notes;
}

function normalize(r, now, issue) {
  const actual = bet(r);
  const done = settled(r);
  const manual = r.status === 'MANUAL_REVIEW';
  const invalid = done && ((actual && (!(r.stake > 0) || !finite(r.stake) || !finite(r.netProfit)))
    || time(r) < Date.parse(r.startTime) || time(r) > now || Date.parse(r.startTime) > now);
  if (invalid) issue('SETTLEMENT', 'P0', '結算金額或時間不符', '核對原始合約與官方賽果。');
  if (manual) issue('MANUAL', 'P1', '有待人工核對的紀錄', '檢查結算證據與比賽身分。');
  if (!done && !manual && now - Date.parse(r.startTime) > DAY) {
    const advice = r.reason === 'NO_CHECK' ? '未找到核對紀錄，請檢查排程進度。'
      : r.reason ? '請核對賽果來源及原始識別。原因碼 ' + r.reason
      : '查明賽事是否延期、官方賽果缺漏或結算排程延遲。';
    issue('LATE', actual ? 'P1' : 'P2', actual ? '下注逾一天待結算' : '模擬分析逾一天待核對', advice);
  }
  const blocked = ['BLOCK', 'BLOCKED'].includes(r.qa);
  if (blocked && actual) issue('QA', 'P1', '紀錄的賽前檢查未通過', '核對當時的 QA 原因。保留實績，排除預期比較。');
  const eligible = pregame(r) && !blocked;
  if (!pregame(r) && (finite(r.weightedEV) || finite(r.brier) || finite(r.score))) {
    issue('MODEL', 'P1', '賽前時間無法核對', '檢查資料擷取與開賽時間，該筆不列入預期比較。');
  }
  // NBA market-score compares percent points, the analyst source returns fractions.
  const invalidEv = finite(r.robustEV) && finite(r.weightedEV) && r.robustEV > r.weightedEV + 1e-10;
  if (invalidEv) issue('MODEL', 'P0', '保守 EV 高於 W', '比對原始版本和 EV 單位，該筆不列入預期比較。');
  const evaluated = done && !invalid;
  const scored = [r.awayScore, r.homeScore].every(v => Number.isSafeInteger(v) && v >= 0);
  return {
    league: r.league, gameId: r.gameId, home: r.home, away: r.away, startTime: r.startTime,
    reason:r.reason || null, checkedAt:r.checkedAt || null,
    id: r.id, source: r.source, market: r.market, direction: r.direction ?? null,
    pick: r.pick ?? null, line: r.line ?? null, water: num(r.water), recordedAt: r.recordedAt,
    modelVersion: r.modelVersion ?? null, qa: r.qa ?? null,
    status: invalid ? 'MANUAL_REVIEW' : r.status, settledAt: evaluated ? r.settledAt ?? null : null,
    periodScore: evaluated && scored ? r.awayScore + '：' + r.homeScore : null,
    outcome: evaluated ? r.outcome ?? null : null, stake: actual ? num(r.stake) : null,
    net: evaluated && actual ? num(r.netProfit) : null,
    ...(actual ? {
      selfReported: r.selfReported === true,
      winFraction: evaluated ? num(r.winFraction) : null, lossFraction: evaluated ? num(r.lossFraction) : null,
    } : { selected: eligible ? r.selected ?? null : null }),
    score: eligible ? num(r.score) : null, ev: eligible && !invalidEv ? num(r.weightedEV) : null,
    robustEv: eligible && !invalidEv ? num(r.robustEV) : null,
    ...(!actual && eligible ? {
      brier: evaluated ? num(r.brier) : null, winProbability: num(r.winProbability),
      predictedHome: num(r.predictedHome), predictedDraw: num(r.predictedDraw), predictedAway: num(r.predictedAway),
    } : {}),
  };
}

export function buildAnalystReport({ rows, issues = [] }, { now = Date.now() } = {}) {
  const alerts = [];
  function alert(code, id, severity, title, detail, action, context = {}) {
    alerts.push({ code, id: code + ':' + id, severity, title, detail, action, ...context });
  }
  for (const code of new Set(issues)) {
    alert('SOURCE', String(code).replace(/\d+/g, '#'), 'P1', '資料來源不完整', String(code), '檢查來源與更新時間，缺漏期間的數據僅供參考。');
  }
  if (!Array.isArray(rows)) throw new TypeError('Missing analyst rows');
  const valid = rows.filter(r => r?.gameId && r.id && r.league && r.market && ['BET', 'ANALYSIS'].includes(r.source)
    && ['SETTLED', 'OPEN', 'MANUAL_REVIEW'].includes(r.status));
  if (valid.length < rows.length) alert('IDENTITY', 'row', 'P0', '有紀錄缺少有效識別或狀態',
    (rows.length - valid.length) + ' 筆已隔離。', '核對聯盟、賽事和來源識別。');
  const unique = [];
  for (const entries of group(valid, r => JSON.stringify([r.league, r.source, r.id]))) {
    const row = entries[0];
    if (entries.length > 1 && entries.some(r => JSON.stringify(r) !== JSON.stringify(row))) {
      alert('IDENTITY', row.league + ':' + row.id, 'P0', '同一識別出現不同紀錄', row.league + ' ' + row.market, '先確認原始紀錄和更正版本。');
    } else unique.push(row);
  }
  const observations = [];
  for (const game of group(unique, key)) {
    const { league, gameId, away, home } = game[0];
    const fired = new Set();
    function issue(code, severity, title, action) {
      const signal = code === 'LATE' ? code+':'+severity : code;
      if (fired.has(signal)) return;
      fired.add(signal);
      alert(code, league + ':' + gameId + ':' + severity, severity, title, league + ' ' + (away || '客隊') + ' @ ' + (home || '主隊'), action, { league, gameId });
    }
    const records = game.map(r => normalize(r, now, issue));
    for (const period of group(records, r => r.market.slice(0, 2))) {
      if (new Set(period.map(r => r.periodScore).filter(Boolean)).size > 1) {
        issue('SETTLEMENT', 'P0', '同場同期間比分不一致', '比對主客、期間及最新官方比分。衝突期間不計入損益。');
        for (const r of period.filter(settled)) {
          Object.assign(r, { status: 'MANUAL_REVIEW', net: null, outcome: null, settledAt: null, brier: null, periodScore: null });
        }
      }
    }
    observations.push(...records);
  }
  const games = group(observations, key).map(review).sort((a, b) =>
    (Date.parse(b.settledAt ?? b.startTime) || 0) - (Date.parse(a.settledAt ?? a.startTime) || 0));
  const byMarket = rows => group(rows, r => JSON.stringify([r.league, r.market, r.direction]));
  const markets = byMarket(observations.filter(bet)).map(items => {
    const stats = { ...dimensions(items[0]), ...summary(items) };
    checkMarket(items, stats, alert);
    return stats;
  });
  const forecasts = byMarket(observations.filter(r => !bet(r))).map(items => {
    const scored = items.filter(r => finite(r.brier));
    return {
      ...dimensions(items[0]), games: new Set(items.map(key)).size, settled: items.filter(settled).length,
      brierCount: scored.length, brier: scored.length ? sum(scored, r => r.brier) / scored.length : null,
    };
  });
  alerts.sort((a,b) => a.severity.localeCompare(b.severity) || a.id.localeCompare(b.id));
  const stats = summary(observations);
  const recent = days => summary(observations.filter(r => bet(r) && settled(r) && time(r) > now - days * DAY && time(r) <= now));
  const lastDay = recent(1), lastWeek = recent(7);
  return {
    generatedAt: new Date(now).toISOString(), summary: stats, lastDay, lastWeek, markets, forecasts,
    games, alerts, suggestions: recommendations(stats, lastDay, alerts, markets),
  };
}
