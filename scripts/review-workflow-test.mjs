import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { dbRow, context } from './review-soccer-test.mjs';
import { snapshot } from './review-nhl-test.mjs';
import { createSessionToken } from '../lib/security.js';
import { GET as cron } from '../app/api/cron/market-reviews/route.js';
import { GET as api } from '../app/api/analyst/markets/route.js';
import { buildMarketLineHistoryRows } from '../lib/market-line-history-v1.js';
import { prepare, indexSources } from '../lib/review/archives.js';
import { runReviews } from '../lib/review/worker.js';
import { readTiming } from '../lib/review/windows.js';
import { readReviews } from '../lib/review/read.js';

process.env.APP_PASSWORD='review-fixture';
process.env.SESSION_SECRET='review-fixture-session-test';
delete process.env.CRON_SECRET;
const req=(params='',headers={})=>new Request('https://fixture.test/api/analyst/markets'+params,{headers});
assert.equal((await cron(req())).status,401);
process.env.CRON_SECRET='local-testing-cron';
assert.equal((await api(req())).status,401);
const cookie='mlb_session='+await createSessionToken();
assert.equal((await cron(req('',{cookie}))).status,401);
for(const p of ['?league=NFL','?date=2026-02-30','?game=1&league=NBA','?offset=-1','?game=0'])
  assert.equal((await api(req(p,{cookie}))).status,400);

const pg=new PGlite();
function sql(parts,...params) {
  const query=parts.reduce((q,s,i)=>q+(i?'$'+i:'')+s,'');
  const run=async client=>(await client.query(query,params)).rows;
  return {run,then:(success,error)=>run(pg).then(success,error)};
}
sql.transaction=queries=>pg.transaction(async tx=>{
  const out=[];
  for(const q of queries) out.push(await q.run(tx));
  return out;
});

const now=context('EPL').now;
try {
  await prepare(sql);
  const missing=await indexSources(sql,now-1000);
  assert.equal(missing.nhl.state,'SOURCE_MISSING');
  assert.equal(missing.lines.added,null);
  await pg.exec(`CREATE TABLE tai888_market_line_history_v1(
    league varchar(5),board_date date,game_key varchar(80),game_pk bigint,observed_at timestamptz,
    state_hash char(16),markets text,source_hash char(32),reader_version varchar(20));
  CREATE TABLE sports_soccer_reader_observations_v2(
    league text,board_date date,source_observed_at timestamptz,observation_id text,content_hash text,
    payload jsonb,received_at timestamptz,persisted_at timestamptz);
  CREATE TABLE sports_nhl_snapshots_v1(kind text,record_key text,revision text,observed_at timestamptz,
    payload jsonb,created_at timestamptz);`);
  const insertSoccer=async r=>sql`INSERT INTO sports_soccer_reader_observations_v2 VALUES
    (${r.league},${r.board_date},${r.observed_at},${r.observation_id},${r.content_hash},
      ${JSON.stringify(r.payload)}::jsonb,${r.received_at},${r.persisted_at})`;
  await insertSoccer(dbRow('EPL'));
  await insertSoccer(dbRow('UCL'));
  const nhl=snapshot();
  await sql`INSERT INTO sports_nhl_snapshots_v1 VALUES('READER',${nhl.record_key},${nhl.revision},
    ${nhl.observed_at},${JSON.stringify(nhl.payload)}::jsonb,${nhl.created_at})`;
  for(let i=0;i<13;i++) {
    const [a]=buildMarketLineHistoryRows({league:'NBA',boardDate:'2026-12-20',
      observedAt:new Date(Date.parse('2026-12-19T22:00:00Z')+i*60000).toISOString(),games:[{
      boardTime:'07:00',awayCode:'CLE',homeCode:'NYK',fullTotal:{line:'230+50',overWater:i===12?.95:.94,underWater:.92}}]});
    await sql`INSERT INTO tai888_market_line_history_v1 VALUES(${a.league},${a.board_date},${a.game_key},null,
      ${a.observed_at},${a.state_hash},${a.markets},null,null)`;
  }
  const options={now,sql,providers:{fetchImpl:url=>context(url.includes('uefa.champions')?'UCL':'EPL').fetchImpl(url),
    loadNbaData:async()=>{throw Error('No schedule');}}};
  const first=await runReviews(options);
  assert.equal(first.sources.lines.added,13,JSON.stringify(first));
  assert.equal(first.sources.nhl.added,1);
  assert.equal(first.sources.soccer.added,2);
  const list=await readReviews({sql,now});
  assert.equal(list.games.length,4);
  const byLeague=l=>list.games.find(g=>g.league===l);
  const detail=(l,offset=0)=>readReviews({sql,now,game:byLeague(l).id,offset});
  for(const league of ['EPL','UCL']) {
    const game=byLeague(league);
    assert.equal(game.status,'FINAL',JSON.stringify(game));
    assert.equal(game.reviewed,15,JSON.stringify((await detail(league)).observations[0].directions[0]));
    assert.equal(game.captures,1);
    assert.equal(game.graded,1);
    const data=await detail(league);
    assert(!JSON.stringify(data).includes('fixture-reader-only'));
    assert.equal(data.observations[0].directions.find(d=>d.market==='全場讓分'&&d.side==='home').net,-.495);
  }
  assert.equal(byLeague('NBA').reviewed,null);
  assert.equal((await detail('NBA')).nextOffset,12);
  assert.equal((await detail('NBA',12)).observations.length,1);
  assert.equal((await detail('NBA')).observations[0].directions.find(d=>d.side==='over').water,.95);
  const hockey=await detail('NHL');
  assert(!JSON.stringify(hockey).includes('not-for-public-review'));
  assert.equal(hockey.observations[0].directions[0].water,.95);
  assert.equal((await readReviews({sql,now,league:'EPL',date:'2026-12-20'})).games.length,1);
  assert.equal((await readReviews({sql,now,date:'2026-12-21'})).games.length,0);
  const repeat=await runReviews({...options,now:now+1});
  assert.equal(repeat.graded,0);
  assert(Object.values(repeat.sources).every(x=>x.added===0));
  await insertSoccer(dbRow('EPL',{at:'2026-12-20T13:15:00.000Z'}));
  const late=await runReviews({...options,now:now+2});
  assert.equal(late.graded,1);
  assert.equal((await detail('EPL')).game.reviewed,30);
  assert.equal((await detail('UCL')).game.reviewed,15);
  const timing=await readTiming({league:'EPL',sql,now});
  assert.equal(timing.observedGames,1);
  assert.equal(timing.windows,1);
  assert.equal((await readTiming({league:'EPL',sql,now,sample:'forward'})).windows,0);
  console.log('PASS PostgreSQL Reader→index→result→all quotes→dashboard, no bets, isolation, retry, late receipt, no secrets');
} finally { await pg.close(); }
