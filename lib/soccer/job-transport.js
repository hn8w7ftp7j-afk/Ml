import { gzipSync, gunzipSync } from 'node:zlib';
import { soccerMatchCard } from './match-card-transport.js';

function savedReceipt(row) {
  const payload = row.payload, task = row.task?.game, game = payload?.evidence?.game;
  if (!task || !game || row.ok !== true || row.saved !== true || payload.persisted !== true || payload.journalPersisted !== true
    || payload.gameId !== task.id || payload.date !== task.date || payload.league !== String(task.league || '').toLowerCase()
    || game.id !== task.id || game.home?.sourceId !== task.homeTeamId || game.away?.sourceId !== task.awayTeamId
    || Date.parse(game.startTime) !== Date.parse(task.startTime)
    || !/^[a-zA-Z0-9_:-]{8,300}$/.test(payload.analysisRunId || '') || !/^[a-f0-9]{64}$/.test(payload.revision || '')) return null;
  return { gameId: task.id, revision: payload.revision, analysisRunId: payload.analysisRunId };
}

// Each workflow step is durably serialized. Keep even an unpublished or
// superseded result recoverable, without repeatedly transporting its raw JSON.
export function packSoccerJobResult(row) {
  if (!row.payload) return row;
  const source = Buffer.from(JSON.stringify(row.payload));
  const compressed = gzipSync(source).toString('base64');
  if (compressed.length >= source.length) return row;
  const { payload, ...rest } = row;
  return { ...rest, savedAnalysis: savedReceipt(row),
    archivedPayload: { gzip: compressed, bytes: source.length } };
}

export function soccerJobBatchForResponse(batch, matchCard = false) {
  if (!['EPL', 'UCL'].includes(batch?.league) || !Array.isArray(batch.results)) return batch;
  return { ...batch, results: batch.results.map(row => {
    const { archivedPayload, savedAnalysis, ...rest } = row;
    if (matchCard && row.ok && row.saved) {
      const receipt = archivedPayload ? savedAnalysis : savedReceipt(row);
      if (receipt) {
        const { payload, ...summary } = rest;
        return { ...summary, savedAnalysis: receipt };
      }
    }
    if (!archivedPayload && !matchCard) return row;
    const payload = archivedPayload ? JSON.parse(gunzipSync(Buffer.from(archivedPayload.gzip, 'base64'),
      { maxOutputLength: archivedPayload.bytes }).toString('utf8')) : row.payload;
    return payload ? { ...rest, payload: matchCard ? soccerMatchCard(payload) : payload } : rest;
  }) };
}
