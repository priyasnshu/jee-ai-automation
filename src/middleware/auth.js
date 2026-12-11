import { getDb } from '../database/index.js';
import { hmac } from '../utils/crypto.js';
import { env, isProduction } from '../config/env.js';
import { createSession, getOrCreateDefaultUser } from '../services/auth.service.js';

export const SESSION_COOKIE = 'jee_session';
export const CSRF_HEADER = 'x-csrf-token';

export function requireAuth(req, res, next) {
  let token = req.cookies?.[SESSION_COOKIE];
  const db = getDb();
  let session = token ? db.prepare(`
    SELECT s.id, s.user_id, s.csrf_token, s.expires_at, u.email, u.display_name
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > CURRENT_TIMESTAMP
  `).get(hmac(token)) : null;

  if (!session && env.AUTH_REQUIRED) {
    return res.status(401).json({ error: 'unauthorized', message: token ? 'Session expired.' : 'Authentication required.' });
  }

  if (!session) {
    const user = getOrCreateDefaultUser();
    const created = createSession(user.id);
    token = created.token;
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: isProduction,
      path: '/',
      maxAge: env.SESSION_TTL_HOURS * 3600000
    });
    session = {
      id: created.id,
      user_id: user.id,
      csrf_token: created.csrfToken,
      email: user.email,
      display_name: user.display_name
    };
  }

  db.prepare('UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?').run(session.id);
  req.auth = session;
  next();
}

export function requireCsrf(req, res, next) {
  const method = req.method.toUpperCase();
  if (['GET','HEAD','OPTIONS'].includes(method)) return next();
  const token = req.get(CSRF_HEADER);
  if (!token || !req.auth || token !== req.auth.csrf_token) {
    return res.status(403).json({ error: 'csrf_failed', message: 'Invalid CSRF token.' });
  }
  next();
}
