import { OpenedSoccerDetails } from './helpers/soccer-opened-details-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { transform } from 'next/dist/build/swc/index.js';
import { deterministicScore, SCORE_FORMULA_VERSION } from '../lib/deterministic-score.js';
import { soccerQuoteScorePresentation, soccerMarketScorePresentations } from '../lib/soccer/score-presentation.js';
import { soccerScoringReadiness, soccerQuoteScoringBlockers } from '../lib/soccer/scoring-readiness.js';
import { buildSoccerRanking, SOCCER_RANK_MARKETS, soccerMarketName } from '../lib/soccer/ranking.js';
import { soccerReaderPricesMatch } from '../lib/soccer/reader-price-check.js';
import { soccerHighScoreCandidates, summarizeSoccerHighScoreBets } from '../lib/soccer/league-bet-status.js';
import { soccerQuoteIdentity } from '../lib/soccer/candidate-qualification.js';
import { soccerRecordDirectionKey, soccerRecordKey } from '../lib/soccer/manual-record.js';
import { soccerReaderIdentityVerified } from '../lib/soccer/reader-identity-proof.js';
import { soccerTeamLabel } from '../lib/soccer/team-labels.js';
import { soccerMatchCard } from '../lib/soccer/match-card-transport.js';
import { soccerWaterRule, SOCCER_WATER_REVIEW_VERSION } from '../lib/soccer/water-review-policy.js';
import { candidateFixture } from './helpers/soccer-candidate-fixture.mjs';

// Explicit synthetic client fixtures. The package command uses the existing
// test-only identity loader; the unmocked identity regressions remain separate.
const now = Date.parse('2026-11-10T00:00:00Z'), at = new Date(now).toISOString();
const producerOnly = process.argv[2] === '--producer';
const contractPath = producerOnly ? process.argv[3] : process.argv[2];
assert.ok(!producerOnly || typeof contractPath === 'string' && contractPath.length > 0, 'Producer mode requires its actual service/DB output file');
const sha = character => character.repeat(64);
// Synthetic projections exercise UI filtering only. The server / DB cases
// below must bring their own actual review results.
function syntheticReview(game, q) {
  const rule = soccerWaterRule(game.league, q);
  if (!rule || q.predictionScore?.eligiblePrediction === false) return null;
  const { W, R } = q.predictionScore ?? q;
  const check = (factor, second = false) => {
    const weightedEV = W * factor, robustEV = R * factor;
    const S = deterministicScore({ weightedEV, robustEV, actualWater: true, qaPassed: true, executable: false }).score;
    return { S, W: weightedEV, R_model: robustEV, scenarioCount: 16,
      ...(second ? { artifactHash: sha('5'), confirmationVersion: 'synthetic', cutoff: at } : {}) };
  };
  return { version: SOCCER_WATER_REVIEW_VERSION, gameId: game.id, league: game.league,
    sourceQuoteKey: q.key, originalWater: q.water, ...rule, trialWater: +(q.water - rule.delta).toFixed(4),
    basePassed: true, passed: true, primary: rule.delta ? check(.9) : null,
    secondary: rule.dual ? check(1, true) : null, secondaryTrial: rule.dual && rule.delta ? check(.9, true) : null,
    reason: null, scenarioArtifactHash: sha('b'), formalEligible: false, executable: false };
}
function fixture(league = 'epl', W = .0435, R = .024, key = 'synthetic-price') {
  const game = { id: `soccer:${league}:123`, sourceId: '123', league, date: '2026-11-10', status: 'scheduled',
    startTime: new Date(now + 3600000).toISOString(), home: { name: '合成主隊', sourceId: '359' }, away: { name: '合成客隊', sourceId: '364' } };
  const score = deterministicScore({ weightedEV: W, robustEV: R, actualWater: true, qaPassed: true, executable: false }).score;
  const result = candidateFixture({ gameId: game.id, league, date: game.date, observedAt: at, persisted: true,
    publishedCurrent: true, analysisStatus: 'COMPLETED', evidence: { game }, formalScoringEnabled: true,
    qualification: { eligible: true }, directions: [{ period: 'FT', direction: 'TOTAL_OVER', eligible: true, score, W, R,
      qaFlag: 'WARN', quotes: [{ key, period: 'FT', unit: 'GOALS', kind: 'TOTAL', side: 'over', line: '2.5',
        lineSide: null, water: .95, fresh: true, prestart: true, provenance: { gameId: game.id, observedAt: at } }] }] }, now);
  result.formalScoringEnabled = false; result.qualification.eligible = false;
  result.predictionContext = { version: 'SOCCER-AVAILABLE-DATA-PREDICTION-v1', mode: 'PREDICTION', contextualGoalEffectApplied: false };
  const direction = result.directions[0], quote = direction.quotes[0];
  direction.score = direction.W = direction.R = null; direction.eligible = false; quote.eligible = false;
  quote.scoring = { formalScoringEnabled: false, executable: false, stages: [] };
  quote.predictionScore = { version: 'SOCCER-MODEL-PREDICTION-SCORE-v1', mode: 'PREDICTION', status: 'PREDICTION_SCORE_AVAILABLE',
    score, S: score, W, R, R_model: R, eligiblePrediction: score >= 7.2 && W > 0 && R > 0,
    accepted: false, formalEligible: false, formalScoringEnabled: false, executable: false, totalModelError: null, modelErrorMargin: null, modelValidation: 'UNVERIFIED',
    RInterpretation: 'MODEL_PARAMETER_Q10_STRESS_NOT_TOTAL_ERROR_ADJUSTED_R', scoreFormulaVersion: SCORE_FORMULA_VERSION,
    gameId: game.id, league, period: 'FT', sourceQuoteKey: quote.key,
    quote: { period: 'FT', kind: 'TOTAL', direction: 'OVER', sourceLine: quote.line, lineSide: null, water: quote.water, unit: 'GOALS' },
    provenance: { quoteHash: quote.key, distributionHash: sha('a'), scenarioArtifactHash: sha('b'), protocolHash: sha('c'),
      calculatedAt: at, validUntil: result.validUntil } };
  quote.predictionQualification = { version: 'SOCCER-CURRENT-PREDICTION-v1', status: 'CURRENT_PREDICTION',
    eligible: quote.predictionScore.eligiblePrediction, sourceQuoteKey: quote.key, quoteIdentity: soccerQuoteIdentity(quote),
    gameId: game.id, league, date: game.date, period: 'FT', direction: direction.direction,
    analysisRevision: result.revision, analysisRunId: result.analysisRunId,
    qualificationVersion: result.qualificationVersion, quoteGeneration: result.quoteGeneration,
    score, S: score, W, R_model: R, distributionHash: sha('a'), scenarioArtifactHash: sha('b'),
    checkedAt: at, validUntil: result.validUntil, formalEligible: false, executable: false };
  quote.waterReview = syntheticReview(result.evidence.game, quote);
  return { game: result.evidence.game, result, now };
}
function marketFixture(league, period, direction, key, W = .0435, R = .024) {
  const value = fixture(league, W, R, key), d = value.result.directions[0], q = d.quotes[0];
  const kind = direction.startsWith('TOTAL') ? 'TOTAL' : 'HANDICAP';
  const side = { TOTAL_OVER: 'over', TOTAL_UNDER: 'under', HANDICAP_HOME: 'home', HANDICAP_AWAY: 'away' }[direction];
  Object.assign(d, { period, direction });
  Object.assign(q, { period, kind, side, lineSide: kind === 'HANDICAP' ? 'away' : null });
  Object.assign(q.predictionScore, { period });
  Object.assign(q.predictionScore.quote, { period, kind, direction: side.toUpperCase(), lineSide: q.lineSide });
  Object.assign(q.predictionQualification, { period, direction, quoteIdentity: soccerQuoteIdentity(q) });
  q.waterReview = syntheticReview(value.game, q);
  return value;
}
const show = ({ game, result, now: clock }) => soccerQuoteScorePresentation({ result, direction: result.directions[0],
  quote: result.directions[0].quotes[0], displayGame: game, now: clock });
const rank = ({ game, result, now: clock }) => buildSoccerRanking([game], { [game.id]: { status: 'done', data: result } }, { now: clock });
if (!producerOnly) for (const league of ['epl', 'ucl']) {
  const live = marketFixture(league, 'FT', 'HANDICAP_HOME', 'reader-live');
  const source = live.result.directions[0].quotes[0];
  const price = { period: source.period, kind: source.kind, line: source.line, lineSide: source.lineSide,
    side: source.side, water: source.water, observedAt: new Date(now).toISOString() };
  const withPrices = readerPrices => ({...live,game:{...live.game,readerMarketFresh:true,readerPrices}});
  assert.equal(rank(withPrices([price])).entries.length,1,'a matching fresh display quote cannot change analysis authority');
  for(const prices of [[],...[{line:'2+25'},{water:price.water+.001},{side:'away'},{lineSide:'home'},{period:'HT'},
      {kind:'TOTAL'},{observedAt:new Date(now-180000).toISOString()},{observedAt:new Date(now+1).toISOString()}]
      .map(change=>[{...price,...change}]),[price,{...price,line:'1+75'}]]){
    const display=withPrices(prices);
    assert.equal(rank(display).entries.length,0,'cached analysis cannot survive a changed, closed or expired board');
    assert.equal(soccerHighScoreCandidates([display.game],{[display.game.id]:{status:'done',data:display.result}},
      {league,date:display.game.date,now}).candidates.length,0,'the high-score reminder uses the same live prices');
  }
  const value = fixture(league), before = JSON.stringify(value), presentation = show(value);
  assert.equal(presentation.scoreKind, 'PREDICTION'); assert.equal(presentation.status, 'PREDICTION_QUALIFIED');
  assert.equal(presentation.score, 8); assert.equal(presentation.eligiblePrediction, true); assert.equal(presentation.eligible, false);
  assert.equal(rank(value).entries.length, 1); assert.equal(rank(value).order.length, 1);
  assert.equal(rank(value).entries[0].prediction, true); assert.equal(rank(value).entries[0].formalEligible, false);
  const readiness = soccerScoringReadiness(value.result, now, value.game);
  assert.equal(readiness.predictionQuoteCount, 1); assert.equal(readiness.predictionQualifiedQuoteCount, 1);
  assert.equal(readiness.qualifiedQuoteCount, 0, 'prediction does not become a formally qualified quote');
  const reminder = soccerHighScoreCandidates([value.game], { [value.game.id]: { status: 'done', data: value.result } },
    { league, date: value.game.date, now });
  assert.equal(reminder.candidates.length, 1);
  assert.equal(summarizeSoccerHighScoreBets(reminder.candidates, { league, date: value.game.date,
    ledgerReady: true, analysisReady: true }).unbet, 1);
  assert.equal(JSON.stringify(value), before, 'display, readiness and both rankings preserve the immutable data');
  const alternatives = fixture(league, .4386, .3665, 'first');
  const second = fixture(league, .528, .4363, 'second');
  const highest = fixture(league, .6941, .5666, 'highest');
  const invalid = fixture(league, .9, -.01, 'ineligible');
  alternatives.result.directions[0].quotes.push(second.result.directions[0].quotes[0],
    highest.result.directions[0].quotes[0], invalid.result.directions[0].quotes[0]);
  const savedAlternatives = JSON.stringify(alternatives);
  const selected = rank(alternatives);
  assert.equal(selected.entries.length, 1, 'one eligible quote per game and market');
  assert.equal(selected.entries[0].W, .6941, 'highest eligible EV wins');
  assert.equal(selected.order[0].stableKey, selected.entries[0].stableKey, 'order view uses same winner');
  assert.equal(JSON.stringify(alternatives), savedAlternatives, 'all raw alternatives remain intact');
  alternatives.result.directions[0].quotes.reverse();
  assert.equal(rank(alternatives).entries[0].stableKey, selected.entries[0].stableKey, 'input order cannot change winner');
  // A higher eligible EV must win even when its stress score is lower.
  const highEV = fixture(league, .7, .001, 'lower-score-higher-ev');
  assert.ok(highEV.result.directions[0].quotes[0].predictionScore.score < selected.entries[0].score);
  alternatives.result.directions[0].quotes.push(highEV.result.directions[0].quotes[0]);
  assert.equal(rank(alternatives).entries[0].W, .7);
  highEV.result.directions[0].quotes[0].provenance.observedAt = new Date(now - 180000).toISOString();
  assert.equal(rank(alternatives).entries[0].W, .6941, 'expired highest EV cannot displace a current eligible quote');
  const tied = fixture(league, .5, .1, 'tie-low-r');
  const tieA = fixture(league, .5, .2, 'tie-a'), tieB = fixture(league, .5, .2, 'tie-b');
  tied.result.directions[0].quotes.push(tieA.result.directions[0].quotes[0], tieB.result.directions[0].quotes[0]);
  const tieWinner = rank(tied).entries[0];
  assert.equal(tieWinner.R, .2, 'equal W uses R only as a tie breaker');
  tied.result.directions[0].quotes.reverse();
  assert.equal(rank(tied).entries[0].stableKey, tieWinner.stableKey, 'equal W/R uses stable identity, not source order');
  const scoped = marketFixture(league, 'FT', 'HANDICAP_HOME', 'ft-handicap');
  for (const [period, direction] of [['FT', 'TOTAL_OVER'], ['HT', 'HANDICAP_HOME'], ['HT', 'TOTAL_OVER']]) {
    scoped.result.directions.push(marketFixture(league, period, direction, `${period}-${direction}`).result.directions[0]);
  }
  const opposite = marketFixture(league, 'FT', 'HANDICAP_AWAY', 'ft-handicap-away', .1, .04);
  scoped.result.directions.push(opposite.result.directions[0]);
  const scopeRank = rank(scoped);
  assert.deepEqual(scopeRank.entries.map(e => e.marketKey).sort(), ['FT:HANDICAP', 'FT:TOTAL', 'HT:HANDICAP', 'HT:TOTAL']);
  assert.equal(scopeRank.entries.find(e => e.marketKey === 'FT:HANDICAP').quote.side, 'away', 'opposite directions share one market winner');
  const scopedStates = {[scoped.game.id]:{status:'done',data:scoped.result}};
  const occupied = {...opposite.result.directions[0].quotes[0], league, gameId:scoped.game.id, date:scoped.game.date,
    line:'0',lineSide:'home',water:.81,status:'OPEN'};
  const rerank = (records,pending)=>buildSoccerRanking([scoped.game],scopedStates,{now,records,pending});
  const afterBet = rerank([occupied]);
  const otherSide = afterBet.entries.find(entry=>entry.marketKey==='FT:HANDICAP');
  assert.equal(otherSide.quote.side,'home','a recorded away bet on an older line yields the best qualifying home alternative');
  assert.equal(afterBet.order.find(entry=>entry.marketKey==='FT:HANDICAP').stableKey,otherSide.stableKey);
  const bothSides = [occupied,{...occupied,side:'home'}];
  assert.equal(rerank(bothSides).entries.filter(entry=>entry.marketKey==='FT:HANDICAP').length,0);
  assert.deepEqual(rerank(bothSides).entries.map(e=>e.marketKey).sort(),['FT:TOTAL','HT:TOTAL']);
  assert.equal(rerank(bothSides).watchEntries[0].marketKey,'HT:HANDICAP');
  assert.equal(afterBet.watchEntries[0].quote.side,'home','the newly selected full-time team takes priority');
  assert.equal(scopeRank.watchEntries.length,0,'opposite winners in the two periods stay independent');
  assert.equal(rerank([{...occupied,status:'CANCELLED'}]).entries.find(entry=>entry.marketKey==='FT:HANDICAP').quote.side,'away');
  const report = soccerHighScoreCandidates([scoped.game],scopedStates,{league,date:scoped.game.date,now});
  const market = report.candidates.filter(entry=>entry.marketKey==='FT:HANDICAP');
  const badge = (records,pending)=>summarizeSoccerHighScoreBets(market,{league,date:scoped.game.date,ledgerReady:true,records,pending});
  assert.equal(badge([occupied]).unbet,1,'the reminder uses the eligible opposite after excluding occupied directions');
  assert.equal(badge(bothSides).state,'all_bet');
  const pendingDirection = new Set([soccerRecordDirectionKey(occupied)]);
  assert.equal(rerank([],pendingDirection).order.find(entry=>entry.marketKey==='FT:HANDICAP').quote.side,'home',
    'an in-flight write holds all prices of its direction while the other side remains available');
  for (const prior of [[],[occupied],bothSides]) {
    const duringWrite = badge(prior,pendingDirection);
    assert.equal(duringWrite.state,'pending');
    assert.equal(duringWrite.recorded,null,'a pending record, cancel or restore cannot confirm a bet count');
  }
  assert.equal(badge(bothSides,new Set([soccerRecordDirectionKey({...occupied,period:'HT'})])).state,'all_bet');
  assert.equal(badge(bothSides).total,1,'the badge counts each eligible market once');
  const filtered = buildSoccerRanking([scoped.game], { [scoped.game.id]: { status: 'done', data: scoped.result } }, { now, market: 'HT:HANDICAP' });
  assert.equal(filtered.entries.length, 1); assert.equal(filtered.entries[0].marketKey, 'HT:HANDICAP');
  const low = fixture(league, .001, -.0001);
  assert.equal(show(low).status, 'BELOW_THRESHOLD'); assert.ok(show(low).score != null); assert.equal(rank(low).entries.length, 0);
  assert.equal(show({ ...value, now: now + 180000 }).status, 'HISTORICAL'); assert.equal(rank({ ...value, now: now + 180000 }).entries.length, 0);
  assert.equal(show({ ...value, game: { ...value.game, home: value.game.away, away: value.game.home } }).status, 'CONTEXT_CHANGED');
  for (const mutate of [
    q => { q.water = 1.1; }, q => { q.line = '3.5'; }, q => { q.period = 'HT'; },
    q => { q.predictionScore.S = 9; q.predictionScore.score = 9; },
    q => { q.predictionScore.totalModelError = 0; }, q => { q.predictionScore.modelValidation = 'PASS'; },
    q => { q.predictionScore.accepted = true; }, q => { q.predictionScore.formalScoringEnabled = true; }, q => { q.predictionScore.modelErrorMargin = 0; },
    q => { q.predictionScore.provenance.distributionHash = 'invalid'; },
  ]) {
    const changed = structuredClone(value); mutate(changed.result.directions[0].quotes[0]);
    assert.equal(show(changed).score, null); assert.equal(rank(changed).entries.length, 0);
  }
  const changedHead = structuredClone(value); changedHead.result.currentResearch.quoteGeneration = '999';
  assert.equal(show(changedHead).eligiblePrediction, false); assert.equal(rank(changedHead).entries.length, 0);
  const injected = structuredClone(value); delete injected.result.directions[0].quotes[0].predictionScore;
  Object.assign(injected.result.directions[0], { score: 10, W: 10, R: 10, eligible: true });
  assert.equal(show(injected).score, null); assert.equal(rank(injected).entries.length, 0);
}

if (!producerOnly) {
  const epl = fixture('epl', .08, .05, 'epl-price'), ucl = fixture('ucl', .1, .05, 'ucl-price');
  const both = buildSoccerRanking([epl.game, ucl.game], {
    [epl.game.id]: { status: 'done', data: epl.result }, [ucl.game.id]: { status: 'done', data: ucl.result },
  }, { now });
  assert.deepEqual(both.entries.map(e => e.game.league).sort(), ['epl', 'ucl'], 'matching source IDs in different leagues remain separate');
}

const marketSource = fs.readFileSync('app/soccer/market-panel.js', 'utf8').replace(/^import .*?;\n/gm, '').replace(/export function/g, 'function');
const marketCode = await transform(marketSource, { filename: 'prediction-market.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
const marketContext = vm.createContext({ SoccerDeferredDetails:OpenedSoccerDetails, React, Date, soccerQuoteScorePresentation,soccerMarketScorePresentations, soccerScoringReadiness, soccerQuoteScoringBlockers, SoccerRecordButtonGroup:({children})=>children,SoccerRecordButton: () => null });
vm.runInContext(marketCode.code, marketContext);
if (!producerOnly) for (const league of ['epl', 'ucl']) {
  const { game, result } = fixture(league);
  const quote = result.directions[0].quotes[0], priorAt = new Date(now - 240000).toISOString();
  const archive = { status: 'HISTORICAL_PREDICTION', league, date: game.date, gameId: game.id, startTime: game.startTime,
    homeId: game.home.sourceId, awayId: game.away.sourceId, neutralSite: false, revision: sha('f'), observedAt: priorAt,
    eligible: false, executable: false, quotes: [{ key: sha('7'), kind: 'TOTAL', side: 'over', line: '3.5', lineSide: null,
      period: 'FT', label: '大 3.5', water: .78, S: 8.1, W: .04, R: .02, observedAt: priorAt, calculatedAt: priorAt }] };
  const props = { historicalPrediction: archive, game, result, directions: result.directions, now };
  const render = value => renderToStaticMarkup(marketContext.SoccerMarketDirections(value));
  assert.doesNotMatch(render(props), /歷史賽前預測/, 'a current scored result has no fallback table');
  quote.predictionScore = { status: 'PREDICTION_SCORE_UNAVAILABLE', reason: 'SOCCER_SCORE_READER_TIME_INVALID' };
  quote.provenance.observedAt = priorAt;
  const markup = render(props);
  assert.match(markup, /歷史賽前預測/);
  assert.match(markup, /全場 大 3.5/); assert.match(markup, /8.1<\/td>/); assert.match(markup, /\+4.00%/);
  assert.match(markup, /分析時這筆原盤已滿 3 分鐘/);
  assert.doesNotMatch(markup, /無法評分：正式評分所需|無法評分：此版本尚未保存/);
  assert.doesNotMatch(markup.match(/<section[^>]+aria-label="歷史賽前預測"[^>]*>[\s\S]*?<\/section>/)[0], /<button/);
  assert.equal(rank({game,result,now}).entries.length, 0);
  for (const bad of [{gameId: 'soccer:epl:999'}, {date: '2026-11-11'}, {neutralSite: true}, {awayId: game.home.sourceId},
    {revision: result.revision}, {eligible: true}, {quotes: [{...archive.quotes[0], calculatedAt: at}]}]) {
    assert.doesNotMatch(render({...props, historicalPrediction: {...archive,...bad}}), /歷史賽前預測/);
  }
}

// The list of earlier prices can contain a perfectly valid prediction for
// another observation. Only the matching stale card may carry that score.
if (!producerOnly) for (const [league, period, slot] of [['epl', 'FT', 'TOTAL_OVER'], ['ucl', 'HT', 'HANDICAP_AWAY']]) {
  const { game, result } = marketFixture(league, period, slot, 'repeated-quote');
  const direction = result.directions[0], quote = direction.quotes[0];
  const observedAt = new Date(now - 180000).toISOString();
  const savedPrice = { key: quote.key, kind: quote.kind, side: quote.side, line: quote.line,
    lineSide: quote.lineSide, period, water: quote.water, label: '合成原盤', observedAt, calculatedAt: observedAt,
    S: 8.9, W: .12, R: .08 };
  const archive = { status: 'HISTORICAL_PREDICTION', league, gameId: game.id, date: game.date,
    startTime: game.startTime, homeId: game.home.sourceId, awayId: game.away.sourceId,
    neutralSite: false, eligible: false, executable: false, revision: sha('f'), observedAt, quotes: [savedPrice] };
  const props = { game, result, directions: result.directions, historicalPrediction: archive, now };
  const render = input => renderToStaticMarkup(marketContext.SoccerMarketDirections(input));
  const scores = html => Array.from(html.matchAll(/class="soccerQuoteScore [^"]+" aria-label="([^"]+)"/g), m => m[1]);
  const unavailable = '尚未產生 S 分數';
  assert.deepEqual(scores(render(props)), ['預測 S 8.0'], 'a scored current quote keeps its own score');

  const live = structuredClone(quote);
  quote.provenance.observedAt = observedAt;
  quote.predictionScore = { status: 'PREDICTION_SCORE_UNAVAILABLE', reason: 'SOCCER_SCORE_READER_TIME_INVALID' };
  const untouched = JSON.stringify(props);
  const expired = render(props);
  assert.deepEqual(scores(expired), ['歷史預測 S 8.9'], 'the same original price at the 3-minute cutoff shows its archive score');
  assert.match(expired, /<span>歷史預測 S<\/span><strong>8\.9<\/strong>/);
  assert.equal(JSON.stringify(props), untouched);
  assert.equal(rank({ game, result, now }).entries.length, 0);
  for (const [field, change] of Object.entries({
    key: sha('7'), period: period === 'FT' ? 'HT' : 'FT', kind: quote.kind === 'TOTAL' ? 'HANDICAP' : 'TOTAL',
    side: quote.side === 'over' ? 'under' : 'home', line: '3.5', water: .78,
    observedAt: new Date(now - 180001).toISOString(), ...(quote.kind === 'HANDICAP' ? { lineSide: 'home' } : {}),
  })) {
    const other = { ...archive, quotes: [{ ...savedPrice, [field]: change }] };
    assert.deepEqual(scores(render({ ...props, historicalPrediction: other })), [unavailable], `another ${field} cannot supply the card's score`);
  }
  for (const other of [{ ...archive, gameId: 'soccer:epl:999' }, { ...archive, revision: result.revision },
    { ...archive, quotes: [savedPrice, { ...savedPrice, S: 8.0, W: .0435, R: .024 }] }]) {
    assert.deepEqual(scores(render({ ...props, historicalPrediction: other })), [unavailable]);
  }
  assert.deepEqual(scores(render({ ...props, directions: [], unassignedQuotes: [quote] })), [unavailable]);
  const wrongSlot = { ...direction, direction: slot === 'TOTAL_OVER' ? 'TOTAL_UNDER' : 'HANDICAP_HOME' };
  assert.deepEqual(scores(render({ ...props, directions: [wrongSlot] })), [unavailable]);
  quote.sourceQuoteKey = sha('7');
  assert.deepEqual(scores(render(props)), [unavailable], 'a different source quote cannot borrow the archive score');
  quote.sourceQuoteKey = quote.key;

  result.analysisCutoff = new Date(now - 1).toISOString();
  assert.deepEqual(scores(render(props)), [unavailable], 'a quote under 3 minutes old at calculation cannot borrow a score');
  result.analysisCutoff = at;
  quote.predictionScore.reason = 'SOCCER_SCORE_READER_QUOTE_HASH_MISMATCH';
  assert.deepEqual(scores(render(props)), [unavailable], 'an integrity failure cannot borrow the historical score');
  quote.predictionScore.reason = 'SOCCER_SCORE_READER_TIME_INVALID';
  direction.quotes.push(live);
  assert.deepEqual(scores(render(props)), ['歷史預測 S 8.9', '預測 S 8.0'],
    'a new observation of the same key retains its own score alongside an expired observation');
}
const rankingSource = fs.readFileSync('app/soccer/workspace.js', 'utf8').replace(/^import .*?;\n/gm, '').replace(/export default function|export function/g, 'function');
const rankingCode = await transform(rankingSource, { filename: 'prediction-ranking.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
// Capture the shipped button's handler during React rendering. The only test
// double in the click path is the ledger, so clicks cannot change real records.
const recordSource = fs.readFileSync('app/soccer/bet-records.js', 'utf8').replace(/^import .*?;\n/gm, '').replace(/export function/g, 'function');
const recordCode = await transform(recordSource, { filename: 'ranking-records.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
const recordButtons = [], requests = [];
const ledger = {status:'ready', records:[], pending:new Set(), mutate:(body, key) => requests.push({body, key})};
const recordReact = {...React, createElement(type, props, ...children) {
  if (type === 'button') recordButtons.push(props);
  return React.createElement(type, props, ...children);
}};
const recordContext = vm.createContext({React:recordReact, Date, createContext:React.createContext,
  useContext:React.useContext, soccerReaderIdentityVerified, soccerRecordDirectionKey, soccerRecordKey, soccerMarketName});
vm.runInContext(recordCode.code, recordContext);
const recordLedger = vm.runInContext('Ledger', recordContext);
let stateIndex = 0, rankingView = 'ranking', rankingFilter = 'all';
const rankingContext = vm.createContext({ React, Date, useSoccerRecordLedger:()=>ledger, SoccerSavedDirection:recordContext.SoccerSavedDirection, buildSoccerRanking, SOCCER_RANK_MARKETS, soccerTeamLabel, soccerReaderPricesMatch,
  useState: () => [stateIndex++ === 0 ? rankingView : rankingFilter, () => {}],
  SoccerRecordButtonGroup:({children})=>children, SoccerRecordButton: props => React.createElement(recordLedger.Provider,
    {value:ledger}, React.createElement(recordContext.SoccerRecordButton, props)) });
vm.runInContext(rankingCode.code, rankingContext);
const analysisSource = fs.readFileSync('app/soccer/analysis-panel.js', 'utf8').replace(/^import .*?;\n/gm, '').replace(/export default function|export function/g, 'function');
const analysisCode = await transform(analysisSource, { filename: 'prediction-analysis.jsx', jsc: { parser: { syntax: 'ecmascript', jsx: true }, transform: { react: { runtime: 'classic' } } } });
const analysisContext = vm.createContext({ React, Date, buildSoccerRanking, createContext: () => ({}) });
vm.runInContext(analysisCode.code, analysisContext);
if (!producerOnly) for (const league of ['epl', 'ucl']) {
  const value = fixture(league);
  const card = renderToStaticMarkup(marketContext.SoccerMarketDirections({ directions: value.result.directions,
    result: value.result, game: value.game, now }));
  assert.match(card, /預測 S/); assert.match(card, /模型情境 R/); assert.match(card, /原盤達標，入選以排名為準/);
  assert.match(card, /完整模型誤差未驗證/); assert.match(card, /10 分制/); assert.match(card, /尚未量化套入本次進球率/);
  stateIndex = 0;
  ledger.rankedQuotes = new Set(rank(value).order.map(entry => entry.quote));
  const table = renderToStaticMarkup(rankingContext.SoccerRanking({ games: [value.game],
    states: { [value.game.id]: { status: 'done', data: value.result } }, run: () => {}, now }));
  assert.match(table, /soccerRankRow/); assert.match(table, /預測 S/); assert.match(table, /模型情境 R/);
  assert.match(table, /data-pick-state="recommended"/); assert.match(table, /高分推薦/);
  assert.doesNotMatch(table, /通過正式資格核對/);
  const three = fixture(league, .4386, .3665, 'render-first');
  three.result.directions[0].quotes.push(fixture(league, .528, .4363, 'render-second').result.directions[0].quotes[0],
    fixture(league, .6941, .5666, 'render-highest').result.directions[0].quotes[0]);
  const winnerKey = rank(three).entries[0].stableKey;
  // The original price predates the analysis. Never label a quote with the
  // time of calculation, a later receipt, or the kickoff.
  const winnerQuote = rank(three).entries[0].quote;
  winnerQuote.provenance.observedAt = new Date(now - 73000).toISOString();
  winnerQuote.predictionQualification.quoteIdentity = soccerQuoteIdentity(winnerQuote);
  for (const view of ['ranking', 'order']) {
    rankingView = view; stateIndex = 0;
    const compact = renderToStaticMarkup(rankingContext.SoccerRanking({ games: [three.game],
      states: { [three.game.id]: { status: 'done', data: three.result } }, run: () => {}, now }));
    assert.equal((compact.match(/class="soccerRankRow"/g) || []).length, 1, `${view} renders only the winning alternative`);
    assert.ok(compact.includes(`data-soccer-rank-key="${winnerKey}"`));
    assert.match(compact, /W 69.41%/);
    const visible = compact.split('<details')[0];
    assert.match(visible,/原盤時間 <time dateTime="2026-11-09T23:58:47.000Z">2026\/11\/10\s+07:58:47<\/time>（台灣）｜1 分 13 秒前/);
    assert.match(visible,/開賽時間 2026\/11\/10\s+09:00:00/);
  }
  rankingView = 'ranking';

}

// The visible filter must not decide whether the same team already won FT.
// Exercise the actual manual-record handler with an in-memory receipt only.
if (!producerOnly) for (const league of ['epl','ucl']) {
  const { game,result }=marketFixture(league,'FT','HANDICAP_HOME','full-price');
  result.status='RESEARCH_ONLY';
  result.directions.push(marketFixture(league,'HT','HANDICAP_HOME','half-price',.13,.08).result.directions[0]);
  const states={[game.id]:{status:'done',data:result}};
  const [full,half]=result.directions.map(d=>d.quotes[0]);
  half.provenance.observedAt=new Date(now-17000).toISOString();
  half.predictionQualification.quoteIdentity=soccerQuoteIdentity(half);
  const original=JSON.stringify(result);
  const saved={...full,id:'ft-old',date:game.date,league,gameId:game.id,status:'OPEN',line:'1+50',water:.91,stake:10000};
  for (const view of ['ranking','order']) for (const market of ['all','HT:HANDICAP']) {
    rankingView=view; rankingFilter=market;
    for (const records of [[],[saved]]) {
      ledger.records=records;
      const ranked=buildSoccerRanking([game],states,{now,records,market});
      assert.equal(ranked.entries.length,records.length || market!=='all' ? 0 : 1);
      assert.equal(ranked.watchEntries.length,1);
      assert.equal(ranked.watchEntries[0].quote,half);
      assert.equal(ranked.watchOrder[0].quote,half);
      ledger.rankedQuotes=new Set(ranked.entries.map(e=>e.quote));
      ledger.watchQuotes=new Set([half]);
      stateIndex=0;recordButtons.length=0;requests.length=0;
      const html=renderToStaticMarkup(rankingContext.SoccerRanking({games:[game],states,now,run:()=>{}}));
      const watch=html.match(/<section [^>]*aria-label="上半觀察"[^>]*>(.*?)<\/section>/s)?.[1];
      assert.ok(watch && watch.includes('data-soccer-watch-key='));
      assert.match(watch.split('<details')[0],/原盤時間 .*07:59:43<\/time>（台灣）｜17 秒前/);
      assert.match(watch,/紀錄實際下注/);
      assert.doesNotMatch(watch,/方向第|高分推薦|data-soccer-rank-key|data-pick-state="recommended"/);
      assert.doesNotMatch(html,/目前沒有通過/);
      if(records.length && market==='all')assert.match(html,/原盤 1\+50｜水位 0\.91/);
      const button=recordButtons.at(-1);
      assert.equal(button.disabled,false);
      button.onClick();
      assert.equal(requests.length,1);
      assert.equal(requests[0].body.quoteKey,half.key);
      assert.equal(requests[0].body.revision,result.revision);
      assert.equal(requests[0].body.alreadyPlaced,true);
    }
    const expired=buildSoccerRanking([game],states,{now:now+180001,market,includePrevious:true});
    assert.equal(expired.watchEntries.length,0);
    assert.equal(expired.previousEntries.find(e=>e.quote===half)?.watchOnly,true);
  }
  assert.equal(JSON.stringify(result),original);
  ledger.records=[];ledger.watchQuotes=new Set();ledger.rankedQuotes=new Set();
  rankingView='ranking';rankingFilter='all';
}

// A rejected top price still wins the comparison. Neither an unreviewed
// response nor an actual failed trial may promote a lower-W alternative.
if (!producerOnly) for (const [league, period, best, other, discount] of [
  ['epl', 'FT', 'TOTAL_OVER', 'TOTAL_UNDER', .04],
  ['ucl', 'HT', 'HANDICAP_AWAY', 'HANDICAP_HOME', .20],
]) {
  const original = marketFixture(league, period, best, 'top', .08, .015);
  const next = marketFixture(league, period, other, 'second', .06, .02);
  original.result.directions.push(next.result.directions[0]);
  assert.equal(rank(next).order.length, 1);
  assert.equal(rank(original).entries[0].W, .08);
  for (const missing of [true, false]) {
    const value = structuredClone(original), { game, result } = value;
    result.status = 'RESEARCH_ONLY';
    const q = result.directions[0].quotes[0];
    assert.equal(q.waterReview.delta, discount);
    if (missing) delete q.waterReview;
    else {
      q.predictionQualification.eligible = false;
      Object.assign(q.waterReview, { passed: false, reason: 'TRIAL_BELOW_THRESHOLD',
        primary: { S: 7.1, W: .05, R_model: -.001, scenarioCount: 16 } });
    }
    assert.equal(show(value).status, 'REVIEW_FAILED');
    assert.equal(show(value).score, q.predictionScore.S);
    assert.equal(soccerScoringReadiness(result, now, game).reviewFailedQuoteCount, 1);
    const states = { [game.id]: { status: 'done', data: result } };
    const scope = { league, date: game.date, now };
    const report = soccerHighScoreCandidates([game], states, scope);
    assert.equal(summarizeSoccerHighScoreBets(report.candidates, { ...report, ...scope, ledgerReady: true }).state, 'none');
    assert.deepEqual(rank(value).entries, []);
    assert.deepEqual(rank(value).order, []);
    assert.deepEqual(buildSoccerRanking([game], states, { now: now + 180001, includePrevious: true }).previousEntries, []);
    const markup = renderToStaticMarkup(marketContext.SoccerMarketDirections({ directions: result.directions, result, game, now }));
    assert.match(markup, missing ? /缺少複核資料/ : /未通過水位複核/);
    if (!missing) {
      assert.match(markup, /水位 <strong>0\.95<\/strong>/);
      assert.ok(markup.includes(`複核水位 ${q.waterReview.trialWater}（減 ${discount.toFixed(2)}）`));
    }
  }
}

// Past prices are shown separately in both the ranking and the bet reminder.
if (!producerOnly) for (const league of ['epl', 'ucl']) {
  const value = fixture(league, .08, .05, 'original-over');
  const { game, result } = value;
  result.status = 'RESEARCH_ONLY';
  const original = result.directions[0].quotes[0];
  original.label = '大 2.5';
  const lower = fixture(league, .04, .02, 'other-over').result.directions[0].quotes[0];
  lower.label = '大 2.5';
  result.directions[0].quotes.push(lower);
  const later = now + 180001;
  const history = (state, options = {}) => buildSoccerRanking([game], { [game.id]: state },
    { includePrevious: true, now: later, ...options });
  const saved = { status: 'done', data: result };
  const previous = history(saved);
  assert.equal(previous.entries.length, 0);
  assert.equal(previous.order.length, 0);
  assert.equal(previous.previousEntries.length, 1, 'retain only the highest eligible W in each expired market');
  assert.equal(previous.previousEntries[0].quote.key, original.key);
  assert.equal(previous.previousEntries[0].score, original.predictionScore.S);
  assert.equal(previous.previousOrder[0].quote.key, original.key);
  assert.equal(soccerHighScoreCandidates([game], { [game.id]: saved }, { league, date: game.date, now: later }).candidates.length, 0);
  assert.equal(history(saved, { market: 'HT:TOTAL' }).previousEntries.length, 0);
  const pending = history({ status: 'loading', data: { ...result, publishedCurrent: false } }, { now });
  assert.equal(pending.entries.length, 0);
  assert.equal(pending.previousEntries[0]?.quote.key, original.key, 'a recheck retains the verified original price in history');
  assert.equal(history(saved, { now: Date.parse(game.startTime) }).previousEntries.length, 0);
  assert.equal(history({ ...saved, data: { ...result, persisted: false } }).previousEntries.length, 0);

  // Head retrieval carries compact immutable history separately after a later
  // attempt loses usable prices. Old findings are visible again after reload.
  const priorAt = new Date(now - 240000).toISOString();
  const archivedQuote = { key: sha('7'), unit: 'GOALS', kind: 'TOTAL', side: 'over', line: '3.5', lineSide: null,
    period: 'FT', label: '大 3.5', water: .78, S: original.predictionScore.S,
    W: original.predictionScore.W, R: original.predictionScore.R_model, observedAt: priorAt, calculatedAt: priorAt };
  archivedQuote.waterReview = syntheticReview(game, archivedQuote);
  const archive = { status: 'HISTORICAL_PREDICTION', league, date: game.date, gameId: game.id, startTime: game.startTime,
    homeId: game.home.sourceId, awayId: game.away.sourceId, neutralSite: false, revision: sha('f'), observedAt: priorAt,
    eligible: false, executable: false, quotes: [archivedQuote] };
  const missing = structuredClone(result);
  missing.directions[0].quotes = [];
  const restored = { status: 'done', data: missing, historicalPrediction: archive };
  assert.equal(history(restored, { now }).previousEntries[0]?.quote.key, archivedQuote.key);
  const reminderFor = (state, records, clock = now, options = {}) => {
    const scope = { league, date: game.date, now: clock, ...options };
    const report = soccerHighScoreCandidates([game], { [game.id]: state }, scope);
    return summarizeSoccerHighScoreBets(report.candidates, { ledgerReady: true, ...scope, ...report, records });
  };
  const receipt = { ...archivedQuote, id: 'confirmed-ticket', league, date: game.date, gameId: game.id, status: 'OPEN' };
  const recordedHistory = reminderFor(restored, [receipt]);
  assert.equal(recordedHistory.state, 'historical_all_bet');
  const writingHistory = {pending:new Set([soccerRecordDirectionKey(receipt)])};
  assert.equal(history(restored,{now,...writingHistory}).previousEntries.length,0);
  assert.equal(reminderFor(restored,[receipt],now,writingHistory).state,'pending');
  assert.match(recordedHistory.label, /盤口待更新/);
  assert.equal(reminderFor(restored, [receipt], now, { ledgerReady: false }).state, 'pending');
  assert.equal(reminderFor(restored, [receipt], now, { coverageComplete: false }).state, 'historical');
  assert.equal(reminderFor(restored, [receipt], now, { analysisReady: false }).state, 'analysis_pending');
  for (const change of [{ status: 'CANCELLED' }, { status: undefined }, { side: 'under' }, { period: 'HT' },
    { league: league === 'epl' ? 'ucl' : 'epl' }, { gameId:'soccer:epl:0' }]) {
    const unmatched = reminderFor(restored, [{ ...receipt, ...change }]);
    assert.equal(unmatched.state, 'historical', 'an unrelated or cancelled record cannot light the all-bet signal');
    assert.equal(unmatched.recorded, 0);
  }
  assert.equal(reminderFor(restored,[{...receipt,date:'2026-11-11',line:'2.5'}]).state,'historical_all_bet',
    'the same recorded side covers a different archived line of the same fixture');
  assert.notEqual(reminderFor(restored, [receipt], Date.parse(game.startTime)).state, 'historical_all_bet');
  const liveHalf = marketFixture(league, 'HT', 'HANDICAP_HOME', 'mixed-half').result;
  liveHalf.status = 'RESEARCH_ONLY';
  const mixed = history({ ...restored, data: liveHalf }, { now });
  assert.deepEqual(mixed.entries.map(entry => entry.marketKey), ['HT:HANDICAP']);
  assert.deepEqual(mixed.previousEntries.map(entry => entry.marketKey), ['FT:TOTAL']);
  assert.equal(reminderFor({ ...restored, data: liveHalf }, [receipt]).state, 'unbet',
    'a recorded full-time history cannot conceal an unrecorded current half-time pick');
  assert.equal(history({ ...restored, historicalPrediction: { ...archive,
    quotes: [{ ...archivedQuote, calculatedAt: at }] } }, { now }).previousEntries.length, 0);
  for (const mismatch of [{ league: 'other' }, { gameId: 'soccer:epl:999' }, { awayId: game.home.sourceId },
    { revision: result.revision }, { startTime: new Date(now + 10000).toISOString() }, { date: '2026-11-11' }]) {
    assert.equal(history({ ...restored, historicalPrediction: { ...archive, ...mismatch } }, { now }).previousEntries.length, 0);
  }
  assert.equal(history({ ...saved, historicalPrediction: archive }, { now }).previousEntries.length, 0,
    'a live market cannot reappear in the historical list');
  const low = fixture(league, .001, -.0001).result;
  low.status = 'RESEARCH_ONLY';
  assert.equal(history({ ...saved, data: low, historicalPrediction: archive }, { now }).previousEntries.length, 0,
    'a freshly priced below-threshold market supersedes an older high score');
  assert.equal(reminderFor({ ...saved, data: low, historicalPrediction: archive }, [receipt]).state, 'none');
  function renderHistory(state, clock) {
    stateIndex = 0;
    recordButtons.length = 0;
    return renderToStaticMarkup(rankingContext.SoccerRanking({ games: [game],
      states: { [game.id]: state }, run: () => {}, onShowResults: () => {}, now:clock }));
  }
  function clickRecord() {
    assert.equal(recordButtons.length, 1);
    assert.equal(recordButtons[0].disabled, false);
    requests.length = 0;
    recordButtons[0].onClick();
    assert.equal(requests.length, 1);
    return requests[0];
  }
  for (const view of ['ranking', 'order']) {
    rankingView = view;
    for (const [state, clock, quote, revision] of [[saved, later, original, result.revision], [restored, now, archivedQuote, archive.revision]]) {
      ledger.records = [];
      const html = renderHistory(state, clock);
      const section = html.match(/<details class="soccerDetails soccerHistoricalResult"><summary>歷史盤（非現盤）｜上次達標 1 個方向<\/summary>(.*?)<\/details>/s)?.[1];
      assert.ok(section, 'historical prices start collapsed outside the active count');
      assert.doesNotMatch(section, /<b>|方向第|data-soccer-rank-key=/);
      assert.match(section, state===saved ? /3 分 0 秒前/ : /4 分 0 秒前/);
      assert.ok(section.includes(quote.label)); assert.ok(section.includes(String(quote.water)));
      assert.match(section, /8\.00%/); assert.match(section, /5\.00%/); assert.match(section, /原盤時間/);
      assert.match(section, /<button/); assert.doesNotMatch(section, /重新分析/);
      assert.doesNotMatch(section, /data-pick-state="recommended"|高分推薦/);
      assert.match(html, /目前 0 個候選方向<\/p>/);
      assert.doesNotMatch(html, /class="emptySmall"|查看全部分析分數/);
      const {body, key} = clickRecord();
      assert.equal(body.action, 'record'); assert.equal(body.alreadyPlaced, true);
      assert.equal(body.revision, revision); assert.equal(body.quoteKey, quote.key);
      assert.equal(body.gameId, game.id); assert.equal(body.date, game.date);
      const record = {...quote, id:'saved-bet', league, gameId:game.id, date:game.date, status:'OPEN', stake:10000};
      assert.equal(key, soccerRecordDirectionKey(record));
      ledger.records = [{...record,line:'2-50',water:.8}];
      const occupiedHistory = renderHistory(state,clock);
      assert.doesNotMatch(occupiedHistory,/data-soccer-history-key=/,'a recorded side never reappears as a historical candidate');
      assert.match(occupiedHistory,/data-soccer-receipt="saved-bet"/);
      assert.match(occupiedHistory,/已下注 ✓/);
      assert.match(occupiedHistory,/已鎖定下注時的盤口與水位/);
      assert.match(occupiedHistory,/原盤 2-50｜水位 0.8/);
      assert.doesNotMatch(occupiedHistory,/高分推薦|紀錄實際下注/);
      assert.equal(clickRecord().body.action,'cancel');
      ledger.records = [{...record,status:'CANCELLED'}];
      assert.match(renderHistory(state,clock),/重新紀錄下注/);
      const transition = clickRecord();
      assert.equal(transition.key,key);
      assert.deepEqual({...transition.body},{action:'restore',id:record.id,date:game.date});
    }
  }
  ledger.records = [];
  for (const unit of ['POINTS', undefined]) {
    renderHistory({...restored, historicalPrediction:{...archive, quotes:[{...archivedQuote, unit}]}}, now);
    assert.equal(recordButtons.length, 0, 'only a validated goals quote can be recorded');
  }
  rankingView = 'ranking';
}

// A Reader gap removes the match from the live list while its scheduled
// identity and last saved analysis remain available to the ranking.
if (!producerOnly) for (const league of ['epl', 'ucl']) {
  const { game, result } = fixture(league, .08, .05, 'held-over');
  ledger.league = league;
  result.status = 'RESEARCH_ONLY';
  const quote = result.directions[0].quotes[0];
  const offline = { ...game, readerMarketFresh: false, readerPrices: [] };
  const saved = { ...result, publishedCurrent: false };
  function renderGap({ scheduled = offline, live = [], data = saved, clock = now + 180001 } = {}) {
    stateIndex = 0;
    recordButtons.length = 0;
    return renderToStaticMarkup(rankingContext.SoccerRanking({
      games: live, rankingGames: [scheduled], states: { [game.id]: { status: 'done', data } },
      run: () => {}, now: clock, readProgress: { loaded: live.length, total: live.length, failed: 0 },
    }));
  }
  rankingFilter = 'all';
  for (const view of ['ranking', 'order']) {
    rankingView = view;
    ledger.records = [];
    ledger.rankedQuotes = new Set();
    for (const clock of [now + 10000, now + 180001]) {
      const html = renderGap({ clock });
      assert.equal((html.match(/data-soccer-held-key=/g) || []).length, 1, `${league} ${view} keeps one read-only result during an outage`);
      assert.match(html, /上次排名/);
      assert.match(html, /待更新/);
      assert.match(html, /目前 0 個候選方向/);
      assert.doesNotMatch(html, /data-soccer-(?:rank|watch|history)-key=|目前範圍沒有未開賽場次/);
      const held = html.match(/<article\b[^>]*data-soccer-held-key=[^>]*>[\s\S]*?<\/article>/)?.[0];
      assert.ok(held);
      assert.doesNotMatch(held, /<button\b|<a\b|推薦|紀錄實際下注|重新分析|下注方向|data-pick-state=/);
      assert.equal(recordButtons.length, 0);
    }
    // Reader can change before the saved head is republished. The fixture
    // remains live, but its previous selection must only be shown read-only.
    const price = { period: quote.period, kind: quote.kind, side: quote.side, line: quote.line,
      lineSide: quote.lineSide, water: quote.water, observedAt: at };
    const renderPrices = (readerPrices, data = result) => {
      const current = { ...game, readerMarketFresh: true, readerPrices };
      return renderGap({ scheduled: current, live: [current], data, clock: now + 10000 });
    };
    for (const change of [{ line: '3' }, { water: .82 }, { side: 'under' }, { period: 'HT' }]) {
      const moved = renderPrices([{ ...price, ...change }]);
      assert.equal((moved.match(/data-soccer-held-key=/g) || []).length, 1, `${league} ${view} retains a verified last pick when ${Object.keys(change)[0]} changes`);
      assert.doesNotMatch(moved, /data-soccer-(?:rank|watch|history)-key=/);
      assert.equal(recordButtons.length, 0);
      assert.equal(result.publishedCurrent, true, 'read-only projection must leave the saved head intact');
    }
    const below = fixture(league, .001, -.0001, 'below-threshold').result;
    below.status = 'RESEARCH_ONLY';
    assert.doesNotMatch(renderPrices([{ ...price, water: .82 }], below), /data-soccer-(?:held|rank|watch|history)-key=/);
    const unreviewed = league === 'epl' ? marketFixture(league, 'FT', 'TOTAL_OVER', 'review')
      : marketFixture(league, 'HT', 'HANDICAP_AWAY', 'review');
    unreviewed.result.status = 'RESEARCH_ONLY';
    delete unreviewed.result.directions[0].quotes[0].waterReview;
    assert.equal(show(unreviewed).status, 'REVIEW_FAILED');
    assert.doesNotMatch(renderPrices([{ ...price, water: .82 }], unreviewed.result), /data-soccer-(?:held|rank|watch|history)-key=/);
    ledger.records = [{ ...quote, id: 'held-bet', league, gameId: game.id, date: game.date, status: 'OPEN', stake: 10000 }];
    const receipt = renderGap();
    assert.match(receipt, /data-soccer-receipt="held-bet"/);
    assert.doesNotMatch(receipt, /data-soccer-(?:held|rank|watch|history)-key=|目前範圍沒有未開賽場次/);
    ledger.records = [];
    for (const invalid of [
      { clock: Date.parse(game.startTime) },
      { scheduled: { ...offline, league: league === 'epl' ? 'ucl' : 'epl' } },
      { scheduled: { ...offline, startTime: new Date(now + 7200000).toISOString() } },
    ]) assert.doesNotMatch(renderGap(invalid), /data-soccer-(?:held|rank|watch|history)-key=/);
    ledger.rankedQuotes = new Set([quote]);
    const recovered = renderPrices([price]);
    assert.equal((recovered.match(/data-soccer-rank-key=/g) || []).length, 1);
    assert.match(recovered, /目前 1 個候選方向/);
    assert.doesNotMatch(recovered, /data-soccer-(?:held|history)-key=/);
  }
  rankingView = 'ranking';
  ledger.rankedQuotes = new Set();
}

if (contractPath) {
  const payload = JSON.parse(fs.readFileSync(contractPath, 'utf8'));
  assert.ok(Array.isArray(payload.cases) && payload.cases.length >= 2, 'Actual service/DB producer cases are required');
  const leagues = new Set();
  for (const item of payload.cases) {
    const { game, result, now: clock } = item; leagues.add(game.league);
    assert.equal(result.formalScoringEnabled, false);
    const displays = (result.directions || []).flatMap(direction => (direction.quotes || []).map(quote =>
      soccerQuoteScorePresentation({ result, direction, quote, displayGame: game, now: clock })));
    const batched = soccerMarketScorePresentations({ result, displayGame:game, now:clock });
    assert.deepEqual(result.directions.flatMap(direction => direction.quotes.map(quote => batched.get(direction).get(quote))), displays);
    if (item.expectRanked) {
      const changed = structuredClone(result), direction = changed.directions.find(d => d.quotes.length), quote = direction.quotes[0];
      const read = time => soccerMarketScorePresentations({ result:changed, displayGame:game, now:time }).get(direction).get(quote);
      assert.equal(read(clock).status, soccerQuoteScorePresentation({result:changed, direction, quote, displayGame:game, now:clock}).status);
      assert.equal(read(Date.parse(game.startTime)).status, 'HISTORICAL');
      changed.readerIdentityEvidence.contentHash = '0'.repeat(64);
      assert.equal(read(clock).status, 'IDENTITY_UNVERIFIED', 'a new pass must verify the receipt again even for the same result object');
    }
    assert.equal(displays.some(value => value.scoreKind === 'PREDICTION' && value.score != null), item.expectPredictionScore);
    const actual = buildSoccerRanking([game], { [game.id]: { status: 'done', data: result } }, { now: clock });
    assert.equal(actual.entries.length > 0, item.expectRanked);
    const counts = analysisContext.soccerAnalysisCounts([game], { [game.id]: { status: 'done', data: result } }, clock);
    assert.equal(counts.candidates, item.expectRanked ? 1 : 0, 'toolbar counts the same distinct current games as ranking');
    assert.ok(actual.entries.every(value => value.prediction && value.formalEligible === false));
    const html = renderToStaticMarkup(marketContext.SoccerMarketDirections({ directions: result.directions, result, game, now: clock }));
    const original = JSON.stringify(result);
    const card = soccerMatchCard(result);
    assert.equal(JSON.stringify(result), original, 'full stored result remains intact');
    assert.equal(card.revision, result.revision);
    assert.equal(renderToStaticMarkup(marketContext.SoccerMarketDirections({ directions:card.directions, result:card, game, now:clock })), html);
    for (const [i, direction] of result.directions.entries()) for (const [j, quote] of (direction.quotes || []).entries()) {
      const transported = card.directions[i].quotes[j];
      for (const [before, after] of [[quote.payoff, transported.payoff], [quote.scoring?.conditionalPayoff, transported.scoring?.conditionalPayoff]]) {
        if (Array.isArray(before?.rows)) {
          const { rows, ...fields } = before;
          assert.deepEqual(after, { ...fields, scorelineRowCount:rows.length });
        }
      }
    }
    if (item.expectPredictionScore) { assert.match(html, /預測 S/); assert.match(html, /模型情境 R/); }
    stateIndex = 0;
    const table = renderToStaticMarkup(rankingContext.SoccerRanking({ games: [game],
      states: { [game.id]: { status: 'done', data: result } }, run: () => {}, now: clock }));
    stateIndex = 0;
    assert.equal(renderToStaticMarkup(rankingContext.SoccerRanking({games:[game],
      states:{[game.id]:{status:'done',data:card}},run:()=>{},now:clock})), table);
    assert.equal((table.match(/data-soccer-rank-key=/g) || []).length, actual.entries.length);
    const historicalRows = (table.match(/data-soccer-history-key=/g) || []).length;
    if (item.name === `${game.league}-historical`) assert.ok(historicalRows > 0, 'saved qualifying predictions remain available for review');
    else assert.equal(historicalRows, 0, 'current and purely below-threshold prices have no superseded rows');
    if (item.expectRanked) { assert.match(table, /預測 S/); assert.match(table, /模型情境 R/); }
  }
  assert.deepEqual([...leagues].sort(), ['epl', 'ucl']);
}
console.log('PASS prediction UI: fixed S, exact quote/head identity, current and historical labels, locked thresholds, both ranking views, high-score reminders, explicit unverified context and optional real-service DTO → JSX');
