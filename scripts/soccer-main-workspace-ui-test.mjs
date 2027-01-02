import { buildSoccerRanking } from '../lib/soccer/ranking.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { soccerTeamLabel } from '../lib/soccer/team-labels.js';

const shipped = fs.readFileSync('app/soccer/main-workspace.js', 'utf8');
const source = shipped.replace(/^import .*?;\n/gm, '').replace('export default function', 'function');
const compiled = await transform(source, { filename: 'main-workspace.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
const readerSource = fs.readFileSync('app/soccer/reader-panel.js', 'utf8').replace(/^import .*?;\n/gm, '').replace(/export default function/g,'function').replace(/export function/g,'function');
const readerCompiled = await transform(readerSource, { filename: 'reader-scope.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
const readerScope = vm.createContext({buildSoccerRanking,React, Date}); vm.runInContext(readerCompiled.code, readerScope);
const plain = value => JSON.parse(JSON.stringify(value));
const flush = () => new Promise(resolve => setImmediate(resolve));
const response = (league, date) => ({ ok: true, league: { id: league.toLowerCase() }, timeZone: 'Asia/Taipei', date,
  games: [{ id: `soccer:${league.toLowerCase()}:101`, league: league.toLowerCase(), date, status: 'scheduled', startTime: '2099-10-20T13:00:00Z', home: { name: 'Arsenal' }, away: { name: 'Liverpool' } }] });
function find(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null;
  if (predicate(tree)) return tree;
  for (const child of React.Children.toArray(tree.props?.children)) { const match = find(child, predicate); if (match) return match; }
  return null;
}
function harness(initialProps = {}, search = '?sport=EPL&date=2026-10-19&view=schedule', initialNow = Date.now()) {
  let now = initialNow;
  class WorkspaceDate extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  let cursor = 0, dirty = false, tree, props = initialProps;
  const hooks = [], effects = [], requests = [], history = [], listeners = new Map(), scopes = [];
  const timerMap = new Map(); let timerId = 0;
  function SoccerAnalysisProvider({ children }) { return React.createElement('div', { 'data-analysis-provider': true }, children); }
  function SoccerReaderBoards() { return React.createElement('div', { 'data-reader': true }); }
  function SoccerReaderInventoryPanel() { return React.createElement('div', { 'data-reader-inventory': true }); }
  function SoccerOfficialMarketCoveragePanel({ league, date }) { return React.createElement('section', { 'data-official-coverage': league, 'data-board-date': date }); }
  const window = { location: { search }, localStorage: { getItem: () => null },
    addEventListener: (name, listener) => { if (!listeners.has(name)) listeners.set(name, new Set()); listeners.get(name).add(listener); },
    removeEventListener: (name, listener) => listeners.get(name)?.delete(listener),
    history: Object.fromEntries(['pushState', 'replaceState'].map(method => [method, (_state, _title, url) => {
      history.push({ method, url }); window.location.search = new URL(url, 'https://fixture.invalid').search;
    }])) };
  const ctx = vm.createContext({buildSoccerRanking, React, URL, URLSearchParams, Date: WorkspaceDate, Intl, AbortController, soccerTeamLabel, APP_VERSION: 'test', window,
    SoccerReaderBoards, SoccerReaderInventoryPanel, SoccerOfficialMarketCoveragePanel, soccerReaderBoardDates:readerScope.soccerReaderBoardDates, SoccerAnalysisProvider, SoccerAnalysisPanel: () => null,
    Link: ({ children, prefetch, ...attributes }) => React.createElement('a', attributes, children),
    useState: initial => { const index = cursor++; if (!(index in hooks)) hooks[index] = typeof initial === 'function' ? initial() : initial;
      return [hooks[index], update => { const next = typeof update === 'function' ? update(hooks[index]) : update; if (!Object.is(next, hooks[index])) { hooks[index] = next; dirty = true; } }]; },
    useRef: initial => { const index = cursor++; return hooks[index] ??= { current: initial }; },
    useEffect: (fn, deps) => { const index = cursor++, previous = hooks[index]; if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
      hooks[index] = { deps }; effects.push(() => { previous?.cleanup?.(); hooks[index].cleanup = fn(); }); },
    setTimeout: (fn, delay) => { timerMap.set(++timerId, { fn, delay }); return timerId; }, clearTimeout: id => timerMap.delete(id),
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, respond: value => resolve({ ok: true, status: 200, json: async () => value }) })),
  });
  vm.runInContext(compiled.code, ctx);
  function render(next = props) {
    props = next; let iterations = 0;
    do { dirty = false; cursor = 0; tree = ctx.SoccerMainWorkspace({ onScopeChange: scope => scopes.push(plain(scope)), ...props });
      for (const effect of effects.splice(0)) effect(); assert.ok(iterations++ < 20, 'workspace effects must settle');
    } while (dirty);
    return tree;
  }
  async function settle() { await flush(); if (dirty) render(); await flush(); if (dirty) render(); }
  const provider = () => find(tree, element => element.type === SoccerAnalysisProvider);
  const control = className => find(tree, element => element.props?.className?.split(' ').includes(className));
  return { render, settle, requests, history, scopes, provider, control, window, listeners, advance: ms => { now += ms; },
    fireTimer: delay => { const entry = [...timerMap].find(([,timer])=>timer.delay===delay); assert.ok(entry); timerMap.delete(entry[0]); entry[1].fn(); },
    get tree() { return tree; }, html: () => tree ? renderToStaticMarkup(tree) : '',
    unmount: () => { for (const hook of hooks) hook?.cleanup?.(); },
  };
}
let passed = 0;
async function test(name, operation) { await operation(); passed++; console.log(`PASS ${name}`); }

function toggleHistoryTools(h, open = true) {
  const details = find(h.tree, element => element.type === 'details' && element.props.className?.includes('soccerSourceDetails'));
  const target = { open };
  details.props.onToggle({ target, currentTarget: target });
  h.render();
}

await test('embedded EPL/UCL market coverage receives the canonical API league and selected date, and unmounts while inactive', async () => {
  for (const league of ['EPL', 'UCL']) for (const date of ['2026-10-19', '2026-11-21']) {
    const h = harness({ active: true, embedded: true, selectedLeague: league }, `?sport=${league}&date=${date}&view=schedule`);
    h.render();
    assert.doesNotMatch(h.html(), /data-official-coverage|data-reader-inventory/, 'initial board leaves both background archive reads unmounted');
    toggleHistoryTools(h);
    assert.match(h.html(), /data-reader-inventory/);
    toggleHistoryTools(h, false);
    assert.match(h.html(), new RegExp(`data-official-coverage="${league.toLowerCase()}"`), 'the production child only accepts the canonical lowercase scope');
    assert.match(h.html(), new RegExp(`data-board-date="${date}"`));
    h.render({ active: false, embedded: true, selectedLeague: league });
    assert.doesNotMatch(h.html(), /data-official-coverage/);
    h.unmount();
  }
});

await test('unopened inactive football does not fetch; embedded activation shares the home header and keeps the analysis provider mounted while hidden', async () => {
  const reportBusy = () => {};
  const h = harness({ active: false, embedded: true, selectedLeague: 'EPL', onBusyChange: reportBusy, otherBusy: true });
  h.render(); assert.equal(h.tree, null); assert.equal(h.requests.length, 0);
  h.render({ active: true, embedded: true, selectedLeague: 'EPL', onBusyChange: reportBusy, otherBusy: true }); assert.equal(h.requests.length, 1);
  assert.equal(h.tree.type, 'section'); assert.equal(h.tree.props.className, 'soccerApp soccerEmbedded');
  assert.doesNotMatch(h.html(), /<main|<header|<nav|FOOTBALL|\/soccer\?league/);
  h.requests[0].respond(response('EPL', '2026-10-19')); await h.settle();
  const provider = h.provider(); assert.ok(provider); assert.equal(provider.props.onBusyChange, reportBusy); assert.equal(provider.props.externalBusy, true); assert.match(h.html(), /data-reader/);
  h.render({ active: false, embedded: true, selectedLeague: 'EPL' });
  assert.equal(h.tree.props.hidden, true); assert.equal(h.provider().key, provider.key);
  assert.doesNotMatch(h.html(), /data-reader/); assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].options.signal.aborted, true); h.unmount();
});
await test('both unopened football tabs can read their own reminder while the visible tab stays on NBA', async () => {
  const date = '2026-12-06', now = Date.parse('2026-12-05T20:10:00Z');
  for (const selectedLeague of ['EPL', 'UCL']) {
    const reports = [], onHighScoreStatusChange = summary => reports.push(summary);
    const props = { active: false, embedded: true, selectedLeague, trackBetStatus: true, onHighScoreStatusChange };
    const nbaLocation = '?sport=NBA&view=schedule&date=2026-11-19';
    const h = harness(props, nbaLocation, now);
    h.render();
    assert.equal(h.requests.length, 1);
    const read = h.requests[0], url = new URL(read.url, 'https://fixture.invalid');
    assert.deepEqual(h.scopes.at(-1), { league: selectedLeague, date, view: 'markets', runId: '' });
    assert.equal(reports.at(-1).state, 'analysis_pending');
    assert.equal(url.pathname, '/api/soccer');
    assert.equal(url.searchParams.get('league'), selectedLeague.toLowerCase());
    assert.equal(url.searchParams.get('date'), date);
    assert.equal(url.searchParams.get('view'), 'markets');
    assert.equal(read.options.method || 'GET', 'GET');
    const board = { ...response(selectedLeague, date), view: 'markets', readerDates: [date], marketCoverage: { complete: true } };
    read.respond(board); await h.settle();
    assert.deepEqual(h.provider().props.games, board.games);
    assert.equal(h.provider().props.coverageComplete, true);
    assert.equal(h.provider().props.reminderOnly, true);
    assert.equal(typeof h.provider().props.onHighScoreStatusChange, 'function');
    assert.equal(h.provider().props.batchRequest, null);
    assert.doesNotMatch(h.html(), /data-reader(?:=|-inventory)|data-official-coverage/);
    assert.deepEqual(h.history, []);
    assert.equal(h.window.location.search, nbaLocation);
    const providerKey = h.provider().key;
    h.fireTimer(60000); h.render();
    h.requests.at(-1).respond({ ok: false, message: 'source temporarily unavailable' }); await h.settle();
    assert.deepEqual(h.provider().props.games, board.games, 'previously loaded analysis is retained for recovery');
    assert.equal(h.provider().props.reminderReady, false, 'failed refresh prevents cached results from verifying a betting reminder');
    h.window.location.search = `?sport=${selectedLeague}`;
    h.render({ ...props, active: true });
    assert.equal(h.provider().key, providerKey, 'opening the tracked board preserves the loaded result provider');
    h.unmount();
  }
});
await test('the embedded analyze-all button calls the parent orchestration and respects other league work', () => {
  let calls = 0, requestedDate; const h = harness({ embedded: true, onAnalyzeAll: date => { calls++; requestedDate = date; } }); h.render();
  const button = h.control('allLeagueAnalyzeButton'); assert.equal(button.type, 'button'); assert.equal(button.props.disabled, false);
  button.props.onClick(); assert.equal(calls, 1); assert.equal(requestedDate, '2026-10-19'); assert.equal(h.history.length, 0);
  h.render({ embedded: true, onAnalyzeAll: () => calls++, otherBusy: true }); assert.equal(h.control('allLeagueAnalyzeButton').props.disabled, true);
  h.unmount();
});
await test('top league action targets only the loaded EPL/UCL board and never invokes all-league orchestration', async () => {
  for (const league of ['EPL', 'UCL']) {
    let allCalls = 0;
    const props = { embedded: true, selectedLeague: league, onAnalyzeAll: () => allCalls++ };
    const h = harness(props, `?sport=${league}&date=2026-10-22&view=upcoming`);
    h.render(); assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled, true);
    const board = response(league, '2026-10-22');
    board.games.push({ ...board.games[0], id: `soccer:${league.toLowerCase()}:102`, date: '2026-10-23' });
    board.games.push({ ...board.games[0], id: `soccer:${league.toLowerCase()}:103`, status: 'final' });
    h.requests[0].respond(board); await h.settle();
    const button = h.control('soccerLeagueAnalyzeButton');
    assert.equal(button.props.disabled, false);
    assert.match(h.html(), new RegExp(`一鍵分析${league === 'EPL' ? '英超' : '歐冠'}`));
    assert.match(h.html(), /目前近期賽程.*未開賽 2 場/);
    button.props.onClick(); h.render();
    assert.equal(allCalls, 0); assert.equal(h.history.length, 0);
    assert.deepEqual(plain(h.provider().props.batchRequest), { id: 1, scope: `soccer:${league}:2026-10-22:upcoming` });
    assert.equal(h.provider().props.batchScope, `soccer:${league}:2026-10-22:upcoming`);
    assert.deepEqual(h.provider().props.games.map(game => game.date), ['2026-10-22', '2026-10-23', '2026-10-22']);
    h.render({ ...props, otherBusy: true });
    assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled, true);
    h.control('soccerLeagueAnalyzeButton').props.onClick(); h.render();
    assert.equal(h.provider().props.batchRequest.id, 1, 'busy work cannot create another request');
    h.unmount();
  }
});
await test('only a verified completion for this run, league and date releases its scoped controls', async () => {
  const date='2026-10-22',runId='wrun_soccer_scoped_202';
  for(const league of ['EPL','UCL']){
    const props={embedded:true,selectedLeague:league,otherBusy:true,onAnalyzeAll:()=>assert.fail('another batch'),
      allRun:{runId,state:'running',leagues:{[league]:{boardDate:date,status:'running'},NBA:{status:'running'}}}};
    const h=harness(props,`?sport=${league}&date=${date}&view=schedule&runId=${runId}`);
    h.render();h.requests[0].respond(response(league,date));await h.settle();
    const receipt={runId,league,date,busy:false},report=h.provider().props.onLeagueSettled;
    for(const wrong of [{runId:'wrun_other_101'},{league:'NBA'},{date:'2026-10-23'}]){
      report({...receipt,...wrong});h.render();
      assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled,true);
      assert.equal(h.provider().props.externalBusy,true);
    }
    assert.equal(h.control('soccerRefresh').props.disabled,false);
    report(receipt);h.render();
    assert.equal(h.provider().props.externalBusy,false);
    assert.equal(h.provider().props.batchPending,false);
    assert.equal(h.control('allLeagueAnalyzeButton').props.disabled,true);
    const action=h.control('soccerLeagueAnalyzeButton');assert.equal(action.props.disabled,false);
    action.props.onClick();h.render();assert.equal(h.provider().props.batchRequest.id,1);
    report({...receipt,busy:true});h.render();assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled,true);
    h.unmount();
  }
});
await test('league batch clicks never replay after switching a date/view or returning to an old board', async () => {
  const h = harness({ embedded: true }); h.render();
  h.requests[0].respond(response('EPL', '2026-10-19')); await h.settle();
  h.control('soccerLeagueAnalyzeButton').props.onClick(); h.render();
  assert.equal(h.provider().props.batchRequest.id, 1);
  const changeDate = date => find(h.tree, element => element.type === 'input' && element.props.type === 'date').props.onChange({ target: { value: date } });
  changeDate('2026-10-22'); h.render();
  h.requests.at(-1).respond(response('EPL', '2026-10-22')); await h.settle();
  assert.equal(h.provider().props.batchRequest, null);
  changeDate('2026-10-19'); h.render();
  assert.equal(h.provider().props.batchRequest, null);
  h.unmount();
});
await test('empty league boards expose no-target state without widening scope or starting another league', async () => {
  let allCalls = 0;
  const h = harness({ embedded: true, onAnalyzeAll: () => allCalls++ }); h.render();
  h.requests[0].respond({ ...response('EPL', '2026-10-19'), games: [] }); await h.settle();
  assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled, true);
  h.control('soccerLeagueAnalyzeButton').props.onClick(); h.render();
  assert.equal(h.provider().props.batchRequest, null); assert.equal(allCalls, 0); assert.equal(h.requests.length, 1);
  assert.match(h.html(), /目前沒有可分析的未開賽賽事/); h.unmount();
});
await test('UCL embedded requests and scope callbacks are isolated; foreign EPL responses are rejected', async () => {
  const h = harness({ embedded: true, selectedLeague: 'UCL' }, '?sport=UCL&date=2026-10-22&view=upcoming&runId=wrun_ucl_fixture_101');
  h.render(); assert.match(h.requests[0].url, /league=ucl&date=2026-10-22&view=upcoming/);
  assert.deepEqual(h.scopes.at(-1), { league: 'UCL', date: '2026-10-22', view: 'upcoming', runId: 'wrun_ucl_fixture_101' });
  h.requests[0].respond(response('EPL', '2026-10-22')); await h.settle();
  assert.match(h.html(), /賽事聯盟或日期不符/); assert.equal(h.provider(), null); h.unmount();
});
await test('manual dates survive old batch updates; an explicit batch result scope restores its date and run in place', async () => {
  const run = { runId: 'wrun_soccer_fixture_101', leagues: { EPL: { boardDate: '2026-10-20' }, UCL: { boardDate: '2026-10-22' } } };
  let props = { embedded: true, selectedLeague: 'EPL', allRun: run };
  const h = harness(props, '?sport=EPL&date=2026-10-20&view=schedule&runId=wrun_soccer_fixture_101'); h.render();
  const input = find(h.tree, element => element.type === 'input' && element.props.type === 'date');
  input.props.onChange({ target: { value: '2026-10-25' } }); h.render();
  assert.match(h.history.at(-1).url, /^\/\?sport=EPL&date=2026-10-25&view=schedule$/); assert.equal(h.scopes.at(-1).runId, '');
  props = { ...props, allRun: { ...run, status: 'complete', leagues: { ...run.leagues, EPL: { boardDate: '2026-10-20', status: 'complete' } } } };
  h.render(props); assert.equal(h.scopes.at(-1).date, '2026-10-25');
  props = { ...props, requestedScope: { league: 'EPL', date: '2026-10-20', runId: run.runId } }; h.render(props);
  assert.equal(h.scopes.at(-1).date, '2026-10-20'); assert.equal(h.scopes.at(-1).runId, run.runId);
  assert.match(h.history.at(-1).url, /^\/\?sport=EPL&date=2026-10-20&view=schedule&runId=/);
  const before = h.requests.length; h.render({ ...props, otherBusy: true }); assert.equal(h.requests.length, before, 'same requestedScope must not refetch');
  props = { ...props, allRun: { runId: 'wrun_soccer_newbatch_202', leagues: { EPL: { boardDate: '2026-10-26' } } } }; h.render(props);
  assert.equal(h.scopes.at(-1).date, '2026-10-26'); assert.equal(h.scopes.at(-1).runId, 'wrun_soccer_newbatch_202'); h.unmount();
});
await test('view buttons keep run scope and write only the root URL; backward navigation restores the requested view and date', () => {
  const h = harness({ embedded: true }, '?sport=EPL&date=2026-10-20&view=schedule&runId=wrun_soccer_fixture_101'); h.render();
  const tabs = h.control('soccerViewNav'); React.Children.toArray(tabs.props.children).find(button=>button.props.children==='近期賽程').props.onClick(); h.render();
  assert.equal(h.history.at(-1).url, '/?sport=EPL&date=2026-10-20&view=upcoming&runId=wrun_soccer_fixture_101');
  h.window.location.search = '?sport=EPL&date=2026-10-18&view=standings';
  for (const listener of h.listeners.get('popstate')) listener(); h.render();
  assert.deepEqual(h.scopes.at(-1), { league: 'EPL', date: '2026-10-18', view: 'standings', runId: '' }); h.unmount();
});
await test('fixed league instances have unique accessible date controls and a newly started first batch can update an open workspace', () => {
  const epl = harness({ embedded: true, selectedLeague: 'EPL' });
  const ucl = harness({ embedded: true, selectedLeague: 'UCL' }, '?sport=UCL&date=2026-10-22&view=schedule');
  epl.render(); ucl.render();
  const inputId = h => find(h.tree, element => element.type === 'input' && element.props.type === 'date').props.id;
  assert.equal(inputId(epl), 'soccer-date-epl'); assert.equal(inputId(ucl), 'soccer-date-ucl');
  for (const h of [epl, ucl]) assert.ok(find(h.tree, element => element.type === 'label' && element.props.htmlFor === inputId(h)));
  epl.render({ embedded: true, selectedLeague: 'EPL', allRun: { runId: 'wrun_new_first_batch_101', leagues: { EPL: { boardDate: '2026-10-20' } } } });
  assert.equal(epl.scopes.at(-1).date, '2026-10-20'); assert.equal(epl.scopes.at(-1).runId, 'wrun_new_first_batch_101');
  epl.unmount(); ucl.unmount();
});
await test('upcoming Reader scope follows match dates and saved-date navigation stays on the same root league', async () => {
  const h=harness({embedded:true,selectedLeague:'EPL'},'?sport=EPL&date=2026-10-29&view=upcoming');h.render();
  const board=response('EPL','2026-10-29');board.games=[{...board.games[0],date:'2026-10-31'},{...board.games[0],id:'soccer:epl:102',date:'2026-11-01'}];
  h.requests[0].respond(board);await h.settle();
  const reader=find(h.tree,element=>element.props?.games===board.games&&element.props?.view==='upcoming');assert.ok(reader);
  assert.equal(reader.props.date,'2026-10-29');assert.equal(reader.props.league,'EPL');
  toggleHistoryTools(h);
  const inventory=find(h.tree,element=>typeof element.props?.onSelectDate==='function');assert.ok(inventory);
  assert.equal(inventory.props.throughDate,'2026-11-01');
  inventory.props.onSelectDate('2026-10-25');h.render();
  assert.equal(h.history.at(-1).url,'/?sport=EPL&date=2026-10-25&view=schedule');
  assert.equal(h.scopes.at(-1).league,'EPL');assert.equal(h.scopes.at(-1).view,'schedule');h.unmount();
});
await test('legacy football route redirects to the root with valid query scope and strips unrelated controls', async () => {
  const route = fs.readFileSync('app/soccer/page.js', 'utf8').replace(/^import .*?;\n/gm, '').replace('export default async function', 'async function');
  let url; const ctx = vm.createContext({buildSoccerRanking, URLSearchParams, redirect: value => { url = value; } }); vm.runInContext(route, ctx);
  await ctx.SoccerPage({ searchParams: Promise.resolve({ league: 'ucl', date: '2026-10-22', view: 'upcoming', runId: 'wrun_ucl_fixture_101', analyzeAll: '1' }) });
  assert.equal(url, '/?sport=UCL&date=2026-10-22&view=upcoming&runId=wrun_ucl_fixture_101');
  await ctx.SoccerPage({ searchParams: Promise.resolve({ league: 'NBA', date: 'bad', runId: 'bad<script>' }) }); assert.equal(url, '/?sport=EPL');
});
await test('default markets ignores stale URL dates and shows both sides of midnight without date controls', async () => {
  for (const league of ['EPL','UCL']) {
    const h=harness({embedded:true,selectedLeague:league},`?sport=${league}&date=2026-10-01`,Date.parse('2026-11-22T15:00:00Z'));
    h.render();
    assert.match(h.requests[0].url,new RegExp(`league=${league.toLowerCase()}&date=2026-11-22&view=markets`));
    assert.doesNotMatch(h.html(),/type="date"|aria-label="前一天"|aria-label="後一天"/);
    h.fireTimer(30000);h.render();
    assert.equal(h.requests.length,1,'a slow board request must survive the 30 second refresh tick');
    assert.equal(h.requests[0].options.signal.aborted,false);
    const board={...response(league,'2026-11-22'),view:'markets',readerDates:['2026-11-22','2026-11-23','2026-12-20']};
    board.games=[{...board.games[0],startTime:'2026-11-22T15:30:00Z'},
      {...board.games[0],id:`soccer:${league.toLowerCase()}:102`,date:'2026-11-23',startTime:'2026-11-22T17:00:00Z'}];
    h.requests[0].respond(board);await h.settle();
    assert.deepEqual(h.provider().props.games.map(game=>game.date),['2026-11-22','2026-11-23']);
    assert.match(h.html(),/23:30/);assert.match(h.html(),/01:00/);
    assert.match(h.html(),/全部已讀盤口（跨日）.*未開賽 2 場/);
    const reader=find(h.tree,element=>element.props?.view==='markets'&&element.props?.readerDates);
    assert.deepEqual(reader.props.readerDates,board.readerDates,'unmatched or distant Reader dates remain available');
    h.control('soccerLeagueAnalyzeButton').props.onClick();h.render();
    assert.equal(h.provider().props.batchRequest.scope,`soccer:${league}:markets`);
    const providerKey=h.provider().key;
    h.advance(3600000);h.fireTimer(30000);h.render();
    assert.equal(h.scopes.at(-1).date,'2026-11-23');
    assert.equal(h.provider().key,providerKey,'midnight must not unmount the live analysis workspace');
    assert.deepEqual(h.provider().props.games,board.games,'keep the old board while the new day refresh is pending');
    assert.equal(h.provider().props.batchRequest.scope,`soccer:${league}:markets`,'a queued cross-date analysis must not reset at midnight');
    const refreshed={...board,date:'2026-11-23',games:[board.games[1]],readerDates:['2026-11-23']};
    h.requests.at(-1).respond(refreshed);await h.settle();
    assert.equal(h.provider().key,providerKey);assert.equal(h.provider().props.games.length,1);
    h.unmount();
  }
});
await test('open rankings retain only the scheduled identity across a Reader outage spanning Taipei midnight', async () => {
  for (const league of ['EPL', 'UCL']) {
    const date = '2026-11-22', nextDate = '2026-11-23';
    const props = { embedded: true, selectedLeague: league, openScope: { dates: [nextDate], revision: 0, busy: false } };
    const h = harness(props, `?sport=${league}`, Date.parse('2026-11-22T15:59:00Z'));
    const board = { ...response(league, date), view: 'markets', readerDates: [nextDate] };
    const game = { ...board.games[0], date: nextDate, startTime: '2026-11-22T17:30:00Z',
      readerMarketFresh: true, readerPrices: [{ observedAt: '2026-11-22T15:59:00Z' }] };
    h.render();
    h.requests[0].respond({ ...board, games: [game] }); await h.settle();
    assert.deepEqual(h.provider().props.games, [game]);
    const providerKey = h.provider().key;
    function assertHeld() {
      assert.equal(h.provider().key, providerKey);
      assert.deepEqual(h.provider().props.games, []);
      assert.deepEqual(Array.from(h.provider().props.rankingGames, g => g.id), [game.id], `${league} retains the upcoming fixture through midnight`);
      const [held] = h.provider().props.rankingGames;
      assert.equal(held.readerMarketFresh, false);
      assert.equal(held.readerPrices.length, 0);
      assert.match(h.html(), /場盤口待更新，排名保留/);
    }
    for (const day of [date, nextDate]) {
      h.advance(30000); h.fireTimer(30000); h.render();
      assert.equal(h.scopes.at(-1).date, day);
      if (day === nextDate) assertHeld();
      h.requests.at(-1).respond({ ...board, date: day, games: [], readerDates: [] }); await h.settle();
      assertHeld();
    }
    h.advance(30000); h.fireTimer(30000); h.render();
    const reopened = { ...game, readerPrices: [{ observedAt: '2026-11-22T16:00:30Z' }] };
    h.requests.at(-1).respond({ ...board, date: nextDate, games: [reopened] }); await h.settle();
    assert.deepEqual(h.provider().props.games, [reopened]);
    assert.deepEqual(Array.from(h.provider().props.rankingGames), [reopened]);
    h.advance(Date.parse(game.startTime) - Date.parse(reopened.readerPrices[0].observedAt));
    h.fireTimer(30000); h.render();
    h.requests.at(-1).respond({ ...board, date: nextDate, games: [] }); await h.settle();
    assert.equal(h.provider().props.rankingGames.length, 0, 'drop the retained fixture at kickoff');
    h.unmount();
  }
});
await test('open workspaces exclude future and expired quotes from live games at the same boundaries as the ranking', async () => {
  for (const league of ['EPL', 'UCL']) {
    const date = '2026-11-22', now = Date.parse('2026-11-22T15:00:00Z');
    const props = { embedded: true, selectedLeague: league, openScope: { dates: [date], revision: 0, busy: false } };
    const h = harness(props, `?sport=${league}`, now);
    const board = { ...response(league, date), view: 'markets', readerDates: [date] };
    const games = [-60000, 0, 179999, 180000].map((age, index) => ({
      ...board.games[0], id: `soccer:${league.toLowerCase()}:${101 + index}`, sourceId: String(101 + index),
      readerMarketFresh: true, readerPrices: [{ observedAt: new Date(now - age).toISOString() }],
      startTime: '2026-11-22T15:30:00Z',
    }));
    h.render();
    h.requests[0].respond({ ...board, games }); await h.settle();
    assert.deepEqual(h.provider().props.games, games.slice(1, 3));
    assert.deepEqual(Array.from(h.provider().props.rankingGames), games);
    h.unmount();
  }
});
await test('both open-only buttons ignore a selected historical date and reload market heads after the batch', async () => {
  for (const league of ['EPL', 'UCL']) {
    const calls = [];
    const props = {
      embedded: true, selectedLeague: league,
      openScope: { dates: ['2026-11-22', '2026-11-23'], revision: 0, busy: false, analyze: (...args) => calls.push([league, ...args]) },
      onAnalyzeAll: (...args) => calls.push(['all', ...args]),
    };
    const h = harness(props, `?sport=${league}&date=2026-10-01&view=schedule`, Date.parse('2026-11-22T15:00:00Z'));
    h.render();
    h.control('soccerLeagueAnalyzeButton').props.onClick(); h.render();
    assert.deepEqual(calls, [[league]]);
    assert.equal(h.requests[0].options.signal.aborted, true);
    assert.equal(h.history.at(-1).url, `/?sport=${league}&view=markets`);
    assert.doesNotMatch(h.html(), /type="date"/);
    const board = { ...response(league, '2026-11-22'), view: 'markets', readerDates: ['2026-11-22', '2026-11-23'] };
    const first = { ...board.games[0], startTime: '2026-11-22T15:30:00Z', readerMarketFresh: true };
    const second = { ...first, id: `soccer:${league.toLowerCase()}:102`, date: '2026-11-23', startTime: '2026-11-22T17:00:00Z' };
    const stale = { ...second, id: `soccer:${league.toLowerCase()}:103`, readerMarketFresh: false };
    h.render({ ...props, requestedScope: { view: 'markets' } });
    h.requests.at(-1).respond({ ...board, games: [first, second, stale] }); await h.settle();
    assert.deepEqual(h.provider().props.games, [first, second]);
    assert.deepEqual(Array.from(h.provider().props.rankingGames), [first, second, stale]);
    assert.equal(h.provider().props.openMode, true); assert.equal(h.provider().props.batchRequest, null);
    assert.match(h.html(), /23:30/); assert.match(h.html(), /01:00/); assert.match(h.html(), /另有 1 場待更新/);
    h.control('allLeagueAnalyzeButton').props.onClick(); h.render();
    assert.deepEqual(calls, [[league], ['all']]);
    h.render({ ...props, openScope: { ...props.openScope, busy: true, revision: 1 } });
    assert.equal(h.requests.length, 2, 'a different job finishing cannot interrupt the current board');
    assert.equal(h.provider().props.openRevision, 0);
    assert.equal(h.control('soccerLeagueAnalyzeButton').props.disabled, true);
    assert.equal(h.control('allLeagueAnalyzeButton').props.disabled, true);
    h.render({ ...props, openScope: { ...props.openScope, revision: 1 } });
    assert.equal(h.provider().props.openRevision, 1);
    assert.equal(h.requests.length, 3);
    h.requests.at(-1).respond({ ...board, games: [second] }); await h.settle();
    assert.deepEqual(h.provider().props.games, [second]);
    h.render({ ...props, openScope: { ...props.openScope, revision: 2 } });
    h.requests.at(-1).respond({ ...board, games: [] }); await h.settle();
    assert.deepEqual(h.provider().props.games, []);
    assert.ok(h.provider().props.rankingGames.some(g => g.id === second.id));
    assert.ok(h.provider().props.rankingGames.every(g => !g.readerMarketFresh && g.readerPrices.length === 0));
    assert.match(h.html(), /場盤口待更新，排名保留/);
    h.unmount();
  }
});
await test('cross-date responses reject malformed Reader dates instead of fetching arbitrary dates',async()=>{
  const h=harness({embedded:true},'?sport=EPL',Date.parse('2026-11-22T15:00:00Z'));h.render();
  h.requests[0].respond({...response('EPL','2026-11-22'),view:'markets',readerDates:['2026-02-30']});await h.settle();
  assert.match(h.html(),/跨日盤口日期不完整/);assert.equal(h.provider(),null);h.unmount();
});

await test('restored Reader dates wake only the active league and coalesce behind a slow board',async()=>{
  const props={embedded:true,selectedLeague:'EPL',openScope:{dates:['2026-11-22'],revision:0,busy:false}};
  const h=harness(props,'?sport=EPL&view=markets',Date.parse('2026-11-22T15:00:00Z'));
  h.render();
  const board={...response('EPL','2026-11-22'),view:'markets',readerDates:['2026-11-22','2026-11-23']};
  board.games=[{...board.games[0],startTime:'2026-11-22T15:30:00Z',readerMarketFresh:false,readerPrices:[]}];
  h.requests.at(-1).respond(board);await h.settle();
  const wake=()=>find(h.tree,el=>el.props?.onResume)?.props.onResume;
  const before=h.requests.length;
  assert.match(h.html(),/已配對 1 場，等待有效新盤/);
  wake()('UCL','2026-11-22');wake()('EPL','2026-11-24');h.render();
  assert.equal(h.requests.length,before);
  wake()('EPL','2026-11-22');h.render();
  assert.equal(h.requests.length,before+1);
  wake()('EPL','2026-11-23');wake()('EPL','2026-11-22');h.render();
  assert.equal(h.requests.length,before+1);assert.equal(h.requests.at(-1).options.signal.aborted,false);
  h.requests.at(-1).respond(board);await h.settle();
  assert.equal(h.requests.length,before+2);
  h.requests.at(-1).respond({...board,games:[{...board.games[0],readerMarketFresh:true,
    readerPrices:[{period:'FT',kind:'TOTAL',line:'2.5',side:'over',water:.9,observedAt:'2026-11-22T14:59:59Z'}]}]});
  await h.settle();assert.equal(h.provider().props.games.length,1);
  assert.equal(h.requests.length,before+2);h.unmount();
});

console.log(`Soccer embedded main workspace: ${passed} shipped component and route behavior groups passed.`);
