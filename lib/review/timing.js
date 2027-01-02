// Descriptive only. A time window represents its first actual observation,
// including failures and ungraded observations. Never carry a quote forward.
const leagues = ['NBA', 'EPL', 'UCL', 'NHL', 'MLB', 'NPB', 'KBO', 'CPBL'];
const markets = ['全場讓分', '全場大小', '上半讓分', '上半大小'];
const sides = ['away', 'home', 'over', 'under'];
const minutes = [1440, 720, 360, 180, 60, 30, 15, 5, 0];
const bands = ['<0.85', '0.85–<0.90', '0.90–<0.95', '0.95–<1.00', '≥1.00'];
const bandFor = water => bands[[0.85, 0.90, 0.95, 1, Infinity].findIndex(limit => water < limit)];
const instant = value => value instanceof Date ? value.getTime()
  : typeof value === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const number = n => Number.isFinite(n) ? Number(n.toFixed(10)) : null;

function firstObservations(rows) {
  const games = new Map();
  for (const row of rows) {
    if (!leagues.includes(row?.league) || typeof row.game_id !== 'string' || !row.game_id.trim()) continue;
    const at = instant(row.observed), start = instant(row.start_time);
    if (!(at < start)) continue;
    const bucket = minutes.find(boundary => start - at >= boundary * 60000);
    const id = row.league + ':' + row.game_id;
    if (!games.has(id)) games.set(id, { league: row.league, start, snapshots: new Map() });
    const game = games.get(id);
    if (start !== game.start || bucket !== row.bucket) { game.conflict = true; continue; }
    const prior = game.snapshots.get(bucket);
    if (!prior || at < prior.at) game.snapshots.set(bucket, { at, bucket, directions: row.directions });
    // A tied first time has no reliable ordering. It remains the baseline
    // if earliest, but cannot contribute quotes or be replaced by later data.
    else if (at === prior.at) prior.directions = null;
  }
  return games;
}

function uniqueDirections(directions) {
  const usable = new Map();
  if (!Array.isArray(directions)) return usable;
  for (const market of markets) {
    const candidates = directions.filter(d => d?.market === market);
    // Check ambiguity before filtering for successful settlement. A missing
    // grade on one alternative does not make its sibling the primary line.
    const lines = new Set(candidates.filter(d => d.line != null).map(d => String(d.line)));
    if (lines.size > 1) continue;
    for (const side of market.endsWith('大小') ? ['over', 'under'] : ['away', 'home']) {
      const matches = candidates.filter(d => d.side === side);
      const d = matches[0];
      if (matches.length !== 1 || d.status !== 'REVIEWED' || !Number.isFinite(d.net)
        || !Number.isFinite(d.water) || d.water <= 0) continue;
      usable.set(market + ':' + side, d);
    }
  }
  return usable;
}

function add(target, dimensions, quote, first) {
  const key = JSON.stringify(dimensions);
  let group = target.get(key);
  if (!group) {
    group = { ...dimensions, games: 0, meanWater: 0, meanNet: 0, paired: 0, meanDelta: 0, m2: 0 };
    target.set(key, group);
  }
  group.games++;
  group.meanWater += (quote.water - group.meanWater) / group.games;
  group.meanNet += (quote.net - group.meanNet) / group.games;
  if (first) {
    // Same game, market and direction. This includes changes to both line
    // and price. The uncertainty refers to paired differences across games.
    const delta = quote.net - first.net;
    if (!Number.isFinite(delta)) return;
    const residual = delta - group.meanDelta;
    group.paired++;
    group.meanDelta += residual / group.paired;
    group.m2 += residual * (delta - group.meanDelta);
  }
}

function summarize(groups) {
  return [...groups.values()].map(({ m2, meanWater, meanNet, meanDelta, ...row }) => ({
    ...row, meanWater: number(meanWater), meanNet: number(meanNet),
    meanDelta: row.paired ? number(meanDelta) : null,
    deltaSE: row.paired > 1 ? number(Math.sqrt(m2 / (row.paired - 1) / row.paired)) : null,
  })).sort((a, b) => leagues.indexOf(a.league) - leagues.indexOf(b.league)
    || markets.indexOf(a.market) - markets.indexOf(b.market) || sides.indexOf(a.side) - sides.indexOf(b.side)
    || b.bucket - a.bucket || bands.indexOf(a.waterBand) - bands.indexOf(b.waterBand));
}

export function summarizeTiming(rows) {
  const groups = new Map(), waterGroups = new Map();
  for (const game of firstObservations(Array.isArray(rows) ? rows : []).values()) {
    if (game.conflict) continue;
    let baseline;
    for (const snapshot of [...game.snapshots.values()].sort((a, b) => a.at - b.at)) {
      const current = uniqueDirections(snapshot.directions);
      for (const [key, quote] of current) {
        const dimensions = { league: game.league, market: quote.market, side: quote.side, bucket: snapshot.bucket };
        add(groups, dimensions, quote, baseline?.get(key));
        add(waterGroups, { ...dimensions, waterBand: bandFor(quote.water) }, quote, baseline?.get(key));
      }
      baseline ??= current;
    }
  }
  return { groups: summarize(groups), waterGroups: summarize(waterGroups) };
}
