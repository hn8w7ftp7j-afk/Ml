import { saveAnalysisJobProgress } from '../lib/analysis-job-progress-store.js';
import { createAnalysisJobProgress } from '../lib/analysis-job-progress.js';
import { FatalError, RetryableError, getWorkflowMetadata, sleep } from 'workflow';
import { loadNbaReaderSnapshot } from '../lib/nba/reader-store.js';
import { nbaReaderPublicView } from '../lib/nba/reader.js';
import { nbaReaderDisplayStatus } from '../lib/nba/reader-display.js';
import { completionMessage, saveNotificationResult, sendPush } from '../lib/analysis-push.js';
import { POST as analyzeRequest } from '../app/api/analyze/route.js';
import { createBackgroundAnalysisAuthorization } from '../lib/security.js';
import { analyzeNbaJobTask } from '../lib/nba/analysis-job.js';
import { analyzeNhlJobTask } from '../lib/nhl/analysis-job.js';
import { packSoccerJobResult } from '../lib/soccer/job-transport.js';
import { analyzeSoccerJobTask } from '../lib/soccer/analysis-job.js';

function resultTask(task) {
  const { body: omittedBody, requestId: omittedRequestId, ...context } = task;
  return context;
}

async function analyzeGameStep(task) {
  'use step';

  if (task.league === 'NBA') return analyzeNbaJobTask(task);
  if (task.league === 'NHL') return analyzeNhlJobTask(task);
  if (['EPL', 'UCL'].includes(task.league)) return packSoccerJobResult(await analyzeSoccerJobTask(task));

  const authorization = await createBackgroundAnalysisAuthorization(task.body);
  const response = await analyzeRequest(new Request('https://background-analysis.internal/api/analyze', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': task.requestId,
      'X-Background-Analysis-Time': authorization.timestamp,
      'X-Background-Analysis-Signature': authorization.signature,
    },
    body: JSON.stringify(task.body),
  }));
  const payload = await response.json();
  if (response.status === 429) throw new RetryableError(payload?.error || '分析請求過於頻繁', { retryAfter: '20s' });
  if (response.status >= 500) throw new RetryableError(payload?.error || `分析伺服器錯誤（${response.status}）`, { retryAfter: '10s' });
  if (!response.ok || payload?.ok === false) {
    return {
      ok: false,
      status: response.status,
      error: payload?.error || `分析失敗（${response.status}）`,
      code: payload?.code || '',
      blocking: Array.isArray(payload?.blocking) ? payload.blocking : [],
      warnings: Array.isArray(payload?.warnings) ? payload.warnings : [],
      retryable: false,
      task: resultTask(task),
    };
  }
  return { ok: true, status: response.status, payload, task: resultTask(task) };
}

analyzeGameStep.maxRetries = 2;

// Probe the shared source only. A scan or heartbeat cannot refresh an expired
// page. The normal analysis step still has to match the event and both quotes.
async function nbaSourceReadyStep(date, after) {
  'use step';
  try {
    const snapshot = await loadNbaReaderSnapshot(date);
    if (snapshot?.league !== 'NBA' || snapshot.boardDate !== date) return false;
    const now = Date.now();
    const board = nbaReaderPublicView(snapshot, { now, boardDate: date });
    return nbaReaderDisplayStatus(board, now) === 'fresh'
      && !!board.nbaSourceUpdatedAt && board.nbaSourceUpdatedAt === board.pageActivityAt
      && Date.parse(board.observedAt) > Date.parse(after);
  } catch { return false; }
}

async function notifyCompletionStep(device, runId, result, preflightFailures) {
  'use step';
  await saveNotificationResult(runId, result);
  return sendPush(device, completionMessage(runId, result, preflightFailures), `${device}:${runId}`);
}
notifyCompletionStep.maxRetries = 2;

async function publishProgressStep(runId, batch, results, runningGamePks) {
  'use step';
  try {
    return await saveAnalysisJobProgress(runId, createAnalysisJobProgress(batch, results, runningGamePks));
  } catch {
    // Progress is optional telemetry; the authoritative workflow result survives.
    return false;
  }
}

async function settleGame(task) {
  try { return await analyzeGameStep(task); }
  catch (error) {
    return { ok: false, status: 500,
      error: String(error?.message || error || '背景分析失敗'),
      code: 'BACKGROUND_STEP_FAILED', blocking: [], warnings: [], retryable: true,
      task: resultTask(task) };
  }
}

async function analyzeSoccerTasks(runId, batch, tasks) {
  const first = tasks.slice(0, 3);
  const running = new Set(first.map(task => task.game.gamePk));
  const results = [];
  let next = first.length;
  const initialProgress = publishProgressStep(runId, batch, [], [...running]);

  async function worker(index, progressWrite) {
    while (index < tasks.length) {
      const task = tasks[index];
      // Each slot overlaps its game with its previous progress write, keeping both bounded.
      const [result] = await Promise.all([settleGame(task), progressWrite]);
      results[index] = result;
      running.delete(task.game.gamePk);

      index = next++;
      if (index < tasks.length) running.add(tasks[index].game.gamePk);
      progressWrite = publishProgressStep(runId, batch, results.filter(Boolean), [...running]);
    }
    await progressWrite;
  }
  await Promise.all(first.map((_, index) => worker(index, initialProgress)));
  return results;
}

async function analyzeLeagueTasks(batch, tasks) {
  if (!tasks.length) return [];
  const runId = getWorkflowMetadata().workflowRunId;
  if (batch.league === 'EPL' || batch.league === 'UCL') return analyzeSoccerTasks(runId, batch, tasks);

  const results = [];
  const concurrency = batch.league === 'MLB' ? 2 : 1;
  let waitedForNbaSource = false;
  for (let offset = 0; offset < tasks.length; offset += concurrency) {
    const group = tasks.slice(offset, offset + concurrency);
    const pending = new Set(group.map(task => Number(task.game.gamePk)));
    await publishProgressStep(runId, batch, results, [...pending]);
    await Promise.allSettled(group.map(async task => {
      let result = await settleGame(task);
      // Keep this game pending while Reader recovers. Share a single bounded
      // wait across the serial slate. Never replay an already saved analysis.
      if (batch.league === 'NBA' && task.league === 'NBA' && !waitedForNbaSource
        && result.blocked && !result.ok && ['NBA_ANALYSIS_QUOTE_EXPIRED', 'NBA_ANALYSIS_EXPIRED_DURING_REQUEST'].includes(result.code)) {
        const tip = Date.parse(task.game.startTime);
        const after = result.task?.nbaQuery?.observedAt || task.nbaQuery.observedAt;
        if (tip > Date.now()) {
          waitedForNbaSource = true;
          try {
            for (let i = 0; i < 7 && Date.now() + 10000 < tip; i++) {
              await sleep('10s');
              if (Date.now() >= tip) break;
              if (await nbaSourceReadyStep(batch.date, after)) {
                if (Date.now() < tip) result = await settleGame(task);
                break;
              }
            }
          } catch { /* Preserve the original blocked result if the probe fails. */ }
        }
      }
      results.push(result);
      pending.delete(Number(task.game.gamePk));
      // The next serial game publishes this settlement together with its start.
      if (concurrency > 1 || offset + group.length === tasks.length) {
        await publishProgressStep(runId, batch, [...results], [...pending]);
      }
    }));
  }
  return results;
}

export async function analyzeBoardWorkflow(input) {
  'use workflow';

  if (!input || !Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > 20) {
    throw new FatalError('背景分析工作缺少有效場次');
  }
  const results = await analyzeLeagueTasks(input, input.tasks);
  const output = {
    ok: results.every(result => result.ok),
    league: input.league,
    date: input.date,
    total: results.length,
    completed: results.filter(result => result.ok).length,
    results,
  };
  if (input.pushDevice) {
    try { output.notification = await notifyCompletionStep(input.pushDevice, getWorkflowMetadata().workflowRunId, output, 0); }
    catch { output.notification = { status: 'failed' }; }
  }
  return output;
}

export async function analyzeAllLeaguesWorkflow(input) {
  'use workflow';

  if (!input || !Array.isArray(input.batches) || !input.batches.length || input.batches.length > 8) {
    throw new FatalError('全部聯盟背景分析缺少有效工作');
  }
  const batches = [];
  for (const batch of input.batches) {
    const tasks = Array.isArray(batch?.tasks) ? batch.tasks : [];
    if (!batch?.league || tasks.length > 20) throw new FatalError('全部聯盟背景分析工作內容無效');
    const results = await analyzeLeagueTasks(batch, tasks);
    batches.push({
      ok: results.every(result => result.ok),
      league: batch.league,
      date: batch.date,
      emptyReason: batch.emptyReason || null,
      total: results.length,
      completed: results.filter(result => result.ok).length,
      results,
    });
  }
  const output = {
    ok: batches.every(batch => batch.ok),
    mode: 'all-leagues',
    date: input.date,
    total: batches.reduce((sum, batch) => sum + batch.total, 0),
    completed: batches.reduce((sum, batch) => sum + batch.completed, 0),
    preflightFailures: input.preflightFailures || 0,
    batches,
  };
  if (input.pushDevice) {
    try { output.notification = await notifyCompletionStep(input.pushDevice, getWorkflowMetadata().workflowRunId, output, input.preflightFailures || 0); }
    catch { output.notification = { status: 'failed' }; }
  }
  return output;
}
