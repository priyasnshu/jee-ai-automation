import crypto from 'node:crypto';
import { env } from '../config/env.js';

export function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}
export function hmac(value) {
  return crypto.createHmac('sha256', env.SESSION_SECRET).update(value).digest('hex');
}
export function safeEqualHex(a, b) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function encryptionKey() {
  const configured = env.AI_ENCRYPTION_SECRET || env.KEY_ENCRYPTION_SECRET;
  if (configured) {
    // Accept a 32-byte hex/base64 key, otherwise derive a fixed-size key.
    if (/^[a-f0-9]{64}$/i.test(configured)) return Buffer.from(configured, 'hex');
    return crypto.createHash('sha256').update(configured).digest();
  }
  return crypto.createHash('sha256').update(env.SESSION_SECRET).digest();
}
export function encryptSecret(value) {
  if (typeof value !== 'string' || !value) throw new TypeError('Secret must be a non-empty string.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return { encrypted_key: encrypted.toString('base64'), iv: iv.toString('base64'), auth_tag: cipher.getAuthTag().toString('base64') };
}
export function decryptSecret(record) {
  if (!record?.encrypted_key || !record?.iv || !record?.auth_tag) throw new TypeError('Encrypted secret record is incomplete.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(record.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(record.auth_tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(record.encrypted_key, 'base64')), decipher.final()]).toString('utf8');
}
const registeredSecrets = new Set();
export function registerSecretForRedaction(value) {
  if (typeof value === 'string' && value.length >= 8) registeredSecrets.add(value);
}
export function redactSecrets(input, knownSecrets = []) {
  let text = String(input ?? '');
  text = text.replace(/([?&]key=)[^&#\s]*/gi, '$1[REDACTED]');
  text = text.replace(/(\bkey\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi, '$1[REDACTED]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]');
  for (const secret of [...registeredSecrets, ...knownSecrets].filter(value => typeof value === 'string' && value.length >= 8)) {
    text = text.split(secret).join('[REDACTED]');
  }
  return text;
}
