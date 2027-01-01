import { validDate, ESPN_NBA_TEAMS } from './identity.js';
import { parseCreditLine } from './analysis-core/credit-total.js';

// Post-selection review only. Never feed this result back into either market side,
// its score, forward selection, or the manual ledger. Captures before rollout
// and seasons without a fitted review keep their original treatment.
export const NBA_FAVORITE_REVIEW = 'nba-full-favorite-rest-2027-v1';
export function usesFavoriteReview(game) {
  return game?.league === 'NBA' && game.seasonType === 'regular' && game.season?.year === 2027
    && game.competitionType !== 'NBA_CUP_CHAMPIONSHIP' && game.neutralSite !== true
    && validDate(game.taipeiDate) && game.taipeiDate >= '2027-01-02';
}

const gameId = id => /^nba:espn:game:[1-9]\d{0,14}$/.test(id);
const teamId = id => /^nba:espn:team:[1-9]\d?$/.test(id) && Object.hasOwn(ESPN_NBA_TEAMS, id.split(':').at(-1));
const priorDate = (date, game) => validDate(date) && date >= '2026-10-21' && date < game.taipeiDate;
const gap = (date, earlier) => (Date.parse(date) - Date.parse(earlier)) / 86400000;

// Input is the server's verified, finished regular-season history. A game
// without a recorded price still counts towards the schedule.
export function favoriteSchedule(game, history) {
  if (!usesFavoriteReview(game)) return null;
  const latest = team => {
    const rows = history.filter(r => r?.year === game.season.year && r.seasonType === 'regular'
      && (r.league == null || r.league === 'NBA') && r.gameId !== game.id && gameId(r.gameId)
      && r.competitionType !== 'NBA_CUP_CHAMPIONSHIP' && r.game?.competitionType !== 'NBA_CUP_CHAMPIONSHIP'
      && priorDate(r.date, game) && teamId(r.homeId) && teamId(r.awayId) && r.homeId !== r.awayId
      && (r.homeId === team.id || r.awayId === team.id));
    const date = rows.reduce((d, r) => r.date > d ? r.date : d, '');
    const unique = new Set(rows.filter(r => r.date === date).map(r => r.gameId));
    return unique.size === 1 ? { teamId: team.id, gameId: [...unique][0], date } : null;
  };
  return { version: NBA_FAVORITE_REVIEW, gameId: game.id, date: game.taipeiDate,
    home: latest(game.home), away: latest(game.away) };
}

// Frozen 2025–26 fit, 372 non-push favorites, ridge logistic regression
// (L2=25, intercept included). Columns: venue, relative rest, interaction.
const mean = [0.2956989247311828, 0.08870967741935484, 0.06182795698924731];
const scale = [0.9552811868307793, 0.7296938904618261, 0.7324615241633495];
const beta = [-0.060123460683482684, -0.10665992833472468, 0.01652750333921906, 0.21400083008939633];

export function reviewNbaFavorite(game, marketKey, side, quote, schedule) {
  if (marketKey !== 'fullRunline' || !usesFavoriteReview(game) || side !== quote?.lineSide
    || !['home','away'].includes(side)) return null;
  const price = parseCreditLine(quote.line, 'spread');
  if (!price || (!price.base && !price.tail)) return null;
  const verified = schedule?.version === NBA_FAVORITE_REVIEW && schedule.gameId === game.id
    && gameId(game.id) && schedule.date === game.taipeiDate && game.neutralSite === false
    && game.home?.id !== game.away?.id && ['home','away'].every(key => {
      const prev = schedule[key];
      return prev && teamId(prev.teamId) && prev.teamId === game[key]?.id && gameId(prev.gameId)
        && prev.gameId !== game.id && priorDate(prev.date, game);
    }) && (schedule.home.gameId !== schedule.away.gameId || schedule.home.date === schedule.away.date);
  if (!verified) return { status: 'unknown', label: '前場賽程待核對', observationOnly: true };
  const favoriteDays = gap(game.taipeiDate, schedule[side].date);
  const opponentDays = gap(game.taipeiDate, schedule[side === 'home' ? 'away' : 'home'].date);
  const g = side === 'home' ? 1 : -1, r = Math.sign(favoriteDays - opponentDays);
  const z = [g, r, g*r].reduce((s, x, i) => s + beta[i+1] * (x - mean[i]) / scale[i], beta[0]);
  const probability = 1 / (1 + Math.exp(-z));
  const retain = probability > 0.5;
  return { status: retain ? 'retain' : 'observe', observationOnly: !retain, probability,
    label: `賽程複核${retain ? '通過' : '未通過'}｜${g > 0 ? '主' : '客'}隊讓分，距上場 ${favoriteDays} 天，對手 ${opponentDays} 天` };
}
