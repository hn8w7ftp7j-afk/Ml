import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildNbaAnalysisCapture } from '../../lib/nba/analysis-journal.js';
import { NBA_TEAM_LABELS } from '../../lib/nba/labels.js';
import { normalizeNbaManualBetRecord } from '../../lib/nba/manual-bet-record.js';

const { game: source } = JSON.parse(readFileSync(new URL('./nba-onoff-401809234.json', import.meta.url)));
const team = ({ id, sourceId, name, abbreviation, league, provider }) => ({ id, sourceId, name, abbreviation, league, provider });

// Actual schedule identity with synthetic pregame prices and analysis, never the result.
export function nbaBetAnalysisFixture(marketKey = 'fullRunline', side = marketKey.endsWith('Total') ? 'over' : 'away') {
  const game = { league: 'NBA', id: source.id, sourceId: source.sourceId, provider: 'ESPN',
    away: team(source.away), home: team(source.home), status: 'scheduled', completed: false, timeConfirmed: true,
    startTime: source.startTime, taipeiDate: source.taipeiDate, season: source.season, seasonType: source.seasonType };
  const date = game.taipeiDate, at = offset => new Date(Date.parse(game.startTime) - offset).toISOString();
  const quotes = {
    fullRunline: { line: '2-25', lineSide: 'away', awayWater: .95, homeWater: .93 },
    firstHalfRunline: { line: '1+50', lineSide: 'home', awayWater: .94, homeWater: .96 },
    fullTotal: { line: '213.5', overWater: .94, underWater: .94 },
    firstHalfTotal: { line: '112平', overWater: .92, underWater: .98 },
  };
  const marketAnalyses = Object.fromEntries(Object.entries(quotes).map(([key, quote]) => {
    const sides = key.endsWith('Total') ? ['over', 'under'] : ['away', 'home'];
    return [key, { status: 'ready', quote, sides: Object.fromEntries(sides.map((direction, index) => {
      const expectedNet = index ? -6.54 : 4.57, robustExpectedNet = index ? -8 : 2.5;
      return [direction, { expectedNet, robustExpectedNet, winProbability: index ? .47 : .53,
        lossProbability: index ? .53 : .47, pushProbability: 0,
        scoreEvidence: { version: 'nba-opening-regular-season-stress-v1', targetDate: date, targetSeasonYear: game.season.year,
          basis: 'minimum_prior_regular_season_expected_net',
          seasons: [2024, 2025].map(year => ({ year, samples: 40, expectedNet: robustExpectedNet })) } }];
    })) }];
  }));
  const captureKey = 'fixture-nba-reader', observedAt = at(123000);
  const quoteHash = createHash('sha256').update(JSON.stringify({ captureKey, observedAt, quotes })).digest('hex');
  const capture = { ...buildNbaAnalysisCapture({ status: 'ready', league: 'NBA', game, gameId: game.id, date,
    prediction: { total: 215 }, modelVersion: 'nba-regular-cross-season-v1', executable: false,
    generatedAt: at(121000), captureKey, observedAt, quoteHash, quotes, marketAnalyses }),
    game_id: game.id, board_date: date, captured_at: at(120000), captured_at_exact: at(120000).replace('.000Z', '.000234Z') };
  const quote = quotes[marketKey];
  const record = { ...normalizeNbaManualBetRecord({ gameId: game.id, date, startTime: game.startTime,
    away: NBA_TEAM_LABELS[game.away.abbreviation], home: NBA_TEAM_LABELS[game.home.abbreviation],
    marketKey, side, water: quote[side + 'Water'], line: quote.line, lineSide: quote.lineSide, stake: 10000, alreadyPlaced: true }),
    id: '13ced073-75db-4c75-a364-49dc3753fdc8', status: 'OPEN', recordedAt: at(60000), analysisRevision: capture.revision };
  return { record, capture };
}
