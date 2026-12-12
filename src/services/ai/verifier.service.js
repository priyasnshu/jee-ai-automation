import fs from 'node:fs/promises';
import { env } from '../../config/env.js';
import { logger } from '../logger.js';
import { geminiVisionStructuredJson, geminiStructuredJson } from './gemini.service.js';

const MIME = new Map([['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.webp','image/webp']]);
function extension(file) { return file.slice(file.lastIndexOf('.')).toLowerCase(); }
function parseResponse(body) {
 const content = body?.choices?.[0]?.message?.content;
 if (typeof content !== 'string' || !content.trim()) throw Object.assign(new Error('OpenAI verifier returned an empty response.'), { code: 'VERIFIER_EMPTY_RESPONSE' });
 try { return JSON.parse(content); }
 catch (cause) { throw Object.assign(new Error('OpenAI verifier returned malformed JSON.'), { code: 'VERIFIER_INVALID_JSON', cause }); }
}

async function verifyTextWithOpenAI({ prompt, model }) {
 const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),90000);
 try {
  const response=await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',signal:controller.signal,headers:{Authorization:'Bearer '+env.OPENAI_API_KEY,'Content-Type':'application/json'},body:JSON.stringify({model,messages:[{role:'user',content:prompt}],response_format:{type:'json_object'},temperature:0})});
  const body=await response.json().catch(()=>null);
  if(!response.ok)throw Object.assign(new Error(body?.error?.message||'OpenAI verifier failed with HTTP '+response.status),{code:'OPENAI_VERIFIER_HTTP_ERROR',status:response.status});
  return parseResponse(body);
 } finally {clearTimeout(timer);}
}

async function verifyWithOpenAI({ prompt, imagePaths, model }) {
 if (!env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY is not configured.');
 if (!Array.isArray(imagePaths) || imagePaths.length > 8) throw new RangeError('imagePaths must contain at most 8 image paths.');
 const content = [{ type: 'text', text: prompt }];
 let totalBytes = 0;
 for (const imagePath of imagePaths ?? []) {
  const type = MIME.get(extension(imagePath));
  if (!type) throw new TypeError(`Unsupported verifier image format: ${imagePath}`);
  const bytes = await fs.readFile(imagePath);
  totalBytes += bytes.length;
  if (!bytes.length || bytes.length > 20 * 1024 * 1024 || totalBytes > 40 * 1024 * 1024) {
   throw new RangeError('Verifier images must be non-empty, <=20 MB each, and <=40 MB total.');
  }
  content.push({ type: 'image_url', image_url: { url: `data:${type};base64,${bytes.toString('base64')}`, detail: 'high' } });
 }
 const controller = new AbortController();
 const timer = setTimeout(() => controller.abort(), 90000);
 try {
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
   method: 'POST', signal: controller.signal,
   headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
   body: JSON.stringify({ model, messages: [{ role: 'user', content }], response_format: { type: 'json_object' }, temperature: 0 })
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(body?.error?.message || `OpenAI verifier failed with HTTP ${response.status}.`),
   { code: 'OPENAI_VERIFIER_HTTP_ERROR', status: response.status });
  return parseResponse(body);
 } finally { clearTimeout(timer); }
}

/** Expose selected verifier availability without leaking credentials. */
export function secondaryVerifierStatus() {
 const preferred = env.SECONDARY_VERIFIER_PROVIDER;
 if (preferred === 'none') return { configured: false, provider: 'none', model: null };
 if (preferred === 'openai' && env.OPENAI_API_KEY) return { configured: true, provider: 'openai', model: env.OPENAI_VISION_MODEL };
 if (env.GEMINI_API_KEY && (env.GEMINI_VISION_MODEL || env.GEMINI_MODEL))
  return { configured: true, provider: 'gemini', model: env.GEMINI_VISION_MODEL || env.GEMINI_MODEL, fallback: preferred === 'openai' };
 return { configured: false, provider: null, model: null };
}

/** Independent second pass. Provider errors fail closed and are not treated as approval. */
export async function runSecondaryVerification({ prompt, imagePaths, responseSchema, model }) {
 const preferred = env.SECONDARY_VERIFIER_PROVIDER;
 if (preferred === 'none') return { provider: 'none', model: null, status: 'skipped', result: null };
 if (preferred === 'openai' && env.OPENAI_API_KEY) {
  const selected = model || env.OPENAI_VISION_MODEL;
  const result = imagePaths?.length ? await verifyWithOpenAI({ prompt, imagePaths, model: selected }) : await verifyTextWithOpenAI({ prompt, model: selected });
  return { provider: 'openai', model: selected, status: 'completed', result };
 }
 if (env.GEMINI_API_KEY && (env.GEMINI_VISION_MODEL || env.GEMINI_MODEL)) {
  const selected = model || env.GEMINI_VISION_MODEL || env.GEMINI_MODEL;
  const result = imagePaths?.length ? await geminiVisionStructuredJson({ prompt, imagePaths, responseSchema, model: selected }) : await geminiStructuredJson({ prompt, responseSchema, model: selected });
  logger.info({ provider: 'gemini', model: selected }, 'Secondary verification completed using Gemini vision');
  return { provider: 'gemini', model: selected, status: 'completed', result };
 }
 throw Object.assign(new Error('No secondary verifier configured. Set OPENAI_API_KEY or configure Gemini vision.'), { code: 'SECONDARY_VERIFIER_NOT_CONFIGURED' });
}
