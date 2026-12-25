import { ACTIVE_ANALYSIS_LEAGUE_IDS, isSoccerAnalysisLeague } from './analysis-leagues.js';
import { LEAGUE_IDS } from './leagues.js';
import { gameIsPrestartNow } from './client-analysis-state.js';

const taipei = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit' });
export function slateDay(time) {
  const stamp = typeof time === 'number' ? time : Date.parse(time);
  return Number.isFinite(stamp) ? taipei.format(stamp) : '';
}

// Discovery returns partition keys, not authorization to score any game.
export function openBoardScopes(inventory, requested, now = Date.now()) {
  const today = slateDay(now);
  return ACTIVE_ANALYSIS_LEAGUE_IDS.filter(id => requested.includes(id)).flatMap(league => {
    if (inventory?.errors?.[league]) return [];
    const days = inventory?.dates?.[league];
    if (!Array.isArray(days)) return [];
    return [...new Set(days)].filter(day => typeof day === 'string' && day >= today &&
      /^\d{4}-\d{2}-\d{2}$/.test(day) && slateDay(day + 'T12:00:00+08:00') === day)
      .sort().map(date => ({ league, date }));
  });
}

// Each official game must resolve to the same Taiwan date as the signed board.
// Discard all copies of an ambiguous game instead of choosing a price.
export function selectOpenTasks(batch, scope, now = Date.now()) {
  const {league, date} = scope;
  if (!batch || batch.league !== league || batch.date !== date || !Array.isArray(batch.tasks))
    throw Error('盤口與聯盟或比賽日期不符');
  if (batch.readOnly || (league === 'NBA' && batch.readerStatus !== 'fresh')) return [];
  const counts = new Map();
  for (const t of batch.tasks) {
    const id = String(t?.game?.gamePk);
    counts.set(id, (counts.get(id) || 0) + 1);
  }
  return batch.tasks.filter(t => {
    const g = t?.game, kickoff = g?.gameDate || g?.startTime;
    if (!g || String(g.leagueId || g.league).toUpperCase() !== league ||
      !Number.isSafeInteger(+g.gamePk) || +g.gamePk <= 0 || counts.get(String(g.gamePk)) !== 1 ||
      !(Date.parse(kickoff) > now) || slateDay(kickoff) !== date) return false;
    if (league === 'NBA') return t.nbaQuery?.date === date && String(t.nbaQuery.id) === String(g.sourceId)
      && Boolean(t.nbaQuery.quoteFingerprint && t.nbaQuery.observedAt);
    if (isSoccerAnalysisLeague(league)) return t.soccerQuery?.date === date &&
      String(t.soccerQuery.league).toUpperCase() === league && String(t.soccerQuery.eventId) === String(g.sourceId);
    return LEAGUE_IDS.includes(league) && gameIsPrestartNow(g, now) && !!t.actualMarkets?.length
      && t.readerProvenance?.boardDate === date && !!t.readerPayloadHash
      && t.readerProvenance?.payloadHash === t.readerPayloadHash;
  }).sort((a,b) => Date.parse(a.game.gameDate)-Date.parse(b.game.gameDate));
}

// The existing job/progress store is keyed by (runId, league). A second day
// for that league therefore needs a separate workflow, never an overwritten
// progress row. Pack other leagues into the same round when possible.
export function packOpenJobs(batches) {
  const rounds = [], byLeague = new Map();
  for (const batch of batches) {
    if (!batch?.tasks?.length) continue;
    const {league,date,tasks} = batch;
    let index = byLeague.get(league) || 0;
    for (let i = 0; i < tasks.length; i += 20) {
      (rounds[index++] ||= []).push({league,date,tasks:tasks.slice(i, i + 20)});
    }
    byLeague.set(league,index);
  }
  return rounds;
}

export function openJobRequest(round) {
  if (round.length === 1) return round[0];
  return { mode:'all-leagues', date:round.map(x=>x.date).sort()[0],
    requestedLeagues:round.map(x=>x.league), batches:round };
}

export async function openMapLimit(values, limit, action) {
  const output = [];
  let next = 0;
  await Promise.all(Array.from({length:Math.min(limit,values.length)}, async () => {
    while (next < values.length) {
      const i = next++;
      output[i] = await action(values[i], i);
    }
  }));
  return output;
}
