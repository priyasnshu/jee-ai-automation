import 'dotenv/config';
import { z } from 'zod';
const boolString = z.enum(['true', 'false']).transform(v => v === 'true');
const num = (fallback) => z.coerce.number().int().positive().default(fallback);
const schema = z.object({
 AUTH_REQUIRED: boolString.default('false'),
 NODE_ENV: z.enum(['development','test','production']).default('development'),
 PORT: num(3000), HOST: z.string().default('0.0.0.0'),
 DATABASE_URL: z.string().min(1).default('./storage/app.sqlite'),
 REDIS_URL: z.string().url().default('redis://127.0.0.1:6379'),
 SESSION_SECRET: z.string().min(32), SESSION_TTL_HOURS: num(12), REMEMBER_ME_TTL_DAYS: num(30),
 ADMIN_EMAIL: z.string().email(), ADMIN_PASSWORD: z.string().optional().default(''),
 GEMINI_API_KEY: z.string().optional().default(''), GEMINI_API_KEYS: z.string().optional().default(''),
 ...Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`GEMINI_API_KEY_${index + 1}`, z.string().optional().default('')])) ,
 GEMINI_MODEL: z.string().optional().default(''), GEMINI_MODEL_CHAIN: z.string().optional().default(''),
 GEMINI_VISION_MODEL: z.string().optional().default(''),
 AI_ENCRYPTION_SECRET: z.string().optional().default(''), KEY_ENCRYPTION_SECRET: z.string().optional().default(''),
 AI_LIMITS_JSON: z.string().optional().default('{"default":{"rpm":5,"tpm":100000,"rpd":100}}'),
 AI_QUOTA_RESET_TZ: z.string().default('America/Los_Angeles'),
 SECONDARY_VERIFIER_PROVIDER: z.enum(['openai','gemini','none']).default('openai'),
 OPENAI_API_KEY: z.string().optional().default(''), OPENAI_VISION_MODEL: z.string().optional().default(''),
 DIAGRAM_APPROVAL_THRESHOLD: z.coerce.number().min(0.5).max(1).default(0.9),
 VERIFICATION_THRESHOLD: z.coerce.number().min(0).max(1).default(0.90),
 RELEASE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.90),
 MAX_RELEASE_ROUNDS: z.coerce.number().int().min(0).max(3).default(3),
 VERIFICATION_WEIGHTS_JSON: z.string().optional().default('{"s1":0.30,"s2":0.30,"s4":0.10,"s5":0.15,"s6":0.15}'),
 MAX_DIAGRAM_RETRIES: num(3), ENABLE_PDF_COMPILATION: boolString.default('true'),
 PDF_RENDER_DPI: num(200), PDF_WORKER_CONCURRENCY: num(3),
 TELEGRAM_BOT_TOKEN: z.string().optional().default(''), TELEGRAM_CHANNEL_ID: z.string().optional().default(''),
 GOOGLE_CLIENT_ID: z.string().optional().default(''), GOOGLE_CLIENT_SECRET: z.string().optional().default(''),
 GOOGLE_REDIRECT_URI: z.string().optional().default(''), SEARCH_PROVIDER: z.string().optional().default(''),
 SEARCH_API_KEY: z.string().optional().default(''), IMAGE_PROVIDER: z.string().optional().default(''),
 IMAGE_MODEL: z.string().optional().default(''), OCR_PROVIDER: z.string().optional().default(''),
 AUTO_PUBLISH: boolString.default('false'),
 AUTO_PUBLISH_CONFIDENCE_THRESHOLD: z.coerce.number().min(0).max(1).default(0.9),
 POLL_EXPIRATION_HOURS: z.coerce.number().positive().default(24),
 MAX_PDF_COUNT: num(30), MAX_PDF_SIZE_MB: num(50), MAX_IMAGE_SIZE_MB: num(10),
 MAX_QUESTIONS: num(2000), MAX_PDF_BATCH_CHARS: num(45000), MAX_AI_RETRIES: num(3),
 MOCK_EXTERNAL_SERVICES: boolString.default('true'),
 LOG_LEVEL: z.enum(['fatal','error','warn','info','debug','trace']).default('info'),
 TRUST_PROXY: z.coerce.number().int().min(0).default(0)
}).superRefine((value, ctx) => {
 if (value.AUTH_REQUIRED && value.ADMIN_PASSWORD.length < 12) {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['ADMIN_PASSWORD'], message: 'ADMIN_PASSWORD must be at least 12 characters when AUTH_REQUIRED is true.' });
 }
 try {
  const tz = new Intl.DateTimeFormat('en-US', { timeZone: value.AI_QUOTA_RESET_TZ });
  tz.format(new Date());
 } catch {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['AI_QUOTA_RESET_TZ'], message: 'AI_QUOTA_RESET_TZ must be a valid IANA timezone.' });
 }
 try {
  const weights=JSON.parse(value.VERIFICATION_WEIGHTS_JSON), required=['s1','s2','s4','s5','s6'];
  if(!weights||typeof weights!=='object'||Array.isArray(weights)||required.some(k=>!Number.isFinite(Number(weights[k]))||Number(weights[k])<0)||required.reduce((s,k)=>s+Number(weights[k]),0)<=0)throw new Error('invalid weights');
 } catch { ctx.addIssue({code:z.ZodIssueCode.custom,path:['VERIFICATION_WEIGHTS_JSON'],message:'VERIFICATION_WEIGHTS_JSON must contain non-negative s1, s2, s4, s5 and s6 weights with a positive total.'}); }
 try {
  const limits = JSON.parse(value.AI_LIMITS_JSON);
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) throw new Error('object required');
  for (const [model, entry] of Object.entries(limits)) {
   if (!entry || typeof entry !== 'object' || ['rpm','tpm','rpd'].some(k => entry[k] !== undefined && (!Number.isFinite(Number(entry[k])) || Number(entry[k]) <= 0))) throw new Error(`invalid limits for ${model}`);
  }
 } catch {
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['AI_LIMITS_JSON'], message: 'AI_LIMITS_JSON must be a JSON object of positive rpm/tpm/rpd limits.' });
 }
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
 console.error('Invalid environment configuration:');
 console.error(parsed.error.flatten().fieldErrors);
 process.exit(1);
}
export const env = {
 ...parsed.data,
 AI_ENCRYPTION_SECRET: parsed.data.AI_ENCRYPTION_SECRET || parsed.data.KEY_ENCRYPTION_SECRET,
 GEMINI_MODEL_CHAIN: [...new Set(parsed.data.GEMINI_MODEL_CHAIN.replaceAll(String.fromCharCode(10), ',').split(',').map(v => v.trim()).filter(Boolean))],
 AI_LIMITS: JSON.parse(parsed.data.AI_LIMITS_JSON),
 VERIFICATION_WEIGHTS: JSON.parse(parsed.data.VERIFICATION_WEIGHTS_JSON)
};
export const isProduction = env.NODE_ENV === 'production';
