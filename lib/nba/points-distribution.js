// Server only. Identical prior-season errors to the opening engine. Never fit
// these distributions from market outcomes or from the game being priced.
import { openingTraining } from './opening-training.js';
import { openingResearchHistory } from './opening-research-history.js';
import { buildTotalsV6Observations } from './opening-research-v6.js';

const cache = new Map();
const variables = {FR:'fullMargin', FT:'fullTotal', HR:'halfMargin', HT:'halfTotal'};
function normalized(rows, recenter) {
  if (rows.length < 50 || rows.some(r => !(r.year >= 2024 && r.year < 2027) ||
      !(r.date < '2026-12-13') || !Number.isFinite(r.error))) throw Error('NBA_POINTS_DISTRIBUTION_INVALID');
  const last = Date.parse(rows.at(-1).date);
  const weights = rows.map(r => 2 ** ((Date.parse(r.date)-last)/(86400000*365)));
  const sum = weights.reduce((a,b)=>a+b,0);
  if (!(sum > 0 && Number.isFinite(sum))) throw Error('NBA_POINTS_INVALID_WEIGHTS');
  const mean = recenter ? rows.reduce((a,r,i)=>a+r.error*weights[i],0)/sum : 0;
  return Object.freeze(rows.map((r,i)=>Object.freeze({...r,error:r.error-mean,weight:weights[i]/sum})));
}
export function pointsDistributions(k) {
  if (cache.has(k)) return cache.get(k);
  const target=variables[k];
  if (!target) throw Error('NBA_POINTS_UNKNOWN_MARKET');
  const prior = r => r.year >= 2024 && r.year < 2027;
  let result;
  if (k.endsWith('R')) {
    const rows = normalized(openingTraining.observations.filter(prior).map(r=>({year:r.year,date:r.date,error:r.errors[target]})),false);
    result={early:rows,mature:rows};
  } else {
    // Only the three closed seasons determine the V6 error shape.
    const pool=buildTotalsV6Observations([...openingResearchHistory.history,...openingTraining.history]
      .sort((a,b)=>a.date.localeCompare(b.date)||a.gameId.localeCompare(b.gameId)),target);
    const group=phase=>normalized(pool.filter(r=>prior(r)&&r.target===target&&r.phase===phase)
      .map(r=>({year:r.year,date:r.date,error:r.pointError})),true);
    result={early:group('early'),mature:group('mature')};
  }
  cache.set(k,Object.freeze(result));
  return result;
}
