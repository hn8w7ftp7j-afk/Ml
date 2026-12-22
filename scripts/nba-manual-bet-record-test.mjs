import assert from 'node:assert/strict';
import { normalizeNbaManualBetRecord } from '../lib/nba/manual-bet-record.js';
import { archiveNbaManualBetRecord, changeNbaManualBetRecordStatus, listNbaManualBetRecords } from '../lib/nba/manual-bet-store.js';
import { readNbaBetRetries, storeNbaBetRetries, stageNbaBetRetry, clearNbaBetRetry } from '../lib/nba/manual-bet-retry.js';
const input = { alreadyPlaced: true, gameId: 'nba:espn:game:401999001', date: '2026-10-06', marketKey: 'fullTotal', side: 'over', line: '216.5', water: .94, stake: 10000, away: '客隊', home: '主隊', startTime: '2026-10-05T23:00:00Z', executable: true, formalEligible: true, score: 8.9, settlementStatus: 'WIN' };
const record = normalizeNbaManualBetRecord(input);
assert.equal(record.executable, false); assert.equal(record.formalEligible, false);
assert.equal(record.calibrationEligible, false); assert.equal(record.settlementStatus, 'NOT_SETTLED');
assert.equal(record.evidenceStatus, 'MANUAL_UNVERIFIED'); assert.ok(!('score' in record));
for (const patch of [{alreadyPlaced:false}, {date:'2026-02-30'}, {gameId:'mlb:1'}, {side:'home'}, {marketKey:'moneyline'}, {line:'216+120'}, {water:NaN}, {stake:0}, {stake:1.001}, {stake:9999}]) {
  assert.throws(() => normalizeNbaManualBetRecord({...input,...patch}));
}
assert.throws(() => normalizeNbaManualBetRecord({...input,marketKey:'fullRunline',side:'home',line:'4+25'}));
assert.equal(normalizeNbaManualBetRecord({...input,marketKey:'fullRunline',side:'home',line:'4+25',lineSide:'away'}).lineSide, 'away');
const stored = new Map();
const db = async (strings,...values) => {
  const statement=strings.join('?');
  if (statement.includes('INSERT INTO')) {
    if(stored.has(values[0])) return [];
    const payload=JSON.parse(values[3]); stored.set(values[0],payload); return [{payload}];
  }
  return stored.has(values[0]) ? [{payload:stored.get(values[0])}] : [];
};
const first = await archiveNbaManualBetRecord(input,{db,prepareSchema:false,id:'first',now:Date.parse('2026-10-05T20:10:00Z')});
assert.equal(first.created,true); assert.equal(first.persistence,'durable_database');
const repeated = await archiveNbaManualBetRecord({...input,water:1.01,line:'220平',stake:10000},{db,prepareSchema:false,id:'second'});
assert.equal(repeated.created,false); assert.deepEqual(repeated.record,first.record);
assert.equal(repeated.record.line,'216.5'); assert.equal(stored.size,1);
const legacy = { ...first.record };
delete legacy.status;
const oldRows = await listNbaManualBetRecords(input.date, { prepareSchema: false,
  db: async () => [legacy, { ...legacy, status: 'CANCELLED' }, { ...legacy, status: 'INVALID' }].map(payload => ({ payload })) });
assert.deepEqual(oldRows.map(row => row.status), ['OPEN', 'CANCELLED', 'INVALID']);
assert.equal(legacy.status, undefined);
await assert.rejects(archiveNbaManualBetRecord(input,{db:async()=>{throw Error('database down');},prepareSchema:false}), /database down/);
await assert.rejects(archiveNbaManualBetRecord(input,{db:async()=>[],prepareSchema:false}), /永久保存確認/);
console.log('NBA manual archive PASS: explicit already-placed confirmation, immutable actual contract, durable acknowledgement, duplicate replay and no execution/eligibility/settlement claims');

let ticket = { ...first.record, id: '11111111-1111-4111-8111-111111111111' };
const statusDb = async (strings,...values) => {
  const statement = strings.join('?');
  if (statement.includes('UPDATE')) {
    const [patch,events,id,previous] = values;
    if (id !== ticket.id || (ticket.status || 'OPEN') !== previous) return [];
    ticket = {...ticket,...JSON.parse(patch),recordHistory:[...(ticket.recordHistory||[]),...JSON.parse(events)]};
    return [{payload:structuredClone(ticket)}];
  }
  return values[0] === ticket.id ? [{payload:structuredClone(ticket)}] : [];
};
const original = structuredClone(ticket);
const opts = {db:statusDb,prepareSchema:false,now:Date.parse('2026-10-05T20:25:00Z')};
const cancelled = await changeNbaManualBetRecordStatus(ticket.id,'cancel',opts);
assert.equal(cancelled.record.status,'CANCELLED'); assert.equal(cancelled.persistence,'durable_database');
for (const field of ['line','stake','water','recordedAt','side','marketKey']) assert.deepEqual(cancelled.record[field],original[field]);
const retry = await changeNbaManualBetRecordStatus(ticket.id,'cancel',{...opts,now:opts.now+5000});
assert.equal(retry.changed,false); assert.equal(retry.record.recordHistory.length,1); assert.equal(retry.record.cancelledAt,cancelled.record.cancelledAt);
const restored = await changeNbaManualBetRecordStatus(ticket.id,'restore',opts);
assert.equal(restored.record.status,'OPEN'); assert.equal(restored.record.recordHistory.length,2); assert.equal(restored.record.stake,10000);
await assert.rejects(changeNbaManualBetRecordStatus('bad','cancel',opts),/識別/);
await assert.rejects(changeNbaManualBetRecordStatus('22222222-2222-4222-8222-222222222222','cancel',opts),/不存在/);
await assert.rejects(changeNbaManualBetRecordStatus(ticket.id,'cancel',{...opts,db:async()=>{throw Error('offline');}}),/offline/);
console.log('NBA cancellation PASS: atomic state, immutable contract, old status default, duplicate cancellation, reversible archive and no transaction execution');

function storageFixture() {
  const values = new Map();
  return {
    get length() { return values.size; },
    key: i => [...values.keys()][i] ?? null,
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
}

const localStorage = storageFixture();
const newTab = () => ({ localStorage, sessionStorage: storageFixture() });
const tab = newTab(), nextTab = newTab();
const click = { ...input, analysisRevision: 'a'.repeat(64) };
const expected = { date: input.date, gameId: input.gameId, marketKey: input.marketKey, side: input.side,
  away: input.away, home: input.home, startTime: record.startTime, line: input.line, lineSide: null,
  water: input.water, stake: input.stake, alreadyPlaced: true, analysisRevision: click.analysisRevision };
const half = { ...expected, marketKey: 'firstHalfTotal', side: 'under', line: '113-50' };
const otherDate = { ...expected, date: '2026-10-07' };
stageNbaBetRetry(click, tab);
storeNbaBetRetries(click.date, new Map([['full', click]]), tab);
assert.deepEqual(readNbaBetRetries(click.date, nextTab), [expected], 'a fresh tab recovers the unfinished click');
assert.deepEqual(readNbaBetRetries(click.date, tab), [expected], 'local and session copies count once');
assert.doesNotMatch(localStorage.getItem(localStorage.key(0)), /score|settlementStatus|formalEligible|executable/);
stageNbaBetRetry({ ...click, water: .98, line: '219平', analysisRevision: 'b'.repeat(64) }, nextTab);
assert.deepEqual(readNbaBetRetries(click.date, nextTab), [expected], 'a later price cannot replace the original');
stageNbaBetRetry(half, nextTab);
stageNbaBetRetry(otherDate, nextTab);
assert.equal(localStorage.length, 3);
assert.equal(readNbaBetRetries(click.date, tab).length, 2);
assert.deepEqual(readNbaBetRetries(otherDate.date, tab), [otherDate]);
clearNbaBetRetry(first.record, tab);
assert.deepEqual(readNbaBetRetries(click.date, tab), [half], 'confirmation clears only that position');
assert.deepEqual(readNbaBetRetries(click.date, newTab()), [half]);
assert.deepEqual(readNbaBetRetries(otherDate.date, tab), [otherDate]);
clearNbaBetRetry(half, nextTab);
clearNbaBetRetry(otherDate, nextTab);
assert.equal(localStorage.length, 0);
for (const invalid of [first.record, { ...click, alreadyPlaced: false }, { ...click, action: 'cancel' },
  { ...click, analysisRevision: 'bad' }, { ...click, gameId: 'mlb:1' }]) stageNbaBetRetry(invalid, tab);
assert.equal(localStorage.length, 0);

stageNbaBetRetry(click, tab);
const savedKey = localStorage.key(0), savedRow = JSON.parse(localStorage.getItem(savedKey));
localStorage.setItem('other.application', 'keep');
for (const bad of ['{', JSON.stringify({ ...savedRow, stagedAt: Date.now() - 86400000 }),
  JSON.stringify({ ...savedRow, stagedAt: Date.now() + 86400000 }), JSON.stringify({ ...savedRow, side: 'under' }),
  JSON.stringify({ ...savedRow, line: 'invalid' }), JSON.stringify({ ...savedRow, alreadyPlaced: false })]) {
  localStorage.setItem(savedKey, bad);
  assert.deepEqual(readNbaBetRetries(otherDate.date, nextTab), []);
  assert.equal(localStorage.getItem(savedKey), null, 'startup purges expired or corrupt entries across all dates');
}
assert.equal(localStorage.getItem('other.application'), 'keep');
const clock = Date.now;
try {
  const start = clock(), lifetime = 86400000;
  Date.now = () => start;
  stageNbaBetRetry({ ...click }, tab);
  Date.now = () => start + lifetime - 1;
  const recovered = readNbaBetRetries(click.date, nextTab);
  assert.deepEqual(recovered, [expected]);
  storeNbaBetRetries(click.date, recovered, nextTab);
  Date.now = () => start + lifetime;
  storeNbaBetRetries(click.date, recovered, nextTab);
  assert.deepEqual(readNbaBetRetries(click.date, nextTab), [], 'sync does not extend a recovered request');
  assert.equal(localStorage.length, 1);
} finally { Date.now = clock; }
const sessionOnly = { sessionStorage: storageFixture(), get localStorage() { throw Error('disabled'); } };
sessionOnly.sessionStorage.setItem('nba.manual-bet-retry.v1|' + click.date, JSON.stringify([click]));
assert.deepEqual(readNbaBetRetries(click.date, sessionOnly), [expected], 'existing session retries remain usable');
storeNbaBetRetries(click.date, new Map([['one', click]]), sessionOnly);
stageNbaBetRetry(click, sessionOnly);
assert.deepEqual(readNbaBetRetries(click.date, sessionOnly), [expected]);
clearNbaBetRetry(first.record, sessionOnly);
assert.deepEqual(readNbaBetRetries(click.date, sessionOnly), []);
const disabled = { get localStorage() { throw Error('disabled'); }, get sessionStorage() { throw Error('disabled'); } };
stageNbaBetRetry(click, disabled);
storeNbaBetRetries(click.date, new Map([['one', click]]), disabled);
assert.deepEqual(readNbaBetRetries(click.date, disabled), []);
clearNbaBetRetry(first.record, disabled);
console.log('NBA unfinished archive recovery PASS: original quote and revision, per-position isolation, expiry, corruption and unavailable storage');
