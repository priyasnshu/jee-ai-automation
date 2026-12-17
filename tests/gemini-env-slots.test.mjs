import test from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.ADMIN_EMAIL = 'gemini-slots@example.test';
process.env.ADMIN_PASSWORD = '';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.DATABASE_URL = ':memory:';
process.env.GEMINI_API_KEY = 'primary-gemini-key-000000000001';
process.env.GEMINI_API_KEYS = 'shared-gemini-key-000000000002, primary-gemini-key-000000000001';
for (let index = 1; index <= 5; index += 1) process.env[`GEMINI_API_KEY_${index}`] = `numbered-gemini-key-00000000000${index}`;
for (let index = 6; index <= 10; index += 1) process.env[`GEMINI_API_KEY_${index}`] = '';

const { env } = await import('../src/config/env.js');
const { envKeys } = await import('../src/services/ai/key-pool.service.js');
const { knownEnvSecrets } = await import('../src/services/logger.js');
const { redactSecrets } = await import('../src/utils/crypto.js');

test('loads numbered Gemini key slots 1 through 10 and deduplicates all key sources', () => {
  assert.equal(env.GEMINI_API_KEY_2, process.env.GEMINI_API_KEY_2);
  const keys = envKeys();
  assert.deepEqual(keys, [
    'shared-gemini-key-000000000002',
    'primary-gemini-key-000000000001',
    'numbered-gemini-key-000000000001',
    'numbered-gemini-key-000000000002',
    'numbered-gemini-key-000000000003',
    'numbered-gemini-key-000000000004',
    'numbered-gemini-key-000000000005'
  ]);
  assert.equal(new Set(keys).size, keys.length);
});

test('logger redacts every populated numbered Gemini key slot', () => {
  for (let index = 1; index <= 5; index += 1) {
    const secret = process.env[`GEMINI_API_KEY_${index}`];
    assert.ok(knownEnvSecrets.includes(secret));
    assert.doesNotMatch(redactSecrets(`request failed for ${secret}`, knownEnvSecrets), new RegExp(secret));
  }
  assert.ok(knownEnvSecrets.includes(process.env.GEMINI_API_KEY));
  assert.ok(knownEnvSecrets.includes('shared-gemini-key-000000000002'));
});
