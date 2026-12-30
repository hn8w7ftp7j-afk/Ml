import assert from 'node:assert/strict';
import { regularMarket } from '../lib/nba/regular-markets.js';
import { analyzeNbaPreseason } from '../lib/nba/preseason-model.js';
import { buildNbaShadowRanking, buildNbaPreviousRanking, buildNbaShadowOrder } from '../lib/nba/shadow-ranking.js';
const date='2026-10-06', now=Date.parse('2026-10-05T19:50:00Z'), observedAt=new Date(now).toISOString();
const quotes={ fullTotal:{line:'232.5',overWater:.94,underWater:.94},fullRunline:{line:'3平',lineSide:'home',homeWater:.95,awayWater:.95},firstHalfTotal:{line:'115+50',overWater:.94,underWater:.96},firstHalfRunline:{line:'2-25',lineSide:'away',homeWater:.95,awayWater:.95} };
const make=(id,marketQuotes=quotes)=>{
 const game={league:'NBA',status:'scheduled',timeConfirmed:true,id:`nba:espn:game:${id}`,sourceId:String(id),seasonType:'preseason',season:{year:2027},taipeiDate:date,startTime:'2026-10-05T23:00:00Z',home:{id:'nba:espn:team:1'},away:{id:'nba:espn:team:29'}};
 return {game,quote:marketQuotes,observedAt,pageActivityAt:observedAt,canAnalyze:true,result:{...analyzeNbaPreseason(game,marketQuotes),league:'NBA',gameId:game.id,date,observedAt}};
};
const row=make(401999001), all=buildNbaShadowRanking([row],date,now);
assert.equal(all.entries.length,8);assert.ok(all.entries.every(x=>Number.isFinite(x.score)&&x.score>=1&&x.score<=8.9));assert.equal(all.currentGames,1);
assert.equal(new Set(all.entries.map(x=>x.stableKey)).size,8);
assert.ok(all.entries.every((x,i)=>!i||all.entries[i-1].score>=x.score));
assert.ok(all.entries.some(x=>x.expectedNet<0));
for (const key of Object.keys(quotes)) {
 const filtered=buildNbaShadowRanking([row],date,now,key);assert.equal(filtered.entries.length,2);assert.ok(filtered.entries.every(x=>x.marketKey===key));
 for(const e of filtered.entries){assert.equal(e.expectedNet,row.result.marketAnalyses[key].sides[e.side].expectedNet);assert.equal(e.water,key.endsWith('Total')?quotes[key][e.side==='over'?'overWater':'underWater']:quotes[key][`${e.side}Water`]);}
}
assert.equal(all.entries.find(x=>x.marketKey==='fullRunline'&&x.side==='home').role,'讓分');assert.equal(all.entries.find(x=>x.marketKey==='fullRunline'&&x.side==='away').role,'受讓');
assert.equal(all.entries.find(x=>x.marketKey==='firstHalfRunline'&&x.side==='away').role,'讓分');
const expired=buildNbaShadowRanking([row],date,now+180001);assert.equal(expired.entries.length,0);assert.equal(expired.outdatedGames,1);
const previous=buildNbaPreviousRanking([row],date,now+180001);
assert.equal(previous.entries.length,8);assert.equal(previous.gameCount,1);
assert.ok(previous.entries.every(entry=>entry.previousAnalysis&&entry.observedAt===observedAt));
assert.deepEqual(buildNbaPreviousRanking([row],date,now).entries,[]);
const changed={...row,quote:{...quotes,fullTotal:{...quotes.fullTotal,line:'240.5'}}};
assert.equal(buildNbaShadowRanking([changed],date,now).entries.length,0);
assert.equal(buildNbaPreviousRanking([changed],date,now,'fullTotal').entries[0].line,'232.5');
assert.equal(buildNbaPreviousRanking([row],date,Date.parse(row.game.startTime)).entries.length,0);
assert.equal(buildNbaPreviousRanking([row],'2026-10-07',now).entries.length,0);
assert.equal(buildNbaPreviousRanking([{...row,result:{...row.result,gameId:'nba:espn:game:123'}}],date,now).entries.length,0);
const mixed=[row,{...make(401999002),canAnalyze:false}];
assert.equal(buildNbaShadowRanking(mixed,date,now).entries.length,8);
assert.equal(buildNbaPreviousRanking(mixed,date,now).entries.length,8);
assert.ok(buildNbaPreviousRanking(mixed,date,now).entries.every(entry=>entry.game.id==='nba:espn:game:401999002'));
assert.equal(buildNbaShadowRanking([{...row,quote:{...quotes,fullRunline:{...quotes.fullRunline,lineSide:'away'}}}],date,now).entries.length,0);
assert.equal(buildNbaShadowRanking([{...row,game:{...row.game,startTime:observedAt}}],date,now).entries.length,0);
assert.equal(buildNbaShadowRanking([{...row,observedAt:new Date(now+1000).toISOString()}],date,now+1000).entries.length,8);
for(const result of [{...row.result,status:'insufficient'},{...row.result,status:'reference'},{...row.result,gameId:'nba:espn:game:123'},{...row.result,date:'2026-10-05'},{...row.result,executable:true}]) assert.equal(buildNbaShadowRanking([{...row,result}],date,now).entries.length,0);
const corrupt=structuredClone(row);corrupt.result.marketAnalyses.fullTotal.sides.over.winProbability=2;assert.equal(buildNbaShadowRanking([corrupt],date,now).entries.length,0);
const five=Array.from({length:5},(_,i)=>make(401999001+i,{fullTotal:quotes.fullTotal,fullRunline:quotes.fullRunline}));
assert.equal(buildNbaShadowRanking(five,date,now).entries.length,20);assert.deepEqual(buildNbaShadowRanking(five.slice().reverse(),date,now),buildNbaShadowRanking(five,date,now));
assert.equal(buildNbaShadowRanking([row,row],date,now).entries.length,8);
// Ordinary model has net estimates but no certified win probability: show null.
const regular={...row,result:{...row.result,modelVersion:'nba-total-pace-rest-v1',quote:quotes.fullTotal,assessment:{positiveExpectedNet:2,negativeExpectedNet:-4}}};
const legacy=buildNbaShadowRanking([regular],date,now);assert.equal(legacy.entries.length,2);assert.ok(legacy.entries.every(x=>x.winProbability===null));
console.log('NBA shadow ranking PASS: all eight sides, current five-game 20 directions, exact net/water/favorite, filters, progressive results, stale/start/identity guards, deterministic sorting and no invented win probability');

const orderedInput = all.entries.map((entry, i) => ({ ...entry, expectedNet: 6.56, robustExpectedNet: 1, score: i === 0 ? 6.9 : 7 + i / 10 }));
const later = orderedInput.map(entry => ({ ...entry, stableKey: 'later:' + entry.stableKey, game: { ...entry.game, id: 'nba:espn:game:401999999', startTime: '2026-10-06T00:00:00Z' } }));
const groups = buildNbaShadowOrder([...later, ...orderedInput].reverse());
assert.equal(groups.length, 2);
assert.equal(groups[0].gameDate, row.game.startTime);
assert.ok(groups.every(group => group.entries.every(entry => entry.score >= 7)));
assert.deepEqual(groups.flatMap(group => group.entries).map(entry => entry.betOrderIndex), Array.from({length:12}, (_,i)=>i+1));
assert.ok(groups.every(group => group.entries.every(e => e.marketKey !== 'firstHalfTotal' || e.side !== 'over')));
const marketOrder = ['全場讓分','全場大小','上半讓分','上半大小'];
assert.ok(groups.every(group => group.entries.every((entry,i)=>!i || marketOrder.indexOf(group.entries[i-1].market) <= marketOrder.indexOf(entry.market))));
assert.deepEqual(buildNbaShadowOrder(orderedInput), buildNbaShadowOrder(orderedInput.slice().reverse()));
console.log('NBA order PASS: shared MLB threshold, chronological game groups, market order, contiguous direction sequence');
const eligible = orderedInput.find(entry => entry.marketKey === 'firstHalfTotal' && entry.side === 'under');
assert.equal(buildNbaShadowOrder([eligible]).length, 1);
const screenshotEntry = { ...eligible, score: 7, expectedNet: 6.56, robustExpectedNet: -2.57 };
assert.deepEqual(buildNbaShadowOrder([screenshotEntry]), [], '截圖的 S7/W6.56/R-2.57 不得進候選');
for (const field of ['expectedNet', 'robustExpectedNet']) {
  for (const value of [0, -1, null, undefined, NaN, Infinity]) {
    assert.deepEqual(buildNbaShadowOrder([{ ...eligible, [field]: value }]), []);
  }
}
const original = structuredClone(all.entries);
buildNbaShadowOrder(all.entries);
assert.deepEqual(all.entries, original, '全部方向含負EV的原始資料必須保留');
assert.ok(all.entries.some(x => x.expectedNet < 0));
console.log('NBA order PASS: positive W/R gates, screenshot regression, all-direction preservation');

// Render the real ranking component; expired quotes must remain visibly labelled.
const { readFileSync } = await import('node:fs');
const { default: vm } = await import('node:vm');
const { transform } = await import('next/dist/build/swc/index.js');
const rankingModule = await import('../lib/nba/shadow-ranking.js');
const labelsModule = await import('../lib/nba/labels.js');
const readerTeams = await import('../lib/nba/reader-teams.js');
const displayModule = await import('../lib/nba/analysis-job-display.js');
const compiled = await transform(readFileSync(new URL('../app/nba/shadow-ranking.js', import.meta.url),'utf8'), {
 filename:'app/nba/shadow-ranking.js', module:{type:'commonjs'},
 jsc:{parser:{syntax:'ecmascript',jsx:true},transform:{react:{runtime:'automatic'}},target:'es2022'},
});
let uiView='ranking',uiFilter='all',uiHook=0;
const uiLedger = { status: 'ready', records: [] };
const sandbox={exports:{},Intl,Date,require(id){
 if(id==='react') return {useState:()=>[uiHook++===0?uiView:uiFilter,()=>{}]};
 if(id==='react/jsx-runtime')return {jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})};
 if(id.endsWith('/shadow-ranking.js'))return rankingModule;
 if(id.endsWith('/analysis-job-display.js'))return displayModule;
 if(id.endsWith('/labels.js'))return {...labelsModule,NBA_TEAM_LABELS:{}};
 if(id.endsWith('/reader-teams.js'))return readerTeams;
 if(id.endsWith('/bet-records.js'))return {NbaBetRecordButton:'BetRecordButton', useNbaBetLedger: () => uiLedger};
 throw Error(id);
}};
vm.runInNewContext(compiled.code,sandbox);
function nodes(value){
 if(Array.isArray(value))return value.flatMap(nodes);
 if(value&&typeof value==='object')return [value,...nodes(value.props?.children)];
 return value==null||value===false?[]:[value];
}
const render=(input,at,boardDate=date)=>{uiHook=0;return nodes(sandbox.exports.default({rows:input,date:boardDate,now:at,onAnalyze:()=>{},busy:false}));};
const linkedRow={ ...row, result: { ...row.result, game: row.game,
  persistence: { status: 'saved', persisted: true, revision: 'a'.repeat(64) } } };
const linkedButtons=render([linkedRow],now).filter(n=>n?.type==='BetRecordButton');
for (const correction of [
  { home: { id: 'nba:espn:team:2' } }, { away: { id: 'nba:espn:team:2' } },
  { home: row.game.away, away: row.game.home }, { startTime: '2026-10-05T23:05:00Z' },
]) {
  const revised = { ...linkedRow, game: { ...row.game, ...correction } };
  assert.equal(displayModule.nbaResultQuoteCurrent(revised, now), false);
  assert.equal(buildNbaShadowRanking([revised], date, now).entries.length, 0);
  assert.equal(buildNbaPreviousRanking([revised], date, now).entries.length, 0);
  assert.equal(rankingModule.buildNbaBetReminder([revised], date, now).analysisGameCount, 0);
}
assert.equal(linkedButtons.length,8);
assert.ok(linkedButtons.every(b=>b.props.entry.analysisRevision===linkedRow.result.persistence.revision));
const linkedOrder=buildNbaShadowOrder(buildNbaShadowRanking([linkedRow],date,now).entries
  .map(e=>({...e,score:8.5,expectedNet:4,robustExpectedNet:2}))).flatMap(g=>g.entries);
assert.equal(linkedOrder.length,7);
assert.equal(linkedOrder.filter(e => e.marketKey === 'firstHalfTotal').map(e => e.side).join(), 'under');
assert.ok(linkedOrder.every(e=>e.analysisRevision===linkedRow.result.persistence.revision));
const historicalButtons = (source, at = now + 180001) => render([source],at).filter(n => n?.type === 'BetRecordButton');
const restored = historicalButtons(linkedRow);
assert.equal(restored.length, 8);
assert.ok(restored.every(b => b.props.allowNew && b.props.entry.previousAnalysis
  && b.props.entry.analysisRevision === linkedRow.result.persistence.revision), 'original analysis receipt survives stale quotes');
assert.ok(rankingModule.buildNbaBetReminder([linkedRow],date,now+180001).candidates.every(e=>!e.analysisRevision));
for(const unverified of [{readOnly:true},{scheduleVerified:false},{game:{...row.game,timeConfirmed:false}}]){
  assert.ok(historicalButtons({...linkedRow,...unverified}).every(b => !b.props.allowNew && !b.props.entry.analysisRevision));
}
assert.equal(historicalButtons(linkedRow,Date.parse(row.game.startTime)).length,0);
const staleUi=render([row],now+180001);
assert.equal(staleUi.filter(n=>n?.props?.['data-nba-rank-key']).length,8);
assert.ok(staleUi.includes('上次分析｜歷史盤口'));
assert.ok(!staleUi.includes('尚無目前盤口的分析結果。'));
assert.equal(staleUi.filter(n=>n?.type==='BetRecordButton').length,8);
assert.ok(!render([row],now).includes('上次分析｜歷史盤口'));
{
  // Synthetic split markets. Check the per-card label even when a phone
  // has scrolled the section heading out of view. The scan is a day later.
  const split = make(401999007, {...quotes,
    fullTotal: {...quotes.fullTotal,line:'214平'}, firstHalfTotal:{...quotes.firstHalfTotal,line:'111平'}});
  const previousDay = '2026-10-05T13:41:02.263Z';
  const archived = { ...split, quote:null, awaitingQuote:true, canAnalyze:false,
    result:{...split.result, source:{quoteObservedAt:previousDay}} };
  const archivedUi = render([archived],now+180001);
  for (const [key,label,line,other] of [['fullTotal','全場大小（兩隊合計）','214平','111平'],
    ['firstHalfTotal','上半大小（兩隊合計）','111平','214平']]) {
    const card = archivedUi.find(n=>n?.props?.['data-nba-rank-key']===`${split.game.id}:${key}:over`);
    assert.equal(card.props.children[0].props.children,null);
    const values = nodes(card);
    assert.ok(values.includes(label) && values.includes(line) && !values.includes(other));
    assert.ok(values.some(v=>typeof v==='string' && /^10\/5\s+21:41（台灣）$/.test(v)) && values.includes('歷史 S'));
    assert.ok(values.includes('目前 Reader｜盤口已過期，等待新盤'));
  }
  const rechecking = render([{...archived,observedAt:null,pageActivityAt:null}],now);
  assert.ok(rechecking.includes('目前 Reader｜等待核對新盤'));
  assert.ok(!rechecking.includes('目前 Reader｜盤口已過期，等待新盤'));
  const live = render([split],now);
  assert.ok(live.includes('S 分數') && !live.includes('歷史 S'));
}
const laterRead = new Date(now + 19000).toISOString();
const unchangedPrice = render([{...row, observedAt:laterRead, pageActivityAt:laterRead}], now + 19000);
assert.ok(unchangedPrice.includes('Reader 讀盤 ') && unchangedPrice.includes('03:50:19'),
  'even an unchanged quote shows the latest verified Reader capture in Taiwan time');
const timedRow = { ...linkedRow, observedAt: laterRead, readerVersion: '2.1.79 EPL-UCL',
  nbaSourceUpdatedAt: observedAt, nbaSourceUpdateKind: 'NBA_MARKET_CHANGE',
  result: { ...linkedRow.result, source: { quoteObservedAt: new Date(now + 2000).toISOString() } } };
const clocks = render([timedRow], now + 19000);
assert.ok(clocks.includes('NBA 盤面變動 03:50:00（掃描前 19 秒）') && clocks.includes('03:50:19'));
assert.ok(clocks.includes('03:50:02'), 'analysis time is the actual model input observation, not the initial job request');
for (const [nbaSourceUpdateKind, label] of [['DOCUMENT_LOAD', '原盤載入'], ['NBA_QUOTE_RENDER', 'NBA 報價重繪']]) {
  assert.ok(render([{ ...timedRow, nbaSourceUpdateKind }], now + 19000).includes(`${label} 03:50:00（掃描前 19 秒）`));
}
for (const missing of [{ nbaSourceUpdatedAt: undefined, readerVersion: '2.1.78' }, { nbaSourceUpdateKind: undefined }, { nbaSourceUpdatedAt: laterRead }]) {
  const legacy = render([{ ...timedRow, ...missing }], now + 19000);
  assert.ok(legacy.includes('來源行情時間未確認'));
  assert.ok(!legacy.includes('NBA 盤面變動 03:50:00（掃描前 19 秒）'));
}
{
  const old = make(401999008, { ...quotes, firstHalfTotal: { line: '120.5', overWater: .93, underWater: .93 } });
  const game = { ...old.game, status: 'scheduled', timeConfirmed: true, away: { ...old.game.away, abbreviation: 'MEM' },
    home: { ...old.game.home, abbreviation: 'ATL' } };
  const board = { ...old.quote, league: 'NBA', boardDate: date, boardTime: '07:05', marketStatus: 'open',
    home: game.home, away: game.away, awayCode: 'MEM', homeCode: 'ATL' };
  const show = quote => render([{ ...old, game, quote }], now);
  const link = input => show(input).find(node => node?.type === 'a')?.props.href;
  assert.equal(link(board), '/market-line-history?league=NBA&from=2026-10-06&through=2026-10-06&gameKey=07%3A05%7CMEM%7CATL');
  assert.ok(show(board).filter(n=>n?.type==='details').every(d=>!nodes(d).includes('查看本場盤口變動')),
    'readers can inspect a changed line without expanding the model details');
  const away = readerTeams.resolveNbaReaderTeam('GSW');
  const aliasRow = { ...old, game: { ...game, away }, quote: { ...board, away, awayCode: 'GSW' } };
  assert.ok(render([aliasRow], now).some(el => el?.props?.href?.endsWith('07%3A05%7CGSW%7CATL')));
  for (const invalid of [{ league: 'MLB' }, { boardTime: null }, { boardDate: '2026-10-07' },
    { homeCode: 'CHI' }, { away: game.home }]) assert.equal(link({ ...board, ...invalid }), undefined);
  const moved = { ...board, firstHalfTotal: { ...board.firstHalfTotal, line: '120平' } };
  const ui = show(moved);
  assert.ok(ui.includes('目前 Reader｜小分 120平｜水位 0.930'));
  assert.ok(ui.includes('上次分析｜') && ui.includes('120.5') && !ui.includes('分析盤口｜'));
  const oldButtons = ui.filter(n => n?.type === 'BetRecordButton');
  assert.ok(oldButtons.every(b => b.props.allowNew && b.props.entry.previousAnalysis));
  assert.ok(oldButtons.filter(b=>b.props.entry.marketKey==='firstHalfTotal').every(b=>b.props.entry.line==='120.5'));
  assert.equal(old.result.marketAnalyses.firstHalfTotal.sides.under.pushProbability, 0);
  const next = make(401999008, { ...quotes, firstHalfTotal: moved.firstHalfTotal });
  assert.ok(next.result.marketAnalyses.firstHalfTotal.sides.under.pushProbability > 0);
  assert.ok(render([{ ...next, game, quote: moved }], now).includes('分析盤口｜'));
}
// Synthetic change on the same side, same water. Never attach the previous
// S to a changed first-half handicap, even while recomputation is pending.
{
  const original = make(401999009, { ...quotes, firstHalfRunline: { line:'3+50', lineSide:'home', homeWater:.94, awayWater:.94 } });
  const away = { ...readerTeams.resolveNbaReaderTeam('CHA'), name:'夏洛特黃蜂' };
  const home = { ...readerTeams.resolveNbaReaderTeam('ATL'), name:'亞特蘭大老鷹' };
  const game = { ...original.game, away, home };
  const board = { ...original.quote, league:'NBA', boardDate:date, boardTime:'04:35', marketStatus:'open',
    away, home, awayCode:'CHA', homeCode:'ATL' };
  for (const line of ['2', '2平', '2.5']) {
    const updated = { ...original, game, quote:{ ...board, firstHalfRunline:{ ...board.firstHalfRunline, line } } };
    assert.equal(buildNbaShadowRanking([updated],date,now,'firstHalfRunline').entries.length,0);
    const card = render([updated],now).find(n=>n?.props?.['data-nba-rank-key']===`${game.id}:firstHalfRunline:away`);
    const contents = nodes(card);
    assert.ok(contents.includes('歷史 S') && contents.includes('3+50'));
    assert.ok(contents.includes(`目前 Reader｜亞特蘭大老鷹讓 ${line}｜夏洛特黃蜂受讓水位 0.940`));
    assert.ok(contents.some(n=>n?.props?.href?.endsWith('04%3A35%7CCHA%7CATL')));
  }
}
// The archived CHI/CHA observation moved from home 1.5 to home 2+50,
// both at 0.94. Keep the saved score bound to its original quote.
const savedPrices={...quotes,firstHalfRunline:{line:'1.5',lineSide:'home',homeWater:.94,awayWater:.94}};
const saved=make(401909318,savedPrices);
saved.game={...saved.game,status:'scheduled',timeConfirmed:true,home:{...saved.game.home,name:'夏洛特黃蜂'},away:{...saved.game.away,name:'芝加哥公牛'}};
const latest={...savedPrices,league:'NBA',boardDate:date,marketStatus:'open',home:saved.game.home,away:saved.game.away,
  marketStates:{firstHalfRunline:'AVAILABLE',fullTotal:'AVAILABLE'},firstHalfRunline:{...savedPrices.firstHalfRunline,line:'2+50'}};
const changedRow={...saved,quote:latest};
const historicalHome=(input,at=now)=>{
  const rowNode=render([input],at).find(node=>node?.props?.['data-nba-rank-key']===`${saved.game.id}:firstHalfRunline:home`);
  return nodes(rowNode);
};
const home=historicalHome(changedRow);
assert.ok(home.includes('上次分析｜') && home.includes('1.5'));
assert.ok(home.includes('目前 Reader｜夏洛特黃蜂讓 2+50｜讓方水位 0.940'));
assert.equal(home.find(node=>node?.type==='BetRecordButton').props.entry.line,'1.5');
assert.equal(home.find(node=>node?.type==='BetRecordButton').props.allowNew,true,'recording on the previous card uses the displayed 1.5, never the new 2+50');
const half=market=>({...changedRow,quote:{...latest,firstHalfRunline:market}});
assert.ok(historicalHome(half({...savedPrices.firstHalfRunline,homeWater:.99})).includes('目前 Reader｜夏洛特黃蜂讓 1.5｜讓方水位 0.990'));
assert.ok(historicalHome(half({line:'2+50',lineSide:'away',homeWater:.91,awayWater:1.02})).includes('目前 Reader｜芝加哥公牛讓 2+50｜夏洛特黃蜂受讓水位 0.910'));
assert.ok(historicalHome(half(null)).includes('目前 Reader｜尚未讀到此市場盤口'));
const changedTotal={...changedRow,quote:{...latest,fullTotal:{line:'222+30',overWater:.885,underWater:1.024}}};
assert.ok(render([changedTotal],now).includes('目前 Reader｜大分 222+30｜水位 0.885'));
assert.ok(render([changedTotal],now).includes('目前 Reader｜小分 222+30｜水位 1.024'));
assert.ok(historicalHome({...changedRow,canAnalyze:false,quote:{...latest,marketStatus:'locked',availabilityEvidence:'EXPLICIT_SOURCE_LOCK',firstHalfRunline:null}}).includes('目前 Reader｜來源已鎖盤'));
assert.ok(historicalHome({...changedRow,pageActivityAt:new Date(now-180000).toISOString()}).includes('目前 Reader｜盤口待更新'));
for(const uncertain of [{...changedRow,readOnly:true},{...changedRow,scheduleVerified:false},
  {...changedRow,game:{...saved.game,timeConfirmed:false}},{...changedRow,quote:{...latest,home:latest.away}}]){
  assert.ok(historicalHome(uncertain).includes('目前 Reader｜本場盤口尚未核對'));
}
assert.equal(historicalHome(changedRow,Date.parse(saved.game.startTime)).length,0);
assert.ok(!historicalHome({...changedRow,quote:{...latest,firstHalfRunline:savedPrices.firstHalfRunline}}).includes('上次分析｜'));
uiView='order';
const staleOrderUi=render([row],now+180001);
assert.equal(staleOrderUi.filter(n=>n?.props?.['data-nba-rank-key']).length,buildNbaShadowOrder(previous.entries).flatMap(group=>group.entries).length);
const qualifiedKeys = buildNbaShadowOrder(all.entries).flatMap(group => group.entries.map(entry => entry.stableKey));
assert.ok(qualifiedKeys.length > 0);
const recordedEntry = all.entries.find(entry => entry.stableKey === qualifiedKeys[0]);
const record = {date, id:'record-1', gameId:row.game.id, marketKey:recordedEntry.marketKey, side:recordedEntry.side,
  away:'客隊',home:'主隊',line:recordedEntry.line,water:recordedEntry.water,lineSide:recordedEntry.lineSide,status:'OPEN',stake:10000};
{
  // An unchanged scan can be recent while the actual source has expired.
  const waiting = { ...linkedRow, observedAt: new Date(now + 165000).toISOString(),
    canAnalyze: false, awaitingQuote: true };
  const at = now + 180001;
  const copy = cards => cards.filter(n => ['string', 'number'].includes(typeof n)).join('');
  const keys = cards => cards.map(n => n?.props?.['data-nba-rank-key']).filter(Boolean);
  for (const view of ['ranking','order']) {
    uiView = view;
    const expected = keys(render([linkedRow],now,[date]));
    const repriced = render([{ ...linkedRow, quote: { ...linkedRow.quote, fullTotal: { ...linkedRow.quote.fullTotal, line:'299平' } } }],now,[date]);
    assert.match(copy(repriced), /目前盤口待重新分析/);
    assert.doesNotMatch(copy(repriced), /0 場分析/);
    const cards = render([waiting],at,[date]);
    assert.deepEqual(keys(cards), expected);
    assert.equal(cards.filter(n => n === '歷史盤｜不列入即時候選').length,expected.length);
    assert.ok(cards.filter(n=>n?.props?.['data-nba-rank-key']).every(n=>n.props.children[0].props.children===null));
    assert.ok(copy(cards).includes('1 場等待新盤。'));
    assert.ok(copy(cards).includes(`1 場｜${expected.length} 個方向`));
    assert.doesNotMatch(copy(cards),/0 場分析|即時分析|目前沒有符合門檻|尚無目前盤口|重新分析|分析盤口｜/);
    const buttons = cards.filter(n => n?.type === 'BetRecordButton');
    assert.equal(buttons.length, expected.length);
    assert.ok(buttons.every(b => b.props.allowNew && b.props.entry.previousAnalysis && b.props.entry.awaitingQuote
      && b.props.entry.analysisRevision === linkedRow.result.persistence.revision));
    const stillFresh = {...make(401999002), observedAt:waiting.observedAt, pageActivityAt:waiting.observedAt};
    const mixedCards = render([stillFresh,waiting],at,[date]);
    assert.ok(copy(mixedCards).includes('即時分析 1 場'));
    assert.ok(copy(mixedCards).includes('1 場等待新盤。'));
    assert.equal(mixedCards.filter(n => n === '重新分析').length, keys(render([stillFresh],at,[date])).length);
    // A pending arrival cannot be promoted by stale local flags or a future scan.
    assert.deepEqual(keys(render([{...linkedRow,awaitingQuote:true}],now,[date])),expected);
    assert.ok(!copy(render([{...linkedRow,awaitingQuote:true}],now,[date])).includes('分析盤口｜'));
    assert.equal(keys(render([waiting],Date.parse(waiting.game.startTime),[date])).length,0);
    const noAnalysis = {...waiting, result:null};
    uiLedger.attempts = new Map([['pending',record]]);
    const pending = render([noAnalysis],at,[date]);
    assert.ok(pending.includes('待確認方向'));
    assert.doesNotMatch(copy(pending),/目前沒有符合門檻|尚無目前盤口/);
    uiLedger.records = [record];
    const stored = render([noAnalysis],at,[date]);
    assert.ok(stored.includes('已下注方向') && !stored.includes('待確認方向'));
    assert.equal(stored.filter(n => n?.type === 'BetRecordButton').length,1);
    uiLedger.records = [];
    delete uiLedger.attempts;
    const recovered=render([linkedRow],now,[date]);
    assert.deepEqual(keys(recovered),expected);
    assert.doesNotMatch(copy(recovered),/等待新盤|上次分析｜歷史盤口/);
  }
}
for (const records of [[], [record], [{...record,status:'CANCELLED'}], [record]]) {
  uiLedger.records = records;
  for (const at of [now, now + 180001]) {
    const cards = render([row], at);
    const buttons = cards.filter(n => n?.type === 'BetRecordButton');
    assert.equal(buttons.length,qualifiedKeys.length);
    assert.ok(buttons.every(b => b.props.allowNew === true), 'same archive action in both fresh and previous order groups');
    const visibleKeys = cards.map(node => node?.props?.['data-nba-rank-key']).filter(Boolean);
    assert.deepEqual(visibleKeys, qualifiedKeys, 'saving, cancelling and restoring leave both candidate orders intact');
    assert.ok(!render([row],at).includes('已下注方向'), 'a saved direction already in its group is never duplicated');
  }
}
const excludedRow={...row,result:null};
uiLedger.records=[record,{...record,id:'other-date',date:'2030-01-01'},{...record,id:'other-game',gameId:'nba:espn:game:99999999'}];
for (const view of ['ranking','order']) {
  uiView=view;
  const shown=render([excludedRow],now);
  assert.ok(shown.includes('已下注方向'), 'a ledger reload restores the saved ticket even before results');
  const tickets=shown.filter(node=>node?.type==='BetRecordButton');
  assert.equal(tickets.length,1);
  assert.equal(tickets[0].props.entry.game.id,record.gameId);
  assert.equal(tickets[0].props.entry.marketKey,record.marketKey);
  assert.equal(tickets[0].props.entry.side,record.side);
  assert.equal(tickets[0].props.allowNew,false);
  assert.equal(render([excludedRow],Date.parse(row.game.startTime)).filter(node=>node?.type==='BetRecordButton').length,0);
  uiFilter=record.marketKey.includes('Runline')?'fullTotal':'fullRunline';
  assert.ok(!render([excludedRow],now).includes('已下注方向'),'different market/period is kept separate');
  uiFilter='all';
}
uiView='order';
const belowGate=all.entries.find(entry=>!qualifiedKeys.includes(entry.stableKey));
assert.ok(belowGate);
uiLedger.records=[{...record,marketKey:belowGate.marketKey,side:belowGate.side}];
const belowUi=render([row],now);
assert.ok(belowUi.includes('已下注方向'));
assert.deepEqual(belowUi.map(node=>node?.props?.['data-nba-rank-key']).filter(Boolean),qualifiedKeys,
  'saved tickets do not change score thresholds or candidate numbering');
uiLedger.records=[{...uiLedger.records[0],status:'CANCELLED'}];
assert.ok(!render([row],now).includes('已下注方向'));
uiLedger.records=[];
console.log('NBA ranking UI PASS: accepted stale results and record controls stay visible with original-price warning; fresh results are not duplicated and candidate gates remain intact');

// Header-only display fixtures: legacy and composite opening results share the
// actual 7.2 gate; no valuation is supplied or inferred from these fixtures.
for(const modelVersion of ['nba-regular-cross-season-v1','nba-opening-composite-totals-v6-margins-v1']) {
 const openingUi=render([{...row,result:{modelVersion}}],now);
 const text=openingUi.filter(n=>typeof n==='string').join(' ');
 assert.ok(text.includes('S ≥ 7.2'));
 assert.ok(!text.includes('7.0'));
 assert.ok(!text.includes('大小分尚待驗證'));
 assert.ok(!text.includes('歷史季前賽球季'));
}
assert.ok(render([row],now).includes('候選順序｜7.0 分以上・W/R 為正'));
console.log('NBA ranking copy PASS: both existing opening models show their unchanged 7.2 gate, preseason retains 7.0, no obsolete totals block or wrong stress-period description');

// Two real regularMarket stress blocks in a synthetic December neutral fixture.
// The regular model can publish W without an R, and the previous capture can
// predate the persisted opening-model diagnostic.
uiView='ranking'; uiFilter='all';
const decDate='2026-12-12',decAt='2026-12-11T17:43:53Z',decNow=Date.parse(decAt);
const decGame={...row.game,seasonType:'regular',neutralSite:true,taipeiDate:decDate,startTime:'2026-12-12T01:00:00Z'};
const decQuotes={fullTotal:{line:'213.5',overWater:.94,underWater:.94},fullRunline:{line:'2平',lineSide:'away',awayWater:.95,homeWater:.95}};
const historicalErrors=['2026-10-24','2026-11-24'].flatMap(date=>Array.from({length:30},(_,i)=>({date,error:(i%9)-4})));
const decMarkets=Object.fromEntries(Object.entries(decQuotes).map(([key,quote])=>[key,regularMarket(key,quote,key==='fullTotal'?215:3,historicalErrors,decDate)]));
const decPayload={modelVersion:'nba-regular-four-market-v1',league:'NBA',gameId:decGame.id,game:decGame,date:decDate,observedAt:decAt,status:'ready',executable:false,
  strictPointInTime:false,promotionEligible:false,regularAnalysis:{fullTotal:215,fullMargin:3,through:'2026-11-24',fullSamples:60},quotes:decQuotes,
  marketAnalyses:{...decMarkets,firstHalfTotal:{status:'unavailable'},firstHalfRunline:{status:'unavailable'}}};
const decRow={game:decGame,result:decPayload,quote:decQuotes,observedAt:decAt,pageActivityAt:decAt,canAnalyze:true};
const checkUnranked=(r,at)=>{
 const ui=render([r],at,decDate);
 const unranked=ui.filter(n=>n?.props?.['data-nba-rank-key']);
 assert.equal(unranked.length,4);
 for(const entry of unranked){
  assert.ok(nodes(entry).some(n=>typeof n==='string' && n.includes('2／3') && n.includes('中立場')));
  assert.equal(entry.props.children[0].props.children,null,'no numerical place without S');
  const text=nodes(entry).filter(n=>typeof n==='string').join('');
  assert.match(text,/W -?[0-9.]+%｜R —/);
  assert.doesNotMatch(text,/需重新分析以產生|—%/);
 }
 return ui;
};
assert.ok(checkUnranked(decRow,decNow).includes('0 個已評分｜未評分方向不列名次'));
assert.ok(checkUnranked(decRow,decNow+180001).includes('上次分析｜歷史盤口'));
checkUnranked({...decRow,game:{...decGame,neutralSite:false}},decNow+180001);
const nonNeutralCapture={...decRow,result:{...decPayload,game:{...decGame,neutralSite:false}}};
assert.ok(!render([nonNeutralCapture],decNow+180001,decDate).some(n=>typeof n==='string' && n.includes('中立場')),
 'new schedule data cannot explain the model selection of an old capture');
const currentEntries=buildNbaShadowRanking([decRow],decDate,decNow).entries;
assert.ok(currentEntries.every(e=>Number.isFinite(e.expectedNet)&&e.score===null&&e.robustExpectedNet===null));
assert.deepEqual(buildNbaShadowOrder(currentEntries),[]);
const mixedRow=structuredClone(decRow);
mixedRow.result.marketAnalyses.fullTotal=regularMarket('fullTotal',decQuotes.fullTotal,215,[
 ...Array.from({length:30},(_,i)=>({date:'2026-09-25',error:i%5})),...historicalErrors],decDate);
const mixedUI=render([mixedRow],decNow,decDate);
assert.ok(mixedUI.includes('2 個已評分｜未評分方向不列名次'));
assert.deepEqual(mixedUI.filter(n=>n?.props?.['data-nba-rank-key']).map(n=>n.props.children[0].props.children),[1,2,null,null]);
const mismatched=structuredClone(decRow);
mismatched.result.marketAnalyses.fullTotal.sides.over.scoreEvidence.targetDate='2026-12-11';
assert.match(buildNbaShadowRanking([mismatched],decDate,decNow).entries.find(e=>e.marketKey==='fullTotal'&&e.side==='over').scoreUnavailableReason,/尚未通過核對/);
console.log('NBA rank display PASS: partial regular evidence, neutral venue, saved captures, qualified and unranked directions, confirmed W alone never supplies R/S');

// Same Reader quote, different opening-points model. Reprice the prior center
// using its original distribution so this is a genuinely qualifying old side.
{
  const { analyzeNbaOpening, openingMarket } = await import('../lib/nba/opening-model.js');
  const { analyzeNbaOpeningTotalsV6Released } = await import('../lib/nba/opening-totals-v6-release.js');
  const { mergeNbaOpeningTotals } = await import('../lib/nba/opening-totals-integration.js');
  const { applyPointsModel } = await import('../lib/nba/points-model.js');
  const { pointsDistributions } = await import('../lib/nba/points-distribution.js');
  const { defaultTraining } = await import('../lib/nba/analysis-training.js');
  const { quarterTraining } = await import('../lib/nba/quarter-training.js');
  const { ESPN_NBA_TEAMS } = await import('../lib/nba/identity.js');
  const { nbaMarketDisplayState } = await import('../lib/nba/market-display-state.js');
  const { waitForNbaReader } = await import('../lib/nba/reader-analysis-wait.js');
  const date = '2026-12-14', observedAt = '2026-12-13T14:00:00.000Z', now = Date.parse(observedAt);
  const team = id => ({ id: 'nba:espn:team:' + id, sourceId: String(id), abbreviation: ESPN_NBA_TEAMS[id], league: 'NBA' });
  const game = { ...row.game, gamePk: 401999001, taipeiDate: date, season: { year: 2027, type: 'regular' },
    seasonType: 'regular', away: team(20), home: team(18), neutralSite: false, startTime: '2026-12-13T23:00:00Z', completed: false };
  const key = 'firstHalfRunline';
  const prices = { ...quotes, [key]: { ...quotes[key], line: '7.5', lineSide: 'home' } };
  const history = { regularHistory: defaultTraining.history, halfHistory: quarterTraining.history };
  const base = mergeNbaOpeningTotals(analyzeNbaOpening(game, prices, history),
    analyzeNbaOpeningTotalsV6Released(game, prices, history), game);
  const points = applyPointsModel(base, { game, observedAt, history: { status: 'ready', rows: [], anchors: {} } });
  const capture = result => ({ game, quote: { ...prices, marketStatus: 'open' }, observedAt, pageActivityAt: observedAt, canAnalyze: true,
    result: { ...result, league: 'NBA', game, gameId: game.id, date, observedAt, generatedAt: observedAt, persistence: linkedRow.result.persistence } });
  const current = capture(points), old = structuredClone(current);
  const spread = old.result.marketAnalyses[key], p = spread.pointsAdjustment;
  spread.quantity = p.quantity = p.halfMargin.unshrunk;
  delete p.halfMargin;
  delete old.result.pointsCalibration.halfMarginVersion;
  const errors = pointsDistributions('HR').mature.map(({year, date, error}) => ({year, date, errors: {halfMargin: error}}));
  spread.sides = openingMarket(key, spread.quote, {halfMargin: p.quantity}, errors, date, true, 2027, null, {finalMargin:true}).sides;
  for (const side of Object.values(spread.sides)) side.scoreEvidence.adjustmentVersion = p.version;
  assert.ok(displayModule.validOpeningResult(old.result, date));
  for (const valid of [capture(base), current]) {
    assert.equal(nbaMarketDisplayState(valid, key, now).matches, true);
    assert.equal(buildNbaShadowRanking([valid], date, now).entries.length, 8);
    assert.deepEqual(buildNbaPreviousRanking([valid], date, now).entries, []);
  }
  const isSpread = entry => entry.marketKey === key;
  const state = nbaMarketDisplayState(old, key, now);
  assert.equal(state.matches, false);
  assert.equal(state.label, '待補分析');
  assert.equal(state.previousRecord.analysisRevision, old.result.persistence.revision);
  const saved = buildNbaPreviousRanking([old], date, now).entries;
  assert.equal(saved.length, 2);
  assert.ok(saved.every(e => isSpread(e) && e.previousAnalysis && e.analysisRevision === old.result.persistence.revision));
  assert.ok(saved.some(e => e.score >= 7.2 && e.expectedNet > 0 && e.robustExpectedNet > 0));
  assert.deepEqual(buildNbaShadowOrder(saved), []);
  assert.deepEqual(buildNbaShadowRanking([old], date, now).entries,
    buildNbaShadowRanking([current], date, now).entries.filter(e => !isSpread(e)));
  assert.equal(buildNbaShadowRanking([old], date, now, key).pendingGames, 1);
  for (const scope of [date, [date]]) {
    assert.ok(rankingModule.buildNbaBetReminder([current], scope, now).candidates.some(isSpread));
    assert.ok(!rankingModule.buildNbaBetReminder([old], scope, now).candidates.some(isSpread));
  }
  assert.ok(!rankingModule.buildNbaBetReminder([old], date, now + 180001).candidates.some(isSpread));
  const onlySpread = structuredClone(old);
  for (const other of Object.keys(prices).filter(k => k !== key)) onlySpread.result.marketAnalyses[other] = {status:'unavailable'};
  assert.equal(rankingModule.buildNbaBetReminder([onlySpread], date, now).analysisGameCount, 0);
  // Another device saved a result while this device awaited a new Reader capture.
  const task = { game, nbaQuery: { id: game.sourceId, date, observedAt } };
  const earlier = new Date(now - 10000).toISOString();
  const wait = async result => {
    let clock = now - 5000;
    return waitForNbaReader({ date, rows: [{ ...old, observedAt: earlier, pageActivityAt: earlier }] }, game.sourceId, {
      signal: new AbortController().signal, now: () => clock, delay: async ms => { clock += ms; },
      read: async () => ({ date, league: 'NBA', rows: [result], readerStatus: 'fresh', tasks: [task] }),
    });
  };
  assert.deepEqual((await wait(old)).tasks, [task]);
  assert.match((await wait(current)).reason, /已讀取這次新盤的分析結果/);
  console.log('NBA K100 PASS: historical spread, independent markets, both reminder paths and Reader reuse');
}
