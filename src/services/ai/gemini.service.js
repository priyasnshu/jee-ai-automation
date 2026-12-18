import fs from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import { env } from '../../config/env.js';
import { logger } from '../logger.js';
import { runWithKeyPool, getAiHealth } from './key-pool.service.js';

let testTransport = null;
export function setGeminiTransportForTests(handler) {
  if (env.NODE_ENV !== 'test') throw new Error('Test transport is only available in NODE_ENV=test.');
  testTransport = handler;
}
const DEPRIORITIZE_TTL_MS = 15 * 60_000;
const deprioritizedModels = new Map();

function modelChain(preferred) {
  const chain = [...new Set([
    preferred,
    ...env.GEMINI_MODEL_CHAIN,
    env.GEMINI_MODEL,
    ...(env.NODE_ENV === 'test' ? [] : ['gemini-3.5-flash-lite'])
  ].filter(Boolean))];
  const now = Date.now();
  for (const [model, until] of deprioritizedModels) {
    if (until <= now) deprioritizedModels.delete(model);
  }
  return chain.sort((a, b) => Number(deprioritizedModels.has(a)) - Number(deprioritizedModels.has(b)));
}
function responseText(response, label) {
  if (response?.promptFeedback?.blockReason || response?.candidates?.[0]?.finishReason === 'SAFETY') {
    throw Object.assign(new Error(`${label} response was blocked by safety policy.`), { code: 'AI_SAFETY_BLOCK' });
  }
  const value = response?.text?.trim();
  if (!value || response?.candidates?.length === 0) {
    throw Object.assign(new Error(`${label} returned an empty response.`), { code: 'AI_RESPONSE_EMPTY' });
  }
  return value;
}
function repairJsonText(value) {
  let text = String(value ?? '').trim().replace(/^\u0060\u0060\u0060(?:json)?\s*/i, '').replace(/\s*\u0060\u0060\u0060$/, '');
  const first = text.indexOf('{'), last = text.lastIndexOf('}');
  if (first >= 0 && last > first) text = text.slice(first, last + 1);
  text = text.replace(/,\s*([}\]])/g, '$1');
  return text;
}
function parseJson(response, label, allowRepair = false) {
  const value = responseText(response, label);
  try { return JSON.parse(value); }
  catch (cause) {
    if (allowRepair) {
      try { return JSON.parse(repairJsonText(value)); } catch { /* preserve original parse error */ }
    }
    throw Object.assign(new Error(`${label} returned malformed JSON.`), { code: 'AI_JSON_PARSE_ERROR', cause, rawText: value });
  }
}
async function requestWithPool({ model, prompt, responseSchema, contents, label }) {
  const models = modelChain(model);
  const request = async ({ key, model: selected }) => {
    if (testTransport) return testTransport({ key, model:selected, prompt, contents, responseSchema });
    const ai = new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 60_000 } });
    return ai.models.generateContent({ model: selected, contents: contents ?? prompt,
      config: { responseMimeType: 'application/json', responseSchema } });
  };
  let response;
  try {
    response = await runWithKeyPool({ models, request });
    return parseJson(response, label);
  } catch (error) {
    // Safety blocks and malformed structured output are prompt/response issues, not key failures.
    if (!['AI_SAFETY_BLOCK','AI_JSON_PARSE_ERROR','AI_RESPONSE_EMPTY'].includes(error?.code)) throw error;
    const adjusted = `${typeof prompt === 'string' ? prompt : ''}\n\nReturn exactly one valid JSON object matching the supplied response schema. Avoid markdown fences. If the request is safety-restricted, return a concise safe refusal in the schema.`;
    try {
      response = await runWithKeyPool({ models, request: ({key,model:selected}) => {
        if (testTransport) return testTransport({key,model:selected,prompt:adjusted,responseSchema});
        const ai = new GoogleGenAI({ apiKey:key, httpOptions:{timeout:60_000} });
        return ai.models.generateContent({ model:selected, contents: contents ? [{role:'user',parts:[{text:adjusted},...contents[0].parts.slice(1)]}] : adjusted,
          config:{responseMimeType:'application/json',responseSchema} });
      }});
      return parseJson(response,label,true);
    } catch (retryError) {
      if (retryError?.code === 'AI_JSON_PARSE_ERROR' && retryError.rawText) {
        try { return JSON.parse(repairJsonText(retryError.rawText)); } catch { /* report typed error below */ }
      }
      throw retryError;
    }
  }
}

export async function geminiStructuredJson({ prompt, responseSchema, model = env.GEMINI_MODEL }) {
  if (!model && !env.GEMINI_MODEL_CHAIN.length) throw new Error('GEMINI_MODEL or GEMINI_MODEL_CHAIN is not configured.');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('prompt is required.');
  return requestWithPool({ prompt, responseSchema, model, label:'Gemini' });
}

/** Read local images and submit them inline; no remote URL fetch is performed. */
export async function geminiVisionStructuredJson({ prompt, imagePaths, responseSchema, model = (env.GEMINI_VISION_MODEL || env.GEMINI_MODEL) }) {
  if (!model && !env.GEMINI_MODEL_CHAIN.length) throw new Error('GEMINI_VISION_MODEL, GEMINI_MODEL, or GEMINI_MODEL_CHAIN is not configured.');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new TypeError('prompt is required.');
  if (!Array.isArray(imagePaths) || imagePaths.length < 1 || imagePaths.length > 8) throw new RangeError('imagePaths must contain 1 to 8 image paths.');
  const mime = new Map([['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.webp','image/webp']]);
  const parts = [{ text: prompt }];
  let totalBytes = 0;
  for (const imagePath of imagePaths) {
    if (typeof imagePath !== 'string' || !imagePath.trim()) throw new TypeError('Each image path must be a non-empty string.');
    const type = mime.get(imagePath.slice(imagePath.lastIndexOf('.')).toLowerCase());
    if (!type) throw new TypeError(`Unsupported vision image format: ${imagePath}`);
    const bytes = await fs.readFile(imagePath);
    totalBytes += bytes.length;
    if (!bytes.length || bytes.length > 20 * 1024 * 1024 || totalBytes > 40 * 1024 * 1024) {
      throw new RangeError('Vision images must be non-empty, <=20 MB each, and <=40 MB total.');
    }
    parts.push({ inlineData: { mimeType: type, data: bytes.toString('base64') } });
  }
  const models = modelChain(model);
  const onModelFallback = ({ failedModels }) => {
    const until = Date.now() + DEPRIORITIZE_TTL_MS;
    for (const failedModel of failedModels) deprioritizedModels.set(failedModel, until);
  };
  const poolOptions = { maxSameKeyRetries: 1, maxModelTransientFailures: 2, onModelFallback };
  const request = async ({key,model:selected}) => {
    if (testTransport) return testTransport({key,model:selected,prompt,contents:[{role:'user',parts}],responseSchema});
    const ai = new GoogleGenAI({apiKey:key,httpOptions:{timeout:45_000}});
    return ai.models.generateContent({model:selected,contents:[{role:'user',parts}],config:{responseMimeType:'application/json',responseSchema}});
  };
  let response;
  try {
    response = await runWithKeyPool({models,request,timeoutMs:45_000,...poolOptions});
    return parseJson(response,'Gemini vision');
  } catch (error) {
    if (!['AI_SAFETY_BLOCK','AI_JSON_PARSE_ERROR','AI_RESPONSE_EMPTY'].includes(error?.code)) throw error;
    const retryParts = [{text:`${prompt}\n\nReturn exactly one valid JSON object matching the schema. Do not use markdown fences.`},...parts.slice(1)];
    response = await runWithKeyPool({models,request:async({key,model:selected})=>{
      if (testTransport) return testTransport({key,model:selected,prompt:retryParts[0].text,contents:[{role:'user',parts:retryParts}],responseSchema});
      const ai=new GoogleGenAI({apiKey:key,httpOptions:{timeout:45_000}});
      return ai.models.generateContent({model:selected,contents:[{role:'user',parts:retryParts}],config:{responseMimeType:'application/json',responseSchema}});
    },timeoutMs:45_000,...poolOptions});
    return parseJson(response,'Gemini vision',true);
  }
}
export async function checkGemini() {
  if (env.MOCK_EXTERNAL_SERVICES) return {status:'mock',configured:true};
  const health = await getAiHealth();
  return {status:health.healthy_key_count?'configured':'not_configured',configured:health.healthy_key_count>0,keyCount:health.keys.length};
}
