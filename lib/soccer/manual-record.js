import { soccerLeague,validSoccerDate } from './contracts.js';
import { soccerProviderPolicy } from './provider-policy.js';
import { soccerReaderIdentityVerified } from './reader-identity-proof.js';
export const soccerRecordKey=r=>[r.league,r.date,r.gameId,r.period,r.kind,r.side,r.line,r.lineSide||''].join('|');
// Fixture IDs are league-scoped and survive a change of board date. The side
// is the selected team or over/under, even when the team giving goals changes.
export const soccerRecordDirectionKey=r=>[r.league,r.gameId,r.period,r.kind,r.side].join('|');
const invalid=()=>Object.assign(Error('足球紀錄或原盤識別不正確。'),{status:400});
export function soccerManualRecordFromSnapshot(snapshot,quoteKey,{now=Date.now(),identityUnverifiedAcknowledged=false}={}){
  if(!Number.isFinite(now)||Math.abs(now)>8.64e15)throw invalid();
  const game=snapshot?.evidence?.game;
  if(!game||!soccerLeague(game.league)||!validSoccerDate(game.date)||snapshot.gameId!==game.id||snapshot.league!==game.league||snapshot.date!==game.date
    ||!new RegExp(`^soccer:${game.league}:\\d{1,16}$`).test(game.id)||!Number.isFinite(Date.parse(game.startTime)))throw invalid();
  let q=(snapshot.directions||[]).flatMap(d=>d.quotes||[]).find(q=>q.key===quoteKey),identityUnverified=Boolean(q)&&!soccerReaderIdentityVerified(snapshot);
  if(identityUnverified&&identityUnverifiedAcknowledged!==true)throw invalid();
  if(!q&&identityUnverifiedAcknowledged===true){
    const p=snapshot.provisionalReaderResearch;
    if(p?.status==='UNVERIFIED_SCHEDULE_SCOPE'&&p.identityScope==='UNIQUE_AMONG_FETCHED_SCHEDULE_ONLY'
      &&p.scheduleCompletenessVerified===false&&p.formalEligible===false&&p.executable===false
      &&p.gameId===game.id&&p.league===game.league&&p.date===game.date&&Array.isArray(p.quotes)){
      q=p.quotes.find(quote=>quote.key===quoteKey&&quote.eligible===false&&quote.formalEligible===false&&quote.executable===false);
      identityUnverified=Boolean(q);
    }
  }
  if(!q||q.provenance?.gameId!==game.id||q.unit!=='GOALS'||!['FT','HT'].includes(q.period)||!['HANDICAP','TOTAL'].includes(q.kind)
    ||!Number.isFinite(q.water)||q.water<=0||q.water>1000||typeof q.line!=='string'||q.line.length>40
    ||!(q.kind==='TOTAL'?['over','under'].includes(q.side):['home','away'].includes(q.side)&&['home','away'].includes(q.lineSide)))throw invalid();
  // Recording-time policy is metadata, never proof of the original bet's terms.
  // Immutable quotes, earlier records and their settlement contracts stay intact.
  const policy=soccerProviderPolicy({asOf:now});
  const sourceIdentity = !identityUnverified && snapshot.persisted === true && /^[a-f0-9]{64}$/.test(snapshot.revision || '')
    && snapshot.readerIdentityEvidence?.status === 'PROVIDER_SCOPED_UNIQUE_MATCH'
    ? {sourceIdentityStatus:'PROVIDER_SCOPED_UNIQUE_MATCH',sourceIdentityEvidence:{version:snapshot.readerIdentityEvidence.version,contentHash:snapshot.readerIdentityEvidence.contentHash}} : {};
  return{league:game.league,date:game.date,gameId:game.id,startTime:game.startTime,
    teamIds:['home','away'].every(side=>typeof game[side]?.id==='string'&&new RegExp(`^soccer:${game.league}:team:\\d{1,16}$`).test(game[side].id))?{home:game.home.id,away:game.away.id}:null,
    home:game.home?.name||'主隊',away:game.away?.name||'客隊',period:q.period,kind:q.kind,side:q.side,line:q.line,lineSide:q.lineSide,
    label:q.label,water:q.water,stake:10000,analysisRevision:snapshot.revision,quoteKey:q.key,sourceQuote:q,
    recordType:'SELF_REPORTED',...(identityUnverified?{sourceIdentityStatus:'SELF_ASSERTED_UNVERIFIED'}:sourceIdentity),formalEligible:false,calibrationEligible:false,settlementStatus:'UNVERIFIED',
    rebateRate:policy.rebateRate,rebateBasis:policy.rebateBasis,rebatePolicyVersion:policy.version,rebatePolicyAsOf:policy.asOf,
    rebatePolicyScope:'RECORD_CREATION_METADATA_NOT_ORIGINAL_CONTRACT',executable:false};
}
export function soccerRecordStats(records){
  const active=records.filter(r=>r.status==='OPEN');
  const settled=active.filter(r=>r.settlement?.status==='SETTLED'),decided=settled.filter(r=>['FULL_WIN','PARTIAL_WIN','PARTIAL_LOSS','FULL_LOSS'].includes(r.settlement.outcome));
  const settledStake=settled.reduce((s,r)=>s+r.stake,0),profit=settled.reduce((s,r)=>s+r.settlement.profit,0);
  return{active:active.length,cancelled:records.filter(r=>r.status==='CANCELLED').length,stake:active.reduce((s,r)=>s+r.stake,0),
    settled:settled.length,selfReportedSettled:settled.filter(r=>r.settlement.source==='SELF_REPORTED_USER_CONFIRMED').length,pending:active.length-settled.length,settledStake,profit:settled.length?profit:null,roi:settledStake?profit/settledStake:null,
    winRate:decided.length?decided.filter(r=>['FULL_WIN','PARTIAL_WIN'].includes(r.settlement.outcome)).length/decided.length:null,
    winRateBasis:'DECIDED_SETTLED_RECORDS_EXCLUDING_PUSH'};
}
