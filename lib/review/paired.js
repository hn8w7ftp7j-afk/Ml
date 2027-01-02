// Scope all provider reuse to the current review run, including concurrent lookups.
export function cached(ctx, key, read) {
  if (!ctx.cache) return read();
  if (!ctx.cache.has(key)) ctx.cache.set(key, Promise.resolve().then(read));
  return ctx.cache.get(key);
}

const markets = ['全場讓分', '全場大小', '上半讓分', '上半大小'];
const scorePair = scores => Array.isArray(scores) && scores.length === 2
  && scores.every(score => Number.isSafeInteger(score) && score >= 0);

function issue(row, result, matches) {
  if (row.integrity?.ok !== true) return 'HISTORY_INTEGRITY_FAILED';
  if (!result) return 'RESULT_UNAVAILABLE';
  if (!['league', 'boardDate', 'gameKey'].every(key => row[key] && row[key] === result[key])) return 'GAME_IDENTITY_UNVERIFIED';
  if (result.status === 'UNVERIFIED') return result.reason || 'RESULT_UNVERIFIED';
  if (!matches(row, result)) return 'GAME_IDENTITY_UNVERIFIED';
  if (!(Date.parse(row.observedAt) < Date.parse(result.startTime))) return 'PREGAME_TIME_UNVERIFIED';
  if (result.status === 'PENDING') return null;
  if (result.status !== 'FINAL' || !scorePair(result.full)) return 'FINAL_RESULT_UNVERIFIED';
  return null;
}

// Never infer a price from the other side or turn an absent quote into a push.
export function gradePairs(row, result, matches, parsePair, price) {
  const blocked = issue(row, result, matches);
  return markets.flatMap(market => {
    const pair = row.markets?.find(item => item.market === market);
    const directions = pair?.directions || [];
    if (!directions.length) return [{ market, pick: null, side: null, line: null, water: null,
      status: 'UNVERIFIED', reason: pair?.status === 'INVALID' ? 'INVALID_MARKET' : 'NOT_CAPTURED' }];
    const total = market.endsWith('大小'), half = market.startsWith('上半');
    const scores = half ? result?.half : result?.full;
    const valid = pair.status === 'AVAILABLE' && directions.length === 2
      && directions.every(d => Number.isFinite(d.water) && d.water >= 0.01 && d.water <= 3);
    const parsed = valid && parsePair(directions, total, row, result);
    return directions.map((direction, index) => {
      const contract = parsed?.[index];
      const base = { market, pick: direction.pick, line: contract?.line ?? direction.line,
        water: direction.water, side: contract?.side ?? direction.side };
      const missing = reason => ({ ...base, status: 'UNVERIFIED', reason });
      if (blocked) return missing(blocked);
      if (!contract) return missing('INVALID_MARKET_PAIR');
      if (result.status === 'PENDING') return { ...base, status: 'PENDING', reason: result.reason };
      if (!scorePair(scores)) return missing(half ? result.reason || 'HALF_SCORE_UNVERIFIED' : 'FINAL_RESULT_UNVERIFIED');
      const priced = price(contract, scores, result, total, half);
      if (!Number.isFinite(priced?.net)) return missing('INVALID_CREDIT_CONTRACT');
      return { ...base, status: 'REVIEWED', score: scores.join('：'), ...priced };
    });
  });
}
