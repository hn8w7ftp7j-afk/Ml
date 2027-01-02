import assert from 'node:assert/strict';
import { buildAnalystReport } from '../lib/analyst-report.js';

const now = Date.parse('2027-01-02T00:00:00.000Z');
const ago = hours => new Date(now - hours * 3600000).toISOString();
const fixture = {
  id:'a', league:'NBA', source:'BET', gameId:'g', market:'全場大小', direction:'OVER',
  away:'A', home:'B', pick:'大221.5', recordedAt:ago(6), startTime:ago(5), status:'SETTLED',
  awayScore:103, homeScore:99, stake:100, settledAt:ago(2), netProfit:-98.5,
  outcome:'LOSS', weightedEV:0.04, robustEV:0.01, score:7.4, winFraction:0, lossFraction:1,
};
const report = (rows, issues = []) => buildAnalystReport({ rows, issues }, { now });
const win = { ...fixture, id:'b', market:'上半大小', direction:'UNDER', homeScore:44, awayScore:56,
  pick:'小106.5', outcome:'HALF_WIN', stake:200, netProfit:91.5, winFraction:0.5, lossFraction:0 };
const shadow = { ...fixture, id:'c', source:'ANALYSIS', stake:1, netProfit:-0.985, winProbability:0.6, brier:0.36 };
const open = { ...fixture, id:'d', status:'OPEN' };

// No phantom numbers from missing, pending, self-declared, or simulated receipts.
const empty = report([]);
assert.equal(empty.summary.roi, null);
assert.equal(empty.summary.net, null);
assert.equal(empty.summary.maxDrawdown, null);
assert.equal(empty.summary.lossStreak, null);
assert.equal(empty.summary.expectedNet, null);
assert.equal(empty.alerts.length, 0);
const simulation = report([shadow, { ...shadow, league:'EPL', brier:1.12 }, { ...shadow, league:'UCL', brier:0.12 }]);
assert.equal(simulation.summary.games, 3);
assert.equal(simulation.summary.recorded, 0);
assert.equal(simulation.summary.net, null);
assert.equal(simulation.games[0].records[0].net, null);
assert.equal(simulation.markets.length, 0);
assert.deepEqual(simulation.forecasts.map(f => f.brier), [0.36, 1.12, 0.12]);
const partial = report([open, shadow]);
assert.equal(partial.games[0].status, 'partial');
assert.equal(partial.summary.settled, 0);
assert.equal(partial.games[0].records[0].net, null);
assert.equal(partial.games[0].records[0].periodScore, null);
assert.equal(partial.games[0].records[0].outcome, null);
assert.equal(report([win]).games[0].finalScore, null);
assert.equal(report([{ ...fixture, selfReported:true, outcome:null }]).summary.winRate, null);

const result = report([fixture, win, shadow, shadow, win]);
assert.equal(result.alerts.length, 0);
assert.equal(result.summary.reviewed, 1);
assert.equal(result.games[0].finalScore, '103：99');
assert.equal(result.games[0].records.length, 3);
assert.equal(result.games[0].records[1].periodScore, '56：44');
assert.equal(result.summary.analysisSettled, 1);
assert.equal(result.summary.settled, 2);
assert.equal(result.summary.net, -7);
assert.equal(result.summary.roi, -7/300);
assert.equal(result.summary.winRate, 0.5);
assert.equal(result.summary.expectedNet, 12);
assert.equal(result.summary.evNet, -7);
assert.equal(result.summary.maxDrawdown, 7);
assert.equal(result.summary.lossStreak, 1);
assert.equal(result.markets.length, 2);
assert.equal(result.games[0].status, 'reviewed');
assert.match(result.games[0].review, /預期/);
assert.equal(result.lastDay.net, -7);
assert.deepEqual(report([win, fixture, shadow]).summary, result.summary);

// No retrospective EV, no implicit zero. Compare only matching subsets.
const incomplete = report([fixture, { ...win, recordedAt:win.startTime }]);
assert.equal(incomplete.summary.evCount, 1);
assert.equal(incomplete.summary.expectedNet, 4);
assert.equal(incomplete.summary.evNet, -98.5);
assert.equal(incomplete.summary.net, -7);
assert.equal(incomplete.games[0].records[1].score, null);
assert.equal(incomplete.alerts[0].code, 'MODEL');
const blocked = report([{ ...fixture, qa:'BLOCK' }]);
assert.equal(blocked.summary.net, -98.5);
assert.equal(blocked.summary.evCount, 0);
assert.equal(blocked.alerts[0].code, 'QA');
assert.equal(report([{ ...fixture, robustEV:0.04 }]).alerts.length, 0);
const badModel = report([{ ...fixture, robustEV:0.05 }]);
assert.equal(badModel.summary.evCount, 0);
assert.equal(badModel.summary.net, -98.5);
assert.equal(badModel.alerts[0].severity, 'P0');

const manual = report([{ ...fixture, status:'MANUAL_REVIEW' }]);
assert.equal(manual.summary.net, null);
assert.equal(manual.alerts[0].code, 'MANUAL');
assert.equal(report([open]).alerts.length, 0);
assert.equal(report([{ ...open, startTime:ago(25), recordedAt:ago(26) }]).alerts[0].code, 'LATE');
assert.equal(report([fixture, { ...fixture, netProfit:1 }]).alerts[0].code, 'IDENTITY');
assert.equal(report([fixture, { ...fixture, netProfit:1 }]).summary.net, null);
assert.equal(report([{ ...fixture, netProfit:null }]).summary.net, null);
assert.equal(report([{ ...fixture, settledAt:ago(-1) }]).summary.net, null);
const collision = report([fixture, win, { ...shadow, homeScore:100 }]);
assert.equal(collision.alerts[0].code, 'SETTLEMENT');
assert.equal(collision.alerts[0].gameId, 'g');
assert.equal(collision.games[0].records[0].periodScore, null);
assert.equal(collision.summary.net, win.netProfit);
assert.equal(collision.games[0].finalScore, null);
assert.equal(collision.forecasts[0].brierCount, 0);
assert.equal(report([], ['測試來源','測試來源']).alerts.length, 1);

const losses = Array.from({ length:30 }, (_, i) => ({
  ...fixture, id:'x' + i, gameId:'g' + i, recordedAt:ago(i+10), startTime:ago(i+9), settledAt:ago(i+1),
}));
assert.equal(report(losses.slice(0, 5)).alerts.length, 0);
assert.equal(report(losses.map(r => ({ ...r, gameId:'one' }))).alerts.length, 0);
const adverse = report(losses);
assert.equal(adverse.summary.lossStreak, 30);
assert.equal(adverse.summary.maxDrawdown, 30*98.5);
assert.equal(adverse.lastDay.settled, 23);
assert.equal(adverse.lastWeek.settled, 30);
assert.deepEqual(adverse.alerts.map(a => a.code), ['DRIFT','LOSS']);
assert.deepEqual(report([...losses].reverse()).alerts, adverse.alerts);
assert.equal(report([...losses, { ...win, settledAt:ago(0.5) }]).summary.lossStreak, 0);
assert.equal(report(losses.map((r, i) => i % 2 ? { ...r, direction:'UNDER' } : r)).alerts.length, 0);
assert.equal(report(losses.map((r, i) => i % 2 ? { ...r, league:'MLB' } : r)).alerts.length, 0);
assert.throws(() => buildAnalystReport({}), /Missing analyst rows/);
console.log('Analyst report: source isolation, receipts, partial settlement, risk, pregame evidence and alerts verified');
