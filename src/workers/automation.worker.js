import { Worker, DelayedError } from 'bullmq';
import { redis } from '../queues/redis.js';
import { QUEUE_NAMES, queues } from '../queues/queues.js';
import { logger } from '../services/logger.js';
import { updateExecutionStatus, updateExecutionProgress, createStep, updateStep, logExecution, setExecutionRouterOutput } from '../services/execution.service.js';
import { workerHeartbeat } from './heartbeat.js';
import { AllKeysExhaustedError, getAiConcurrency } from '../services/ai/key-pool.service.js';

async function pauseQuotaJob(job, executionId, error) {
  await updateExecutionStatus(executionId, 'paused_quota', {
    resumeAt: error.resumeAt, errorCode: 'AI_KEYS_EXHAUSTED',
    errorMessage: 'All configured Gemini keys are cooling or quota-limited. The job will resume automatically.'
  });
  await job.moveToDelayed(Date.parse(error.resumeAt), job.token);
  throw new DelayedError();
}

async function routeJob(job) {
  const { executionId, instruction, input, inputMetadata } = job.data;
  await updateExecutionStatus(executionId, 'running', { progress: 2 });
  const stepId = await createStep(executionId, 1, 'ai-router', 'classify automation request');
  await updateStep(stepId, 'running');
  try {
    const { routeInstruction } = await import('../services/ai/router.service.js');
    const output = await routeInstruction(input, inputMetadata);
    await setExecutionRouterOutput(executionId, output);
    await updateStep(stepId, 'completed', { branch: output.branch, confidence: output.confidence });

    if (output.branch === 'pdf_questions') {
      const pdfJob = await queues.pdfProcessing.add('process-pdf-questions', { executionId }, { jobId: `pdf-${executionId}` });
      await logExecution(executionId, 'worker', 'pdf-dispatch', 'info', 'PDF Questions branch dispatched to the dedicated PDF worker.', { jobId: pdfJob.id });
      return { executionId, branch: output.branch, confidence: output.confidence, childJobId: String(pdfJob.id) };
    }

    await updateExecutionProgress(executionId, 100);
    await updateExecutionStatus(executionId, 'waiting_review', { progress: 100 });
    await logExecution(executionId, 'worker', 'automation-route', 'info', 'Phase 1 router completed; this branch is intentionally deferred to its implementation phase.', { branch: output.branch, confidence: output.confidence });
    return { executionId, branch: output.branch, confidence: output.confidence };
  } catch (error) {
    if (error instanceof AllKeysExhaustedError || error?.code === 'AI_KEYS_EXHAUSTED') return await pauseQuotaJob(job, executionId, error);
    await updateStep(stepId, 'failed', {}, error.message);
    await updateExecutionStatus(executionId, 'failed', { progress: 100, errorCode: 'ROUTER_FAILED', errorMessage: error.message });
    await logExecution(executionId, 'worker', 'automation-route', 'error', 'Automation routing failed');
    throw error;
  }
}

const embeddedWorker = process.env.EMBEDDED_WORKER === 'true';
const automationConcurrency = embeddedWorker ? 1 : 2;
const pdfConcurrency = embeddedWorker ? 1 : await getAiConcurrency();

const automationWorker = new Worker(QUEUE_NAMES.automation, routeJob, { connection: redis, concurrency: automationConcurrency });
const pdfWorker = new Worker(QUEUE_NAMES.pdfProcessing, async job => {
  if (job.name === 'regenerate-question') {
    const { regenerateQuestion } = await import('../services/questions/processing.js');
    return await regenerateQuestion({ questionId: job.data.questionId, userId: job.data.userId });
  }
  const { executionId } = job.data;
  try {
    const { processPdfQuestionsExecution } = await import('../services/pdf/pipeline.js');
    const result = await processPdfQuestionsExecution({ executionId });
    return { executionId, status: result.status };
  } catch (error) {
    if (error instanceof AllKeysExhaustedError || error?.code === 'AI_KEYS_EXHAUSTED') return await pauseQuotaJob(job, executionId, error);
    if (error.code === 'EXECUTION_CANCELLED') {
      await updateExecutionStatus(executionId, 'cancelled', { progress: 100, errorCode: error.code, errorMessage: error.message });
    } else {
      await updateExecutionStatus(executionId, 'failed', { progress: 100, errorCode: error.code || 'PDF_PROCESSING_FAILED', errorMessage: error.message });
      await logExecution(executionId, 'pdf', 'processing', 'error', error.message);
    }
    throw error;
  }
}, { connection: redis, concurrency: pdfConcurrency });

automationWorker.on('error', err => logger.error({ err }, 'Automation worker error'));
pdfWorker.on('error', err => logger.error({ err }, 'PDF worker error'));
automationWorker.on('completed', job => logger.info({ jobId: job.id }, 'Automation job completed'));
pdfWorker.on('completed', job => logger.info({ jobId: job.id }, 'PDF processing job completed'));
automationWorker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'Automation job failed'));
pdfWorker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'PDF processing job failed'));

const heartbeatTimer = setInterval(() => {
  workerHeartbeat('running').catch(error => logger.error({ err: error }, 'Worker heartbeat failed'));
}, 10_000);
heartbeatTimer.unref();
await workerHeartbeat('running');

export async function closeAutomationWorker() {
  clearInterval(heartbeatTimer);
  try {
    await workerHeartbeat('stopping');
  } finally {
    await Promise.all([automationWorker.close(), pdfWorker.close()]);
  }
}
