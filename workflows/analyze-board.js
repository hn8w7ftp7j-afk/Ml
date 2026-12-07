import { saveAnalysisJobProgress } from '../lib/analysis-job-progress-store.js';
import { createAnalysisJobProgress } from '../lib/analysis-job-progress.js';
import { FatalError, RetryableError, getWorkflowMetadata } from 'workflow';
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

export async function analyzeBoardWorkflow(input) {
  'use workflow';

  if (!input || !Array.isArray(input.tasks) || !input.tasks.length || input.tasks.length > 20) {
    throw new FatalError('背景分析工作缺少有效場次');
  }
  const results = [];
  const concurrency = input.league === 'MLB' ? 2 : 1;
  for (let offset = 0; offset < input.tasks.length; offset += concurrency) {
    const batch = input.tasks.slice(offset, offset + concurrency);
    await publishProgressStep(getWorkflowMetadata().workflowRunId, input, results, batch.map(task => Number(task.game.gamePk)));
    const pending = new Set(batch.map(task => Number(task.game.gamePk)));
    await Promise.allSettled(batch.map(async task => {
      let result;
      try { result = await analyzeGameStep(task); }
      catch (error) {
        result = { ok: false, status: 500,
          error: String(error?.message || error || '背景分析失敗'),
          code: 'BACKGROUND_STEP_FAILED', blocking: [], warnings: [], retryable: true,
          task: resultTask(task) };
      }
      results.push(result);
      pending.delete(Number(task.game.gamePk));
      // The next serial game publishes this settlement together with its start.
      if (concurrency > 1 || offset + batch.length === input.tasks.length) {
        await publishProgressStep(getWorkflowMetadata().workflowRunId, input, [...results], [...pending]);
      }
    }));
  }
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
    const results = [];
    const concurrency = batch.league === 'MLB' ? 2 : 1;
    // League groups intentionally run one after another. A failure within one
    // group is captured by allSettled and never prevents the next league from
    // receiving its own independent analysis result.
    for (let offset = 0; offset < tasks.length; offset += concurrency) {
      const group = tasks.slice(offset, offset + concurrency);
      await publishProgressStep(getWorkflowMetadata().workflowRunId, batch, results, group.map(task => Number(task.game.gamePk)));
      const pending = new Set(group.map(task => Number(task.game.gamePk)));
      await Promise.allSettled(group.map(async task => {
        let result;
        try { result = await analyzeGameStep(task); }
        catch (error) {
          result = { ok: false, status: 500,
            error: String(error?.message || error || '背景分析失敗'),
            code: 'BACKGROUND_STEP_FAILED', blocking: [], warnings: [], retryable: true,
            task: resultTask(task) };
        }
        results.push(result);
        pending.delete(Number(task.game.gamePk));
        // The next serial game publishes this settlement together with its start.
        if (concurrency > 1 || offset + group.length === tasks.length) {
          await publishProgressStep(getWorkflowMetadata().workflowRunId, batch, [...results], [...pending]);
        }
      }));
    }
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
