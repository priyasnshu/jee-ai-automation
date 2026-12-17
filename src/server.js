import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { connectRedis, closeRedis } from './queues/redis.js';
import { closeDb, runMigrations } from './database/index.js';
import { cleanupExpiredSessions } from './services/auth.service.js';
import { logger } from './services/logger.js';

const embeddedWorker = process.env.EMBEDDED_WORKER === 'true';
let closeAutomationWorker;
let closeQueues;

await runMigrations();
await cleanupExpiredSessions();
await connectRedis();

if (embeddedWorker) {
  ({ closeAutomationWorker } = await import('./workers/automation.worker.js'));
  ({ closeQueues } = await import('./queues/queues.js'));
}

const app = createApp();
const server = createServer(app);

server.listen(env.PORT, env.HOST, () => {
  const memoryUsage = process.memoryUsage();
  logger.info({
    host: env.HOST,
    port: env.PORT,
    embeddedWorker,
    memory: {
      rssMb: Math.round(memoryUsage.rss / 1024 / 1024 * 10) / 10,
      heapUsedMb: Math.round(memoryUsage.heapUsed / 1024 / 1024 * 10) / 10
    }
  }, 'API server started');
});

let shuttingDown = false;
const shutdown = async signal => {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'API server shutting down');

  server.close(async error => {
    try {
      if (embeddedWorker) {
        await closeAutomationWorker();
        await closeQueues();
      }
      await closeRedis();
      await closeDb();
      process.exit(error ? 1 : 0);
    } catch (shutdownError) {
      logger.error({ err: shutdownError }, 'API server shutdown failed');
      process.exit(1);
    }
  });
};

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
