import bcrypt from 'bcryptjs';
import { dbGet, dbRun, dbTransaction } from '../database/index.js';
import { env } from '../config/env.js';
import { hmac } from '../utils/crypto.js';
import { internalId, randomToken } from '../utils/ids.js';
import { isoAfterMs, msFromHours } from '../utils/time.js';

export async function getOrCreateDefaultUser() {
  const email = env.ADMIN_EMAIL.trim().toLowerCase();
  const findUser = () => dbGet(
    'SELECT id, email, display_name, created_at FROM users WHERE lower(email) = ?',
    [email]
  );

  const existing = await findUser();
  if (existing) return existing;

  // Direct-dashboard mode has no usable public password. Store only a bcrypt hash.
  const passwordHash = await bcrypt.hash(randomToken(48), 12);
  return dbTransaction(async tx => {
    const raced = await tx.get(
      'SELECT id, email, display_name, created_at FROM users WHERE lower(email) = ?',
      [email]
    );
    if (raced) return raced;

    await tx.run(
      'INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO NOTHING',
      [internalId('user'), email, passwordHash, 'JEE Studio Workspace']
    );
    return tx.get(
      'SELECT id, email, display_name, created_at FROM users WHERE lower(email) = ?',
      [email]
    );
  });
}

export async function authenticateUser(email, password) {
  const user = await dbGet('SELECT * FROM users WHERE lower(email) = lower(?)', [email]);
  if (!user) return null;
  const ok = await bcrypt.compare(password, user.password_hash);
  return ok ? user : null;
}

export async function createSession(userId, rememberMe = false) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const ttlMs = rememberMe
    ? msFromHours(env.REMEMBER_ME_TTL_DAYS * 24)
    : msFromHours(env.SESSION_TTL_HOURS);
  const id = internalId('sess');

  await dbRun(
    'INSERT INTO sessions (id, user_id, token_hash, csrf_token, expires_at) VALUES (?, ?, ?, ?, ?)',
    [id, userId, hmac(token), csrfToken, isoAfterMs(ttlMs)]
  );

  return { id, token, csrfToken };
}

export async function destroySession(token) {
  if (!token) return;
  await dbRun('DELETE FROM sessions WHERE token_hash = ?', [hmac(token)]);
}

export async function getCurrentUser(userId) {
  return dbGet(
    'SELECT id, email, display_name, created_at FROM users WHERE id = ?',
    [userId]
  );
}

export async function cleanupExpiredSessions() {
  await dbRun('DELETE FROM sessions WHERE expires_at <= CURRENT_TIMESTAMP');
}
