import { runMigrations, closeDb } from './database/index.js';
import { connectRedis, closeRedis } from './queues/redis.js';
import { closeQueues } from './queues/queues.js';
import { logger } from './services/logger.js';

runMigrations();
// Load workers only after migrations; worker concurrency reads the persisted AI key pool.
const { closeAutomationWorker } = await import('./workers/automation.worker.js');
await connectRedis();
logger.info('Worker process started');

const shutdown = async signal => {
  logger.info({ signal }, 'Worker shutting down');
  try {
    await closeAutomationWorker();
    await closeQueues();
    await closeRedis();
    closeDb();
  } finally {
    process.exit(0);
  }
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
