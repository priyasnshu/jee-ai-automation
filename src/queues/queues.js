import { createRequire } from 'node:module';
import { redis } from './redis.js';

const require = createRequire(import.meta.url);
const instances = new Map();

export const QUEUE_NAMES = Object.freeze({
  automation: 'automation-router',
  pdfProcessing: 'pdf-processing',
  aiProcessing: 'ai-processing',
  diagramGeneration: 'diagram-generation',
  newsResearch: 'news-research',
  pollGeneration: 'poll-generation',
  pollExpiration: 'poll-expiration',
  formulaGeneration: 'formula-generation',
  notesProcessing: 'notes-processing',
  telegramDelivery: 'telegram-delivery',
  googleDocs: 'google-docs',
  cleanup: 'cleanup'
});

export function queueOptions() {
  return {
    connection: redis,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 86400, count: 1000 },
      removeOnFail: { age: 604800, count: 2000 }
    }
  };
}

function getQueue(key) {
  if (!Object.hasOwn(QUEUE_NAMES, key)) return undefined;
  if (!instances.has(key)) {
    const { Queue } = require('bullmq');
    instances.set(key, new Queue(QUEUE_NAMES[key], queueOptions()));
  }
  return instances.get(key);
}

// Preserve the existing queues.<name> API while constructing a Queue only
// when a consumer first accesses that queue.
export const queues = new Proxy(Object.create(null), {
  get(_target, property) {
    if (property === 'then') return undefined;
    if (typeof property !== 'string') return undefined;
    return getQueue(property);
  },
  ownKeys() {
    return Object.keys(QUEUE_NAMES);
  },
  getOwnPropertyDescriptor(_target, property) {
    if (typeof property !== 'string' || !Object.hasOwn(QUEUE_NAMES, property)) return undefined;
    return { enumerable: true, configurable: true, get: () => getQueue(property) };
  }
});

export async function closeQueues() {
  const activeQueues = [...instances.values()];
  instances.clear();
  await Promise.all(activeQueues.map(queue => queue.close()));
}
