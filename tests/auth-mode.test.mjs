import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'jee-auth-mode-'));
process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.ADMIN_EMAIL = 'workspace@example.test';
process.env.ADMIN_PASSWORD = '';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.DATABASE_URL = join(directory, 'auth.sqlite');

const { env } = await import('../src/config/env.js');
const { runMigrations, getDb, closeDb } = await import('../src/database/index.js');
const { getOrCreateDefaultUser } = await import('../src/services/auth.service.js');
const { requireAuth, requireCsrf, SESSION_COOKIE } = await import('../src/middleware/auth.js');
const { me } = await import('../src/controllers/auth.controller.js');

await runMigrations();

test('direct-dashboard mode defaults to no login and provisions one default workspace user', async () => {
  assert.equal(env.AUTH_REQUIRED, false);
  const first = await getOrCreateDefaultUser();
  const second = await getOrCreateDefaultUser();
  assert.equal(first.id, second.id);
  assert.equal(first.email, 'workspace@example.test');
  assert.equal(first.display_name, 'JEE Studio Workspace');
  assert.equal(Object.hasOwn(first, 'password_hash'), false);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
});

test('requireAuth creates an HttpOnly session and requireCsrf accepts its token', async () => {
  const req = { cookies: {}, method: 'POST', get: () => req.auth?.csrf_token };
  let cookie;
  let continued = false;
  const res = {
    cookie(name, value, options) { cookie = { name, value, options }; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };

  await requireAuth(req, res, () => { continued = true; });

  assert.equal(continued, true);
  assert.equal(cookie.name, SESSION_COOKIE);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.sameSite, 'strict');
  assert.ok(req.auth.user_id);
  assert.ok(req.auth.csrf_token);

  let csrfContinued = false;
  requireCsrf(req, res, () => { csrfContinued = true; });
  assert.equal(csrfContinued, true);
});

test('GET /api/auth/me returns the active mode and CSRF token', async t => {
  t.after(async () => {
    await closeDb();
    rmSync(directory, { recursive: true, force: true });
  });
  let response;
  me({ auth: { user_id: 'user_test', email: 'workspace@example.test', display_name: 'JEE Studio Workspace', csrf_token: 'csrf-test' } }, {
    json(body) { response = body; }
  });

  assert.equal(response.authRequired, false);
  assert.equal(response.user.email, 'workspace@example.test');
  assert.equal(response.csrfToken, 'csrf-test');
});
