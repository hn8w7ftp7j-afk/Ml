// Server-side implementation of the frozen paired, prequential points replay.
// All fitted values are in home-minus-away or over (total) coordinates.
import { createHash } from 'node:crypto';
import { parseCreditLine, fractionFor } from './analysis-core/credit-total.js';
import { freezeNbaForwardSelection } from './forward-validation.js';
import { openingMarket } from './opening-model.js';
import { pointsCalibrationData } from './points-calibration-data.js';
import { fitPointsParameters } from './points-fit.js';
import { pointsDistributions } from './points-distribution.js';
import { adjustHalfMargin, HALF_MARGIN_VERSION } from './half-margin.js';
import { taipeiDate } from './identity.js';
import { NBA_OPENING_COMPOSITE_VERSION, validOpeningResult } from './analysis-job-display.js';

export const POINTS_VERSION = 'nba-points-v1';
const keys = Object.freeze({
  fullRunline:['FR','fullMargin'], fullTotal:['FT','fullTotal'],
  firstHalfRunline:['HR','halfMargin'], firstHalfTotal:['HT','halfTotal'],
});
const {sha256,...seed}=pointsCalibrationData;
const verifiedSeed=createHash('sha256').update(JSON.stringify(seed)).digest('hex')===sha256;
function check(ok,reason) { if(!ok)throw Error('NBA_POINTS_'+reason); }
const quantiles=new WeakMap();
function quantile(rows,p) {
  if(!quantiles.has(rows)) {
    let running=0;
    const grid=[...rows].sort((a,b)=>a.error-b.error).map(({weight,error})=>{
      running+=weight;
      return [running-weight/2,error];
    });
    quantiles.set(rows,grid);
  }
  const grid=quantiles.get(rows);
  let lo=0,hi=grid.length-1;
  if(p<=grid[lo][0])return grid[lo][1];
  if(p>=grid[hi][0])return grid[hi][1];
  while(hi-lo>1){
    const i=(lo+hi)>>1;
    if(grid[i][0]<=p)lo=i;else hi=i;
  }
  return grid[lo][1]+(p-grid[lo][0])*(grid[hi][1]-grid[lo][1])/(grid[hi][0]-grid[lo][0]);
}
function input(k,quote) {
  const total=k.endsWith('T');
  const l=parseCreditLine(quote.line,total?'total':'spread');
  const a=total?quote.overWater:quote.homeWater,b=total?quote.underWater:quote.awayWater;
  check(l && (total||['home','away'].includes(quote.lineSide))&&[a,b].every(x=>Number.isFinite(x)&&x>0&&x<=3),'CONTRACT');
  const sign=total||quote.lineSide==='home'?1:-1;
  return {l,a,b,sign,axis:l.coordinate*sign};
}
export function projectPoints({k,quote,base,phase,parameters,observedAt,anchor}) {
  const {l,a,b,sign,axis}=input(k,quote);
  const distribution=pointsDistributions(k)[phase];
  check(Number.isFinite(base)&&distribution&&parameters,'INPUT');
  let line=axis,reference='equal',referenceAt=null;
  if(a!==b) {
    if(anchor && anchor.base===base && Date.parse(anchor.observedAt)<Date.parse(observedAt)
        &&taipeiDate(anchor.observedAt)===taipeiDate(observedAt) && anchor.quote) {
      const prev=input(k,anchor.quote);
      if(prev.a===prev.b){line=prev.axis;reference='priorEqual';referenceAt=anchor.observedAt;}
    }
    if(!referenceAt) {
      line+=quantile(distribution,.5)-quantile(distribution,(1+a)/(2+a+b));
      reference='implied';
    }
  }
  const edge=a===b ? l.base*sign-.5*Math.sign(l.tail*sign) : line;
  const offset=Math.log1p(b)-Math.log1p(a),move=base-line;
  const linear=coeff=>coeff[0]+coeff[1]*move+coeff[2]*line;
  const {old,pooled,local,pointsWeight}=parameters;
  const pool=line+linear(pooled.coef),own=line+linear(local.coef);
  const experts=[base,line,line+old*move,pool,own];
  function center(t,ridge,values) {
    const mixed=(ridge+t.dynamic.reduce((v,w,i)=>v+w*values[i],0))/2;
    const robust=line+linear(t.robust)-t.bias[phase];
    const direction=edge-quantile(distribution,1-1/(1+Math.exp(-linear(t.hit))));
    check([mixed,robust,direction].every(Number.isFinite),'NON_FINITE');
    return [mixed,robust,direction].sort((a,b)=>a-b)[1];
  }
  const pooledCenter=center(pooled,pool,experts);
  const localCenter=center(local,own,[...experts.slice(0,3),own,0]);
  const quantity=pooledCenter+pointsWeight*(localCenter-pooledCenter);
  check(Number.isFinite(quantity)&&pointsWeight>=0&&pointsWeight<=1,'WEIGHT');
  return {base,phase,line,offset,reference,referenceAt,experts,pooledCenter,localCenter,pointsWeight,quantity};
}

// These are the original, unprojected expert losses used in the fit. The OT
// constraint is applied to the final contract, not retroactively to the seed.
function addKnownResult(t,k,row) {
  const {market,actual}=row;
  const p=market.pointsAdjustment;
  const {l,sign}=input(k,market.quote);
  check(p?.version===POINTS_VERSION && p.experts?.length===5 &&
    [...p.experts,p.base,p.line,p.offset,p.localCenter,p.pooledCenter].every(Number.isFinite)
    && Number.isInteger(actual),'ROW');
  const hit=Math.sign(fractionFor(actual*sign,l,true));
  t.current.push([p.base-p.line,p.line,actual-p.line,p.offset,hit*sign]);
  const dist=pointsDistributions(k)[p.phase];
  const logs=p.experts.map(c=>{
    let win=0,loss=0;
    for(const r of dist) {
      const f=fractionFor(Math.round((c+r.error)*sign),l,true);
      if(f>0)win+=r.weight;else if(f<0)loss+=r.weight;
    }
    const a=hit>0?win:1-win,b=hit<0?loss:1-loss;
    check(a>0&&b>0,'UNSCORABLE_HISTORY');
    return .5*(Math.log(a)+Math.log(b));
  });
  for(let i=0;i<3;i++){t.logs.local[i]+=logs[i];t.logs.pooled[i]+=logs[i];}
  t.logs.local[3]+=logs[4];t.logs.pooled[3]+=logs[3];
  if(t.prior.length)t.logs.pooled[4]+=logs[4];
  t.dynamicCount++;
  if(t.prior.length) {
    const d=p.localCenter-p.pooledCenter;
    t.points.n++;t.points.numerator+=d*(actual-p.pooledCenter);t.points.denominator+=d*d;
  }
}
const fitted=new Map();
export function pointsParameters(k,day,rows) {
  const start=day+'T00:00:00+08:00',cutoff=Date.parse(start);
  const snapshot=seed.snapshots[day==='2026-12-13'?day:'2026-12-14'];
  check(verifiedSeed&&snapshot&&day>='2026-12-13'&&snapshot.through<day&&Date.parse(snapshot.availableThrough)<cutoff,'SEED');
  const past=rows.filter(r=>keys[r.marketKey]?.[0]===k);
  if(!past.length)return {...snapshot.markets[k],through:snapshot.through};
  const seen=new Set();
  for(const r of past) {
    check(!seen.has(r.gameId)&&r.date>='2026-12-14'&&r.date<day&&taipeiDate(r.observedAt)<day
      &&Date.parse(r.availableAt)<cutoff&&Date.parse(r.observedAt)<Date.parse(r.availableAt),'CHRONOLOGY');
    seen.add(r.gameId);
  }
  const fingerprint=createHash('sha256').update(JSON.stringify(past.map(r=>[r.gameId,r.date,r.actual,r.market.quote,r.market.pointsAdjustment]))).digest('hex');
  const hit=fitted.get(k);
  if(hit?.fingerprint===fingerprint&&hit.day===day)return hit.params;
  const t=structuredClone(seed.training[k]);
  for(const r of past)addKnownResult(t,k,r);
  const params={...fitPointsParameters(t,pointsDistributions(k)),through:past.reduce((d,r)=>r.date>d?r.date:d,snapshot.through)};
  fitted.set(k,{day,fingerprint,params});
  return params;
}

export function usesPointsModel(result,game,observedAt) {
  return result?.status==='ready' && !result.pointsVersion && result.modelVersion===NBA_OPENING_COMPOSITE_VERSION
    && game?.league==='NBA' && game.seasonType==='regular' && game.season?.year===seed.season
    && game.neutralSite===false && Date.parse(observedAt)<Date.parse(game.startTime)
    && taipeiDate(observedAt)>='2026-12-13' && game.taipeiDate>=taipeiDate(observedAt);
}

export function applyPointsModel(result,{game,observedAt,history}={}) {
  if(!usesPointsModel(result,game,observedAt))return result;
  const date=game.taipeiDate,day=taipeiDate(observedAt);
  const issues=[...(result.issues||[])],markets={...result.marketAnalyses};
  const blocked=(code,message)=>({...result,status:'blocked',prediction:null,assessment:null,
    marketAnalyses:{},issues:[{code,message},...issues]});
  if(!validOpeningResult(result,date)||result.training.seasonYear!==seed.season)
    return blocked('NBA_POINTS_SOURCE','原始模型或盤口證據不完整，暫停校正。');
  const available=history?.status==='ready'&&Array.isArray(history.rows);
  if(!available)issues.push({code:'NBA_POINTS_SEED_ONLY',message:'未取得新增的已驗證賽果和同日等水盤，使用截至 2026-12-11 的校正資料，非等水盤依水位換算。'});
  const values={};
  for(const [key,[k,target]] of Object.entries(keys)) {
    const m=markets[key];
    values[target]=result.openingAnalysis[target];
    if(m.status!=='ready')continue;
    try {
      const total=k.endsWith('T');
      const phase=total?result.openingAnalysis.totalsValidation[target].phase:'mature';
      const base=total?m.distributionCenter:m.quantity;
      const dist=pointsDistributions(k)[phase];
      check(dist&&dist.length===m.samples&&dist.at(-1).date===m.through,'RESIDUALS');
      const rows=available?history.rows.filter(r=>r.marketKey===key):[];
      const parameters=pointsParameters(k,day,rows);
      const projected=projectPoints({k,quote:m.quote,phase,base,parameters,observedAt,anchor:available?history.anchors?.[key]:null});
      // One center for both sides. Keep the fit and training experts intact,
      // then reprice both contracts including all existing stress scenarios.
      const projection=k==='HR'?adjustHalfMargin(projected,parameters.localCount):projected;
      const {quantity}=projection;
      const observations=dist.map(({year,date,error})=>({year,date,errors:{[target]:error}}));
      const priced=openingMarket(key,m.quote,{[target]:quantity},observations,date,true,seed.season,m.validationDiagnostics,{finalMargin:true});
      check(priced.status==='ready'&&Math.abs(priced.effectiveN-m.effectiveN)<1e-6,'VALUATION');
      for(const [side,value] of Object.entries(priced.sides)) {
        const evidence=m.sides[side].scoreEvidence;
        if(total)Object.assign(value.scoreEvidence,{protocolHash:evidence.protocolHash,candidateId:evidence.candidateId});
        value.scoreEvidence.adjustmentVersion=POINTS_VERSION;
        if(k==='HR')value.scoreEvidence.halfMarginVersion=HALF_MARGIN_VERSION;
      }
      values[target]=quantity;
      markets[key]={...m,quantity,...(total?{distributionCenter:quantity}:{}),sides:priced.sides,
        pointsAdjustment:{...projection,version:POINTS_VERSION,day,through:parameters.through,priorCount:rows.length,
          baselineQuantity:m.quantity,baselineSides:m.sides,
          baselineSelection:freezeNbaForwardSelection({marketAnalyses:{[key]:m}}).markets[key]}};
    } catch(error) {
      const reason='校正資料或計算未通過核對，暫停此市場評分。';
      markets[key]={status:'blocked',quote:m.quote,reason};
      issues.push({code:/^NBA_POINTS_[A-Z_]+$/.test(error.message)?error.message:'NBA_POINTS_INVALID',market:key,message:reason});
    }
  }
  if(!Object.values(markets).some(m=>m.status==='ready')||values.fullTotal<=Math.abs(values.fullMargin)
    ||values.halfTotal<=Math.abs(values.halfMargin)||values.halfTotal>=values.fullTotal)
    return blocked('NBA_POINTS_INCONSISTENT','沒有可核對的市場，或全場與上半場預測不一致。');
  const sides=markets.fullTotal.sides;
  const adjusted={...result,pointsVersion:POINTS_VERSION,
    pointsCalibration:{day,observedAt,sha256,history:available?'ready':'seedOnly',reason:history?.reason??null,
      ...(markets.firstHalfRunline?.pointsAdjustment?.halfMargin?{halfMarginVersion:HALF_MARGIN_VERSION}:{})},
    marketAnalyses:markets,issues,assessment:{positiveExpectedNet:sides?.over?.expectedNet??null,negativeExpectedNet:sides?.under?.expectedNet??null}};
  return validOpeningResult(adjusted,date)?adjusted:blocked('NBA_POINTS_VERIFY','校正後的盤口與原始證據不一致。');
}
