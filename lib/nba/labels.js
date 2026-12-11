import { NBA_CUP_CHAMPIONSHIP } from './cup-final.js';

// Display translations only. Provider identity remains unchanged.
export const NBA_TEAM_LABELS = Object.freeze({
  ATL: '亞特蘭大老鷹', BOS: '波士頓塞爾提克', BKN: '布魯克林籃網', CHA: '夏洛特黃蜂', CHI: '芝加哥公牛',
  CLE: '克里夫蘭騎士', DAL: '達拉斯獨行俠', DEN: '丹佛金塊', DET: '底特律活塞', GS: '金州勇士',
  HOU: '休士頓火箭', IND: '印第安納溜馬', LAC: '洛杉磯快艇', LAL: '洛杉磯湖人', MEM: '曼菲斯灰熊',
  MIA: '邁阿密熱火', MIL: '密爾瓦基公鹿', MIN: '明尼蘇達灰狼', NO: '紐奧良鵜鶘', NY: '紐約尼克',
  OKC: '奧克拉荷馬雷霆', ORL: '奧蘭多魔術', PHI: '費城七六人', PHX: '鳳凰城太陽', POR: '波特蘭拓荒者',
  SAC: '沙加緬度國王', SA: '聖安東尼奧馬刺', TOR: '多倫多暴龍', UTAH: '猶他爵士', WSH: '華盛頓巫師',
});

// Only the competition identified by the NBA adapter gets this name.
// A regular-season code, a neutral venue or a Cup game title alone is not a final.
export function nbaCupFinalLabel(game) {
  if (game?.league !== 'NBA' || game.competitionType !== NBA_CUP_CHAMPIONSHIP) return null;
  return game.neutralSite === true ? 'NBA 盃決賽（中立場）' : 'NBA 盃決賽';
}

export function nbaGameCompetitionLabel(game, unknown = '賽事類型待核對') {
  const cup = nbaCupFinalLabel(game);
  if (cup) return cup;
  const season = ({preseason:'季前賽',regular:'例行賽',postseason:'季後賽'})[game?.seasonType] || unknown;
  return game?.league === 'NBA' && game.neutralSite === true ? `${season}（中立場）` : season;
}
