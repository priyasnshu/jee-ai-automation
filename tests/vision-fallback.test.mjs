import test from 'node:test';
import assert from 'node:assert/strict';

// Configure a valid test environment before importing the service. The pure
// promotion helper does not initialize or query SQLite.
process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.ADMIN_EMAIL = 'vision-fallback@example.test';
process.env.ADMIN_PASSWORD = '';
process.env.SESSION_SECRET = 'vision-fallback-test-secret-at-least-32-characters';
process.env.DATABASE_URL = ':memory:';
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_API_KEYS = '';
process.env.GEMINI_MODEL = 'model-primary';
process.env.GEMINI_MODEL_CHAIN = 'model-primary,model-fallback';
process.env.AI_LIMITS_JSON = '{"default":{"rpm":1000,"tpm":1000000,"rpd":1000}}';

const { shouldPromoteToFallbackModel } = await import('../src/services/ai/key-pool.service.js');

test('two transient failures promote to the fallback model before all keys are exhausted', () => {
  assert.equal(shouldPromoteToFallbackModel({
    hasNextModel: true,
    modelTransientFailures: 1,
    maxModelTransientFailures: 2
  }), false);
  assert.equal(shouldPromoteToFallbackModel({
    hasNextModel: true,
    modelTransientFailures: 2,
    maxModelTransientFailures: 2
  }), true);
  assert.equal(shouldPromoteToFallbackModel({
    hasNextModel: false,
    modelTransientFailures: 2,
    maxModelTransientFailures: 2
  }), false);
  assert.equal(shouldPromoteToFallbackModel({
    hasNextModel: true,
    modelTransientFailures: 100
  }), false, 'Infinity remains the backwards-compatible default');
});
