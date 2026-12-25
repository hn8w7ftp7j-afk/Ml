'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { LEAGUE_IDS } from '../lib/leagues.js';
import { loadOpenBaseballDays, openBaseballBoard } from '../lib/open-baseball.js';

export function useOpenBaseball({ enabled, league, scope, load, previous, now = Date.now() }) {
  const latest = useRef({ load, previous, now });
  useEffect(() => { latest.current = { load, previous, now }; });
  const [state, setState] = useState({ key: '', days: [], loading: false });
  const trigger = useRef(null);
  const daysKey = enabled && LEAGUE_IDS.includes(league) ? scope?.dates?.join(',') || '' : '';
  const key = daysKey ? league + ':' + daysKey : '';
  const revision = scope?.revision;
  useEffect(() => {
    if (!key) {
      setState(old => old.key ? { key: '', days: [], loading: false } : old);
      return;
    }
    let active = true, timer, running = false, requested = false;
    async function refresh() {
      clearTimeout(timer);
      if (!active || document.hidden) return;
      // Several background jobs can finish together. Coalesce their refreshes
      // and never apply a superseded response over a newer result.
      if (running) { requested = true; return; }
      running = true;
      setState(old => ({ key, days: old.key === key ? old.days : [], loading: true }));
      const days = await loadOpenBaseballDays({
        league, dates: daysKey.split(','), now: latest.current.now, active: () => active,
        load: (id, date) => latest.current.load(id, date),
        previous: (id, date) => latest.current.previous(id, date),
      });
      if (!active) return;
      running = false;
      if (requested) { requested = false; void refresh(); return; }
      setState({ key, days, loading: false });
      timer = setTimeout(refresh, 45_000);
    }
    trigger.current = refresh;
    document.addEventListener('visibilitychange', refresh);
    return () => {
      active = false;
      trigger.current = null;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [key, daysKey, league]);
  useEffect(() => { void trigger.current?.(); }, [key, revision]);

  // Hide the previous league synchronously and expire prices at first pitch
  // or Reader timeout even if the network request is still in flight.
  const board = useMemo(() => openBaseballBoard(league, key && key === state.key ? state.days : [], now),
    [league, key, state.key, state.days, now]);
  const loading = Boolean(enabled && LEAGUE_IDS.includes(league) &&
    (scope?.busy || (key && (key !== state.key || state.loading))));
  return { ...board, loading };
}
