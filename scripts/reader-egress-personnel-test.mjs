import assert from 'node:assert/strict';
import { soccerSqlFixture } from './helpers/soccer-sql-fixture.mjs';
import { soccerPredictionLiveFixture } from './helpers/soccer-prediction-live-fixture.mjs';
import { compareSoccerPersonnel } from '../lib/soccer/personnel-audit.js';

const fixture=await soccerSqlFixture();
const original=globalThis.__SOCCER_TEST_SQL;
const previous=Object.fromEntries(['DATABASE_URL','DATABASE_V2_URL','SESSION_SECRET'].map(k=>[k,process.env[k]]));
process.env.DATABASE_URL='postgres://fixture.invalid/personnel';
delete process.env.DATABASE_V2_URL;
const key='fixture-personnel';
let bytes=0;
const measured=globalThis.__SOCCER_TEST_SQL=async (...args)=>{
  const rows=await original(...args);
  bytes+=Buffer.byteLength(JSON.stringify(rows));
  return rows;
};
try{
  const {saveSoccerAnalysis,listSoccerAnalysis,listSoccerPersonnelBaseline}=await import('../lib/soccer/analysis-store.js');
  for(const league of ['epl','ucl']){
    process.env.SESSION_SECRET=key;
    const f=await soccerPredictionLiveFixture({league});
    const scope=[league,f.game.id,f.date];
    assert.deepEqual(await listSoccerPersonnelBaseline(...scope),[]);
    await saveSoccerAnalysis(f.build());
    bytes=0;
    const [full]=await listSoccerAnalysis(...scope,{limit:1});
    const originalBytes=bytes;
    bytes=0;
    const [small]=await listSoccerPersonnelBaseline(...scope);
    const compactBytes=bytes;
    assert.equal(small.revision,full.revision);
    assert.ok(compactBytes<originalBytes/5);
    const next=structuredClone(f.evidence);
    next.observedAt=new Date(f.now+1000).toISOString();
    next.phase='POSTSTART_AUDIT';
    next.teams.home.lineup.starters=Array.from({length:11},(_,i)=>({id:String(i+1)}));
    const result=compareSoccerPersonnel(full,next);
    assert.equal(result.teams.length,2);
    assert.deepEqual(compareSoccerPersonnel(small,next),result);
    console.log({league,originalBytes,compactBytes});
    process.env.SESSION_SECRET='rotated-fixture-key';
    assert.deepEqual(await listSoccerPersonnelBaseline(...scope),[full]);
    delete process.env.SESSION_SECRET;
    assert.deepEqual(await listSoccerPersonnelBaseline(...scope),[full]);
    process.env.SESSION_SECRET=key;
    // An invalid signature plus a modified fallback must never certify a baseline.
    globalThis.__SOCCER_TEST_SQL=async (...args)=>{
      const rows=await original(...args);
      for(const r of rows.flat()){
        if(r.proofs)r.proofs=['0'.repeat(64)];
        if(r.payload)r.payload.altered=true;
      }
      return rows;
    };
    await assert.rejects(listSoccerPersonnelBaseline(...scope),/HISTORY_CORRUPTED/);
    globalThis.__SOCCER_TEST_SQL=measured;
  }
}finally{
  for(const [k,v] of Object.entries(previous))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await fixture.close();
}
