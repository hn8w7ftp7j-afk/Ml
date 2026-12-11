// ESPN places the final in season type 2. The NBA gives it a separate
// competition and official ID. Its result can settle an original contract.
export const NBA_CUP_CHAMPIONSHIP = 'NBA_CUP_CHAMPIONSHIP';
export function nbaCupFinalSeasonMatches(game, officialId) {
  const year = game?.season?.year;
  return game?.league === 'NBA' && game.seasonType === 'regular' && game.season?.type === 'regular'
    && Number.isInteger(year) && year >= 1947 && year <= 2200 && /^006\d{7}$/.test(officialId || '')
    && officialId.slice(3, 5) === String(year - 1).slice(-2);
}
