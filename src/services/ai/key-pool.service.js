import { randomUUID } from 'node:crypto';
import { dbGet, dbAll, dbRun } from '../../database/index.js';
import { env } from '../../config/env.js';
import { encryptSecret, decryptSecret, sha256, registerSecretForRedaction } from '../../utils/crypto.js';
import { classifyGeminiError, parseRetryDelay, fullJitterDelay } from './retry.js';

export class AllKeysExhaustedError extends Error {
  constructor(resumeAt, details = {}) {
    super(`All Gemini API keys are exhausted or cooling until ${resumeAt}.`);
    this.name = 'AllKeysExhaustedError';
    this.code = 'AI_KEYS_EXHAUSTED';
    this.resumeAt = new Date(resumeAt).toISOString();
    this.details = details;
  }
}
let globalFailures = 0;
let globalOpenUntil = 0;
const GLOBAL_FAILURE_THRESHOLD = 12;
const GLOBAL_COOLDOWN_MS = 30_000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function envKeys() {
  const numbered = Array.from({ length: 10 }, (_, index) => env['GEMINI_API_KEY_' + (index + 1)] || '');
  return [...new Set([
    ...String(env.GEMINI_API_KEYS || '').split(/[\n,]+/),
    env.GEMINI_API_KEY || '',
    ...numbered
  ].map(value => String(value).trim()).filter(Boolean))];
}
const dayBucketFormatters = new Map();
function dayBucket(date = new Date(), timeZone = env.AI_QUOTA_RESET_TZ) {
  let formatter = dayBucketFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayBucketFormatters.set(timeZone, formatter);
  }
  return formatter.format(date);
}
export function nextQuotaReset(now = new Date(), timeZone = env.AI_QUOTA_RESET_TZ) {
  const currentBucket = dayBucket(now, timeZone);
  let low = 1;
  let high = 27 * 60;
  if (dayBucket(new Date(now.getTime() + high * 60_000), timeZone) === currentBucket) {
    return new Date(now.getTime() + 24 * 60 * 60 * 1000);
  }
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = new Date(now.getTime() + mid * 60_000);
    if (dayBucket(candidate, timeZone) === currentBucket) low = mid + 1;
    else high = mid;
  }
  return new Date(now.getTime() + low * 60_000);
}
function limitsFor(model) {
  const configured = env.AI_LIMITS?.[model] ?? env.AI_LIMITS?.default ?? {};
  return { rpm: configured.rpm ?? 5, tpm: configured.tpm ?? 100_000, rpd: configured.rpd ?? 100 };
}
function publicKey(row) {
  return { id: row.id, label: row.label, project_label: row.project_label, last4: row.last4, status: row.status,
    cooldown_until: row.cooldown_until, rpm_used: row.rpm_used, rpd_used: row.rpd_used,
    last_error_class: row.last_error_class, last_used_at: row.last_used_at, rpd_day_bucket: row.rpd_day_bucket, rpm_window_start: row.rpm_window_start };
}
async function rows() {
  return dbAll('SELECT * FROM ai_keys ORDER BY created_at ASC');
}
async function syncEnvironmentKeys() {
  const existing = await rows();
  const decrypted = existing.map(row => { try { const value = decryptSecret(row); registerSecretForRedaction(value); return value; } catch { return null; } });
  for (const [index,key] of envKeys().entries()) {
    registerSecretForRedaction(key);
    if (decrypted.includes(key)) continue;
    const encrypted = encryptSecret(key);
    await dbRun(`INSERT INTO ai_keys (id,label,project_label,encrypted_key,iv,auth_tag,last4,status)
      VALUES (?,?,?,?,?,?,?,'healthy') ON CONFLICT(id) DO NOTHING`,
      [`env-${sha256(key).slice(0,20)}`, `Environment key ${index + 1}`, 'environment', encrypted.encrypted_key, encrypted.iv, encrypted.auth_tag, key.slice(-4)]);
    decrypted.push(key);
  }
}
export async function listAiKeys() {
  await syncEnvironmentKeys();
  await dbRun("UPDATE ai_keys SET status='healthy',cooldown_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE status='cooling' AND cooldown_until IS NOT NULL AND cooldown_until<=?",[new Date().toISOString()]);
  return (await rows()).map(publicKey);
}
export async function addAiKey({ key, label, project_label = null }) {
  if (typeof key !== 'string' || key.trim().length < 20) throw Object.assign(new Error('A valid Gemini API key is required.'), { status: 400 });
  if (typeof label !== 'string' || !label.trim() || label.length > 80) throw Object.assign(new Error('label must be 1–80 characters.'), { status: 400 });
  if (project_label != null && (typeof project_label !== 'string' || project_label.length > 100)) throw Object.assign(new Error('project_label must be at most 100 characters.'), { status: 400 });
  await syncEnvironmentKeys();
  for (const row of await rows()) {
    try { if (decryptSecret(row) === key.trim()) throw Object.assign(new Error('This API key is already registered.'), { status: 409 }); } catch (error) { if (error.status) throw error; }
  }
  registerSecretForRedaction(key.trim());
  const encrypted = encryptSecret(key.trim());
  const id = randomUUID();
  await dbRun(`INSERT INTO ai_keys (id,label,project_label,encrypted_key,iv,auth_tag,last4,status)
    VALUES (?,?,?,?,?,?,?,'healthy')`,[id, label.trim(), project_label?.trim() || null, encrypted.encrypted_key, encrypted.iv, encrypted.auth_tag, key.trim().slice(-4)]);
  return publicKey(await dbGet('SELECT * FROM ai_keys WHERE id=?',[id]));
}
export async function updateAiKey(id, patch = {}) {
  const current = await dbGet('SELECT * FROM ai_keys WHERE id=?',[id]);
  if (!current) throw Object.assign(new Error('AI key not found.'), { status: 404 });
  const fields = [], values = [];
  if (patch.label !== undefined) {
    if (typeof patch.label !== 'string' || !patch.label.trim() || patch.label.length > 80) throw Object.assign(new Error('Invalid label.'), { status: 400 });
    fields.push('label=?'); values.push(patch.label.trim());
  }
  if (patch.project_label !== undefined) {
    if (patch.project_label != null && (typeof patch.project_label !== 'string' || patch.project_label.length > 100)) throw Object.assign(new Error('Invalid project_label.'), { status: 400 });
    fields.push('project_label=?'); values.push(patch.project_label?.trim() || null);
  }
  if (patch.enabled !== undefined) {
    if (typeof patch.enabled !== 'boolean') throw Object.assign(new Error('enabled must be boolean.'), { status: 400 });
    fields.push('status=?','cooldown_until=NULL','consecutive_errors=0'); values.push(patch.enabled ? 'healthy' : 'disabled');
  }
  if (!fields.length) throw Object.assign(new Error('No supported fields supplied.'), { status: 400 });
  fields.push('updated_at=CURRENT_TIMESTAMP');
  await dbRun(`UPDATE ai_keys SET ${fields.join(',')} WHERE id=?`,[...values,id]);
  return publicKey(await dbGet('SELECT * FROM ai_keys WHERE id=?',[id]));
}
export async function deleteAiKey(id) {
  const result = await dbRun('DELETE FROM ai_keys WHERE id=?',[id]);
  return result.changes > 0;
}
async function refreshWindows(row, now) {
  const minuteStart = row.rpm_window_start ? Date.parse(row.rpm_window_start) : 0;
  const currentDay = dayBucket(now);
  const rpm = now.getTime() - minuteStart >= 60_000 ? 0 : row.rpm_used;
  const rpd = row.rpd_day_bucket === currentDay ? row.rpd_used : 0;
  if (rpm !== row.rpm_used || rpd !== row.rpd_used) {
    const nextWindowStart = rpm === 0 ? now.toISOString() : row.rpm_window_start;
    await dbRun('UPDATE ai_keys SET rpm_used=?,rpm_window_start=?,rpd_used=?,rpd_day_bucket=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
      [rpm,nextWindowStart,rpd,currentDay,row.id]);
    return { ...row, rpm_used: rpm, rpm_window_start: nextWindowStart, rpd_used: rpd, rpd_day_bucket: currentDay };
  }
  return row;
}
async function availableKeys(model) {
  await syncEnvironmentKeys();
  const now = new Date(), limits = limitsFor(model);
  const refreshed = [];
  for (const row of await rows()) {
    const current = await refreshWindows(row,now);
    if (current.status === 'cooling' && (!current.cooldown_until || Date.parse(current.cooldown_until) <= now.getTime())) {
      await dbRun("UPDATE ai_keys SET status='healthy',cooldown_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?",[current.id]);
      current.status = 'healthy'; current.cooldown_until = null;
    }
    refreshed.push(current);
  }
  return refreshed.filter(row => row.status === 'healthy' && row.rpm_used < limits.rpm && row.rpd_used < limits.rpd)
    .sort((a,b) => ((a.rpm_used / limits.rpm) + (a.rpd_used / limits.rpd)) - ((b.rpm_used / limits.rpm) + (b.rpd_used / limits.rpd)));
}
async function reserveKey(row) {
  const now = new Date().toISOString();
  await dbRun(`UPDATE ai_keys SET rpm_used=rpm_used+1,rpd_used=rpd_used+1,rpm_window_start=COALESCE(rpm_window_start,?),
    rpd_day_bucket=?,last_used_at=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`,[now,dayBucket(),now,row.id]);
}
async function markSuccess(id) {
  await dbRun("UPDATE ai_keys SET consecutive_errors=0,last_error_class=NULL,status='healthy',cooldown_until=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
  globalFailures = 0; globalOpenUntil = 0;
}
async function markFailure(id, classification, cooldownMs = 0) {
  const until = cooldownMs ? new Date(Date.now() + cooldownMs).toISOString() : null;
  const row = await dbGet('SELECT consecutive_errors FROM ai_keys WHERE id=?',[id]);
  const errors = (row?.consecutive_errors ?? 0) + 1;
  const status = cooldownMs || errors >= 5 ? 'cooling' : 'healthy';
  const cooldown = cooldownMs ? until : (errors >= 5 ? new Date(Date.now()+30_000).toISOString() : null);
  await dbRun('UPDATE ai_keys SET status=?,cooldown_until=?,consecutive_errors=?,last_error_class=?,updated_at=CURRENT_TIMESTAMP WHERE id=?',
    [status,cooldown,errors,classification,id]);
  globalFailures += 1;
  if (globalFailures >= GLOBAL_FAILURE_THRESHOLD) globalOpenUntil = Date.now() + GLOBAL_COOLDOWN_MS;
}
async function disableKey(id) {
  await dbRun("UPDATE ai_keys SET status='disabled',cooldown_until=NULL,last_error_class='invalid_key',consecutive_errors=consecutive_errors+1,updated_at=CURRENT_TIMESTAMP WHERE id=?",[id]);
}
async function computeResumeAt(model) {
  const now = Date.now(), limits = limitsFor(model);
  const candidates = (await rows()).filter(row => row.status !== 'disabled').map(row => {
    if (row.cooldown_until && Date.parse(row.cooldown_until) > now) return Date.parse(row.cooldown_until);
    if (row.rpd_day_bucket === dayBucket() && row.rpd_used >= limits.rpd) return nextQuotaReset().getTime();
    if (row.rpm_used >= limits.rpm && row.rpm_window_start) return Date.parse(row.rpm_window_start) + 60_000;
    return now + 60_000;
  });
  return candidates.length ? Math.max(now + 1000, Math.min(...candidates)) : now + 60_000;
}
export function getAiCircuitStatus() {
  return { global: { state: globalOpenUntil > Date.now() ? 'open' : 'closed', open_until: globalOpenUntil ? new Date(globalOpenUntil).toISOString() : null, failures: globalFailures } };
}
export async function getAiConcurrency() {
  const healthy = (await listAiKeys()).filter(row => row.status === 'healthy').length;
  return Math.max(1, Math.min(healthy || 1, env.PDF_WORKER_CONCURRENCY));
}
export async function getAiHealth() {
  const keys = await listAiKeys();
  const nextReset = nextQuotaReset().toISOString();
  return { keys: keys.map(row => ({ id:row.id,label:row.label,project_label:row.project_label,last4:row.last4,status:row.status,cooldown_until:row.cooldown_until,rpd_used:row.rpd_used,next_reset:nextReset,last_error_class:row.last_error_class })),
    healthy_key_count: keys.filter(row=>row.status==='healthy').length, circuit: getAiCircuitStatus() };
}
export async function getAiQuotaSnapshot(model = env.GEMINI_MODEL) {
  const limits = limitsFor(model || 'default');
  const keys = await listAiKeys();
  const active = keys.filter(key => key.status !== 'disabled');
  const now = Date.now();
  const remainingDailyQuota = active.reduce((sum, key) => {
    const used = key.rpd_day_bucket === dayBucket() ? Number(key.rpd_used || 0) : 0;
    return sum + Math.max(0, limits.rpd - used);
  }, 0);
  const healthyKeys = keys.filter(key => key.status === 'healthy' && Number(key.rpm_used || 0) < limits.rpm && (key.rpd_day_bucket === dayBucket() ? Number(key.rpd_used || 0) : 0) < limits.rpd).length;
  const coolingKeys = keys.filter(key => key.status === 'cooling' && (!key.cooldown_until || Date.parse(key.cooldown_until) > now));
  const coolingUntil = coolingKeys.map(key => Date.parse(key.cooldown_until)).filter(Number.isFinite);
  return { model, healthyKeys, coolingKeys: coolingKeys.length, disabledKeys: keys.filter(key => key.status === 'disabled').length,
    totalKeys: keys.length, dailyCapacity: remainingDailyQuota, remainingDailyQuota,
    requestsPerMinutePerKey: limits.rpm, dailyLimitPerKey: limits.rpd,
    nextQuotaReset: nextQuotaReset().toISOString(),
    nextKeyAvailableAt: healthyKeys ? new Date().toISOString() : coolingUntil.length ? new Date(Math.min(...coolingUntil)).toISOString() : nextQuotaReset().toISOString() };
}
export function shouldPromoteToFallbackModel({ hasNextModel, modelTransientFailures, maxModelTransientFailures = Infinity }) {
  return Boolean(hasNextModel) && modelTransientFailures >= maxModelTransientFailures;
}

export async function runWithKeyPool({
  models, request, maxSameKeyRetries = 3, timeoutMs = 60_000,
  maxModelTransientFailures = Infinity, onModelFallback = null,
  random = Math.random, wait = sleep
}) {
  const modelChain = [...new Set((models ?? []).filter(Boolean))];
  if (!modelChain.length) throw new Error('No Gemini model configured. Set GEMINI_MODEL or GEMINI_MODEL_CHAIN.');
  let lastError;
  let shortRpmWaits = 0;
  const failedModels = [];

  // A minute-window RPM reset is recoverable within the current batch. Daily
  // quota exhaustion and long cooldowns remain job-level pause conditions.
  while (true) {
    for (const model of modelChain) {
      let modelTransientFailures = 0;
      const hasNextModel = model !== modelChain.at(-1);
      const attempted = new Set();
      let promoteToNextModel = false;
      while (true) {
        if (globalOpenUntil > Date.now()) throw new AllKeysExhaustedError(globalOpenUntil,{ circuit:'global', model });
        const candidates = (await availableKeys(model)).filter(row => !attempted.has(row.id));
        if (!candidates.length) break;
        const keyRow = candidates[0]; attempted.add(keyRow.id);
        const key = decryptSecret(keyRow);
        registerSecretForRedaction(key);
        for (let attempt=0; attempt<maxSameKeyRetries; attempt+=1) {
          await reserveKey(keyRow);
          let timer;
          try {
            const timeout = new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error(`Gemini request timed out after ${timeoutMs}ms.`),{code:'ETIMEDOUT'})),timeoutMs);});
            const result = await Promise.race([request({key,model,attempt}),timeout]);
            clearTimeout(timer);
            await markSuccess(keyRow.id);
            const earlierFailedModels = failedModels.filter(failedModel => modelChain.indexOf(failedModel) < modelChain.indexOf(model));
            if (earlierFailedModels.length) onModelFallback?.({ failedModels: earlierFailedModels, succeededModel: model });
            return result;
          } catch (error) {
            clearTimeout(timer); lastError = error;
            const classification = classifyGeminiError(error);
            if (classification === 'invalid_key') { await disableKey(keyRow.id); break; }
            if (classification === 'quota_minute') { await markFailure(keyRow.id,classification,parseRetryDelay(error,60_000)); break; }
            if (classification === 'quota_day') { await markFailure(keyRow.id,classification,nextQuotaReset().getTime()-Date.now()); break; }
            if (classification === 'transient') {
              modelTransientFailures += 1;
              await markFailure(keyRow.id,classification);
              if (shouldPromoteToFallbackModel({ hasNextModel, modelTransientFailures, maxModelTransientFailures })) {
                promoteToNextModel = true;
                break;
              }
              if (attempt + 1 < maxSameKeyRetries) await wait(fullJitterDelay(attempt,1000,60_000,random));
              continue;
            }
            if (classification === 'safety' || classification === 'malformed_json') throw error;
            throw error;
          }
        }
        if (promoteToNextModel) break;
      }
      if (modelTransientFailures > 0 && hasNextModel && !failedModels.includes(model)) failedModels.push(model);
    }

    const resumeAt = await computeResumeAt(modelChain.at(-1));
    const waitMs = resumeAt - Date.now();
    const hasRemainingDailyQuota = (await rows()).some(row => row.status !== 'disabled' &&
      (row.rpd_day_bucket !== dayBucket() || Number(row.rpd_used || 0) < limitsFor(modelChain.at(-1)).rpd));
    if (waitMs > 0 && waitMs <= 65_000 && hasRemainingDailyQuota && shortRpmWaits < 2) {
      shortRpmWaits += 1;
      await wait(waitMs + 250);
      continue;
    }
    throw new AllKeysExhaustedError(resumeAt,{ modelChain, lastErrorClass:lastError ? classifyGeminiError(lastError) : null,
      shortRpmWaits });
  }
}
export async function testAiKey(id, model) {
  const row = await dbGet('SELECT * FROM ai_keys WHERE id=?',[id]);
  if (!row) throw Object.assign(new Error('AI key not found.'),{status:404});
  const key = decryptSecret(row);
  registerSecretForRedaction(key);
  const selectedModel = model || env.GEMINI_MODEL || env.GEMINI_MODEL_CHAIN[0];
  if (!selectedModel) throw Object.assign(new Error('No model configured.'),{status:503});
  const { GoogleGenAI } = await import('@google/genai');
  try {
    const client = new GoogleGenAI({apiKey:key});
    await client.models.generateContent({model:selectedModel,contents:'Reply with OK.'});
    await markSuccess(id);
    return { ok:true, model:selectedModel };
  } catch (error) {
    const kind = classifyGeminiError(error);
    if (kind === 'invalid_key') await disableKey(id);
    else if (kind.startsWith('quota_')) await markFailure(id,kind,kind==='quota_day'?nextQuotaReset().getTime()-Date.now():parseRetryDelay(error));
    throw Object.assign(new Error(`Key test failed: ${kind}.`),{status:502,code:kind});
  }
}
