import bcrypt from 'bcryptjs';
import { dbGet, dbRun, runMigrations, closeDb } from '../src/database/index.js';
import crypto from 'node:crypto';
import { env } from '../src/config/env.js';

try {
  await runMigrations();
  const existing = await dbGet('SELECT id FROM users WHERE email = ?', [env.ADMIN_EMAIL]);
  const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, 12);
  if (existing) {
    await dbRun('UPDATE users SET password_hash = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [passwordHash, existing.id]);
    console.log(`Updated admin password for ${env.ADMIN_EMAIL}`);
  } else {
    await dbRun('INSERT INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, ?)', [
      `user_${crypto.randomUUID()}`, env.ADMIN_EMAIL, passwordHash, 'Admin'
    ]);
    console.log(`Created admin user ${env.ADMIN_EMAIL}`);
  }
} finally {
  await closeDb();
}
