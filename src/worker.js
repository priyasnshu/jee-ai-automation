import { runMigrations, closeDb } from './database/index.js';
import { connectRedis, closeRedis } from './queues/redis.js';
import { closeQueues } from './queues/queues.js';
import { logger } from './services/logger.js';

await runMigrations();
await connectRedis();
// Load workers only after migrations and Redis are ready; concurrency reads the persisted AI key pool.
const { closeAutomationWorker } = await import('./workers/automation.worker.js');
logger.info('Worker process started');

const shutdown = async signal => {
  logger.info({ signal }, 'Worker shutting down');
  let shutdownError;
  for (const closeStep of [closeAutomationWorker, closeQueues, closeRedis, closeDb]) {
    try { await closeStep(); }
    catch (error) { shutdownError ||= error; }
  }
  if (shutdownError) {
    logger.error({ err: shutdownError }, 'Worker shutdown failed');
    process.exit(1);
  }
  process.exit(0);
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
