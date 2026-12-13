import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.DATABASE_URL = path.join(os.tmpdir(), 'pipeline-quota-propagation-test.sqlite');
process.env.SESSION_SECRET = 'pipeline-quota-test-session-secret-at-least-32-chars';
process.env.ADMIN_EMAIL = 'pipeline-quota-test@example.invalid';

const { rethrowQuotaExhaustion } = await import('../src/services/pdf/pipeline.js');
const { AllKeysExhaustedError } = await import('../src/services/ai/key-pool.service.js');

test('PDF pipeline rethrows AllKeysExhaustedError instead of isolating it as a file failure', () => {
  const error = new AllKeysExhaustedError(Date.now() + 60_000);
  assert.throws(() => rethrowQuotaExhaustion(error), candidate => candidate === error);
});

test('PDF pipeline also preserves the stable AI_KEYS_EXHAUSTED code across module boundaries', () => {
  const error = Object.assign(new Error('quota exhausted'), { code: 'AI_KEYS_EXHAUSTED' });
  assert.throws(() => rethrowQuotaExhaustion(error), candidate => candidate === error);
});
