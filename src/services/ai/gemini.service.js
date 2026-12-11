import fs from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import { env } from '../../config/env.js';
import { logger } from '../logger.js';
import { withRetry } from './retry.js';

let client;
function getClient() {
 if (!env.GEMINI_API_KEY) throw new Error('GEMINI_API_KEY is not configured.');
 client ??= new GoogleGenAI({ apiKey: env.GEMINI_API_KEY, httpOptions: { timeout: 60000 } });
 return client;
}
function parseJson(response, label) {
 const value = response.text?.trim();
 if (!value) throw Object.assign(new Error(`${label} returned an empty response.`), { code: 'AI_RESPONSE_EMPTY' });
 try { return JSON.parse(value); }
 catch (cause) { throw Object.assign(new Error(`${label} returned malformed JSON.`), { code: 'AI_JSON_PARSE_ERROR', cause }); }
}
export async function geminiStructuredJson({ prompt, responseSchema, model = env.GEMINI_MODEL }) {
 if (!model) throw new Error('GEMINI_MODEL is not configured.');
 const ai = getClient();
 return withRetry(async () => {
  const response = await ai.models.generateContent({ model, contents: prompt,
   config: { responseMimeType: 'application/json', responseSchema } });
  return parseJson(response, 'Gemini');
 }, { onRetry: ({ attempt, delay, error }) => logger.warn({ attempt, delay, err: error }, 'Retrying Gemini structured-output request') });
}

/** Read local images and submit them inline to Gemini; no remote URL fetch is performed. */
export async function geminiVisionStructuredJson({ prompt, imagePaths, responseSchema, model = (env.GEMINI_VISION_MODEL || env.GEMINI_MODEL) }) {
 if (!model) throw new Error('GEMINI_VISION_MODEL or GEMINI_MODEL is not configured.');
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
 const ai = getClient();
 return withRetry(async () => {
  const response = await ai.models.generateContent({ model, contents: [{ role: 'user', parts }],
   config: { responseMimeType: 'application/json', responseSchema } });
  return parseJson(response, 'Gemini vision');
 }, { onRetry: ({ attempt, delay, error }) => logger.warn({ attempt, delay, err: error }, 'Retrying Gemini vision structured-output request') });
}
export async function checkGemini() {
 if (env.MOCK_EXTERNAL_SERVICES) return { status: 'mock', configured: true };
 if (!env.GEMINI_API_KEY || !env.GEMINI_MODEL) return { status: 'not_configured', configured: false };
 return { status: 'configured', configured: true };
}
