import { deterministicScore } from '../deterministic-score.js';
import { validDate } from './identity.js';
export const NBA_SCORE_EVIDENCE_VERSION = 'nba-preseason-season-stress-v1';
// Reuse the production S mapping, with explicitly scoped NBA stress evidence.
// A stress estimate is not a confidence interval or a certified betting EV.
export function nbaMarketScore(side) {
  if(side?.scoreEvidence?.version==='nba-regular-calendar-stress-v1')return regularScore(side);
  if(side?.scoreEvidence?.version==='nba-opening-regular-season-stress-v1')return openingScore(side);
  if (!Number.isFinite(side?.expectedNet) || !Number.isFinite(side?.robustExpectedNet)
    || side.robustExpectedNet > side.expectedNet + 1e-8 || side.scoreEvidence?.version !== NBA_SCORE_EVIDENCE_VERSION
    || side.scoreEvidence?.basis !== 'minimum_prior_preseason_season_expected_net'
    || !Array.isArray(side.scoreEvidence.seasons) || side.scoreEvidence.seasons.length < 2
    || new Set(side.scoreEvidence.seasons.map(row => row.year)).size !== side.scoreEvidence.seasons.length
    || side.scoreEvidence.seasons.some(row => !Number.isInteger(row.year) || row.samples < 30 || !Number.isFinite(row.expectedNet))) return null;
  const minimum = Math.min(side.expectedNet, ...side.scoreEvidence.seasons.map(row => row.expectedNet));
  if (Math.abs(minimum - side.robustExpectedNet) > 1e-8) return null;
  return deterministicScore({ weightedEV: side.expectedNet / 100, robustEV: side.robustExpectedNet / 100,
    actualWater: true, qaPassed: true, executable: false });
}

function openingScore(side){
 const e=side.scoreEvidence,s=e.seasons;
 if(!Number.isFinite(side.expectedNet)||!Number.isFinite(side.robustExpectedNet)||e.basis!=='minimum_prior_regular_season_expected_net'
  ||!validDate(e.targetDate)||!Number.isInteger(e.targetSeasonYear)
  ||!Array.isArray(s)||s.length<2||new Set(s.map(r=>r.year)).size!==s.length
  ||s.some(r=>!Number.isInteger(r.year)||r.year>=e.targetSeasonYear||!Number.isInteger(r.samples)||r.samples<30||!Number.isFinite(r.expectedNet))
  ||Math.abs(Math.min(side.expectedNet,...s.map(r=>r.expectedNet))-side.robustExpectedNet)>1e-8)return null;
 return deterministicScore({weightedEV:side.expectedNet/100,robustEV:side.robustExpectedNet/100,actualWater:true,qaPassed:true,executable:false});
}

function regularScore(side) {
 const e=side.scoreEvidence,b=e.blocks,date=e.targetDate,valid=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d;
 if(!Number.isFinite(side.expectedNet)||!Number.isFinite(side.robustExpectedNet)||e.basis!=='minimum_three_prior_nonoverlapping_30_day_blocks'||!valid(date)||!Array.isArray(b)||b.length!==3)return null;
 for(let i=0;i<3;i++){const row=b[i];if(!valid(row.start)||!valid(row.end)||row.end>date||Date.parse(row.end)-Date.parse(row.start)!==30*86400000||!Number.isInteger(row.samples)||row.samples<30||!Number.isFinite(row.expectedNet)||i&&b[i-1].end!==row.start)return null;}
 if(b.at(-1).end!==date||Math.abs(Math.min(side.expectedNet,...b.map(x=>x.expectedNet))-side.robustExpectedNet)>1e-8)return null;
 return deterministicScore({weightedEV:side.expectedNet/100,robustEV:side.robustExpectedNet/100,actualWater:true,qaPassed:true,executable:false});
}

// Only explain a withheld score. The accepted W/R evidence and the fixed S
// calculation above remain the sole source of a numeric score.
export function nbaMissingScoreReason(side, result) {
  const evidence = side?.scoreEvidence;
  if (!evidence) return '此筆分析缺少計算 R、S 所需的歷史壓力資料。';
  if (side.robustExpectedNet === null && result?.modelVersion === 'nba-regular-four-market-v1'
    && evidence.version === 'nba-regular-calendar-stress-v1' && evidence.basis === 'minimum_three_prior_nonoverlapping_30_day_blocks'
    && validDate(result.date) && evidence.targetDate === result.date && Array.isArray(evidence.blocks) && evidence.blocks.length < 3) {
    const blockDays = 30 * 86400000, target = Date.parse(result.date), blocks = evidence.blocks;
    // Only report a count for dated, distinct, on-grid blocks of sufficient size.
    if (new Set(blocks.map(b => b?.end)).size === blocks.length && blocks.every(b => b && validDate(b.start) && validDate(b.end)
      && Date.parse(b.end) - Date.parse(b.start) === blockDays && [0, 1, 2].includes((target - Date.parse(b.end)) / blockDays)
      && Number.isInteger(b.samples) && b.samples >= 30 && Number.isFinite(b.expectedNet))) {
      // Only the schedule captured with this analysis can explain an old score.
      const game = result.game;
      const neutral = game?.league === 'NBA' && game.id === result.gameId && game.taipeiDate === result.date
        && game.seasonType === 'regular' && game.neutralSite === true;
      const fallbackIssue = Array.isArray(result.issues) && result.issues.find(issue =>
        ['NBA_OPENING_NEUTRAL_UNVERIFIED', 'NBA_OPENING_TEAM_HISTORY_INSUFFICIENT'].includes(issue?.code) && typeof issue.message === 'string' && issue.message);
      const fallback = fallbackIssue ? `${fallbackIssue.message}。` : neutral ? '開季跨季模型尚未驗證中立場。' : '';
      return `R、S 暫缺。達標的 30 天區間有 ${blocks.length}／3 個，每個至少需 30 筆誤差樣本。${fallback}`;
    }
  }
  return '這筆分析的歷史壓力資料尚未通過核對，無法提供 R、S。';
}
