// Prices are an additional display veto, never an authority to publish a score.
// Compare the complete set before choosing a winner. Removing a single expired
// favourite must not promote its runner-up under the old analysis receipt.
function priceKey(q) {
  return JSON.stringify([q.period, q.kind, q.side, q.line, q.lineSide ?? null, q.water]);
}
function live(at, now) {
  const age = now - Date.parse(at || '');
  return age >= 0 && age < 180000;
}
export function soccerReaderPricesMatch(game, result, now) {
  if (!Object.hasOwn(game, 'readerPrices')) return true; // full schedule, not the live board
  if (!game.readerMarketFresh || !Array.isArray(game.readerPrices) || !Array.isArray(result?.directions)) return false;
  const current = new Set(game.readerPrices.filter(q => live(q.observedAt, now)).map(priceKey));
  const analyzed = new Set(result.directions.flatMap(d => d.quotes || [])
    .filter(q => q.fresh && q.prestart && q.unit === 'GOALS' && q.provenance?.gameId === game.id && live(q.provenance.observedAt, now))
    .map(priceKey));
  return current.size > 0 && current.size === analyzed.size && [...current].every(key => analyzed.has(key));
}
