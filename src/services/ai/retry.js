import { env } from '../../config/env.js';

export function classifyGeminiError(error) {
  const status = Number(error?.status ?? error?.response?.status ?? error?.code ?? 0);
  const message = String(error?.message ?? '').toLowerCase();
  const details = error?.error?.details ?? error?.details ?? [];
  const quota = details.find(item => /QuotaFailure/i.test(item?.['@type'] ?? ''))?.violations ?? [];
  const quotaText = JSON.stringify(quota).toLowerCase();
  if (status === 429 || /resource_exhausted|quota exceeded|rate.?limit/.test(message)) {
    return /per.?day|daily|requests.?per.?day|rpd/.test(message + quotaText) ? 'quota_day' : 'quota_minute';
  }
  if ([400,401,403].includes(status)) return 'invalid_key';
  if (status === 504 || status === 503 || status === 500 || status === 408 ||
      error?.code === 'ETIMEDOUT' || error?.code === 'DEADLINE_EXCEEDED' ||
      /deadline_exceeded|timeout|econnreset|enotfound|eai_again|socket|temporar|unavailable|overload/.test(message)) return 'transient';
  if (/safety|blocked|prohibited/.test(message) || error?.code === 'AI_SAFETY_BLOCK') return 'safety';
  if (error?.code === 'AI_JSON_PARSE_ERROR' || error?.code === 'AI_RESPONSE_EMPTY') return 'malformed_json';
  return 'other';
}
export function parseRetryDelay(error, fallbackMs = 60_000) {
  const headers = error?.response?.headers ?? error?.headers;
  const retryAfter = headers?.get?.('retry-after') ?? headers?.['retry-after'] ?? error?.retryAfter;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.max(1000, seconds * 1000);
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(1000, date - Date.now());
  }
  const details = error?.error?.details ?? error?.details ?? [];
  for (const item of details) {
    if (/RetryInfo/i.test(item?.['@type'] ?? '') && item.retryDelay) {
      const match = String(item.retryDelay).match(/([\d.]+)s/);
      if (match) return Math.max(1000, Number(match[1]) * 1000);
    }
  }
  const message = String(error?.message ?? '');
  const match = message.match(/retry(?:Delay| after)?[=: ]+([\d.]+)s/i);
  return match ? Math.max(1000, Number(match[1]) * 1000) : fallbackMs;
}
export function fullJitterDelay(attempt, baseMs = 1000, capMs = 60_000, random = Math.random) {
  const ceiling = Math.min(capMs, baseMs * (2 ** Math.max(0, attempt)));
  return Math.floor(random() * ceiling);
}
export function isTransientError(error) {
  return ['transient','quota_minute','quota_day','malformed_json','safety'].includes(classifyGeminiError(error));
}
export async function withRetry(task, { retries = env.MAX_AI_RETRIES, timeoutMs = 60_000, onRetry = () => {}, random = Math.random, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`External call timed out after ${timeoutMs}ms.`), { code: 'ETIMEDOUT' })), timeoutMs);
      });
      try { return await Promise.race([task(), timeout]); } finally { clearTimeout(timer); }
    } catch (error) {
      lastError = error;
      if (attempt >= retries || !isTransientError(error)) throw error;
      const delay = fullJitterDelay(attempt, 1000, 60_000, random);
      onRetry({ attempt: attempt + 1, delay, error });
      await sleep(delay);
    }
  }
  throw lastError;
}
