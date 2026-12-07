import assert from 'node:assert/strict';
import { createAllLeagueAnalysisRun, updateAllLeagueAnalysisLeague, allLeagueStatusLabel, allLeagueLivePhase, applyAllLeagueLiveProgress } from '../lib/all-league-analysis-v117.js';
let run = createAllLeagueAnalysisRun('2026-10-24');
for (const id of ['MLB','NBA','EPL']) run = updateAllLeagueAnalysisLeague(run,id,{status:'queued',boardDate:'2026-10-24',total:3});
const row = {league:'NBA',date:run.date,total:3,settled:1,running:1,completed:1,failed:0};
let next = applyAllLeagueLiveProgress(run,[row]);
assert.equal(next.leagues.NBA.status,'running');
assert.equal(allLeagueStatusLabel(next.leagues.NBA.status,next.leagues.NBA),'分析中 1/3 場');
assert.equal(next.leagues.MLB.status,'queued');
assert.equal(next.leagues.EPL.status,'queued');
assert.match(next.leagues.NBA.message,/1\/3/);
next = applyAllLeagueLiveProgress(next,[{...row,settled:3,running:0,completed:2,failed:1}]);
assert.equal(next.leagues.NBA.status,'result_pending');
assert.equal(allLeagueStatusLabel(next.leagues.NBA.status,next.leagues.NBA),'結果待載入 3/3 場');
assert.equal(allLeagueStatusLabel('running',{total:3}), '分析中', 'old receipts without counts are preserved');
assert.notEqual(next.leagues.NBA.resultLoaded,true);
for (const invalid of [{date:'2026-10-23'},{total:4},{settled:4},{running:-1},{completed:2},{league:'NHL'}]) {
 assert.deepEqual(applyAllLeagueLiveProgress(run,[{...row,...invalid}]),run);
}
assert.deepEqual(applyAllLeagueLiveProgress(next,[row]),next);
assert.equal(allLeagueLivePhase({terminal:6,total:7}), '目前工作');
assert.equal(allLeagueLivePhase({terminal:7,total:7}), '各聯盟處理已結束，正在載入整批結果');
console.log('PASS live progress: real counters, queued leagues, scope isolation, no completion authority, invalid counters rejected');
