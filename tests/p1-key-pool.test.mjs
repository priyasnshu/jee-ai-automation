import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const directory = mkdtempSync(join(tmpdir(), 'jee-p1-ai-'));
process.env.NODE_ENV = 'test';
process.env.AUTH_REQUIRED = 'false';
process.env.ADMIN_EMAIL = 'p1@example.test';
process.env.ADMIN_PASSWORD = '';
process.env.SESSION_SECRET = 'test-session-secret-with-at-least-32-characters';
process.env.DATABASE_URL = join(directory, 'p1.sqlite');
process.env.GEMINI_API_KEY = '';
process.env.GEMINI_API_KEYS = '';
process.env.GEMINI_MODEL = 'model-primary';
process.env.GEMINI_MODEL_CHAIN = 'model-primary,model-fallback';
process.env.AI_LIMITS_JSON = '{"default":{"rpm":1000,"tpm":1000000,"rpd":1000}}';
process.env.AI_QUOTA_RESET_TZ = 'America/Los_Angeles';

const { runMigrations, getDb, closeDb } = await import('../src/database/index.js');
const { addAiKey, runWithKeyPool, AllKeysExhaustedError, nextQuotaReset, getAiHealth } = await import('../src/services/ai/key-pool.service.js');
const { encryptSecret, decryptSecret, redactSecrets } = await import('../src/utils/crypto.js');
const { geminiStructuredJson, setGeminiTransportForTests } = await import('../src/services/ai/gemini.service.js');
const { updateExecutionStatus } = await import('../src/services/execution.service.js');
const { getOrCreateDefaultUser } = await import('../src/services/auth.service.js');
const { createExecution } = await import('../src/services/execution.service.js');

let handler = async () => ({ status:200, body:{text:'{"ok":true}'} });
const server = http.createServer(async (req,res) => {
  let body = '';
  for await (const chunk of req) body += chunk;
  try {
    const result = await handler({ key:req.headers['x-test-key'], model:JSON.parse(body || '{}').model, body:JSON.parse(body || '{}') });
    if (result?.hang) return;
    if (result?.retryAfter) res.setHeader('retry-after',result.retryAfter);
    res.writeHead(result.status || 200, {'content-type':'application/json'});
    res.end(JSON.stringify(result.body ?? {}));
  } catch(error) {
    res.writeHead(500,{'content-type':'application/json'});
    res.end(JSON.stringify({message:error.message}));
  }
});
let endpoint;
before(async () => {
  await runMigrations();
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  endpoint = `http://127.0.0.1:${server.address().port}/generate`;
});
after(async () => {
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
  await closeDb();
  rmSync(directory,{recursive:true,force:true});
});
function resetKeys() {
  getDb().prepare('DELETE FROM ai_keys').run();
  handler = async () => ({status:200,body:{text:'{"ok":true}'}});
}
async function addKeys(count) {
  return Promise.all(Array.from({length:count},(_,i)=>addAiKey({key:`test-gemini-key-${String(i+1).padStart(2,'0')}-secret-value`,label:`Key ${i+1}`,project_label:'P1 tests'})));
}
async function mockRequest({key,model}) {
  const response = await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json','x-test-key':key},body:JSON.stringify({model})});
  const body = await response.json().catch(()=>({}));
  if (!response.ok) throw Object.assign(new Error(body.message || `Mock Gemini HTTP ${response.status}`),{status:response.status,details:body.details,headers:response.headers});
  return body;
}

test('AES-256-GCM encrypts/decrypts and secret redaction strips URL keys, Bearer tokens and known values',() => {
  const secret='known-gemini-secret-123456789';
  const encrypted=encryptSecret(secret);
  assert.notEqual(encrypted.encrypted_key,secret);
  assert.equal(decryptSecret(encrypted),secret);
  const safe=redactSecrets(`https://generativelanguage.test/v1?key=${secret} Bearer abc.def.ghi token=${secret}`,[secret]);
  assert.doesNotMatch(safe,new RegExp(secret));
  assert.doesNotMatch(safe,/Bearer abc\.def\.ghi/);
  assert.match(safe,/\[REDACTED\]/);
});

test('429 with RetryInfo cools the affected key and immediately rotates to a healthy key',async()=>{
  resetKeys();const keys=await addKeys(2);
  handler=async({key})=>key=== 'test-gemini-key-01-secret-value'
    ? {status:429,body:{message:'RESOURCE_EXHAUSTED',details:[{'@type':'type.googleapis.com/google.rpc.RetryInfo',retryDelay:'2s'}]}}
    : {status:200,body:{text:'{"ok":true}'}};
  const result=await runWithKeyPool({models:['model-primary'],request:mockRequest});
  assert.deepEqual(result,{text:'{"ok":true}'});
  const first=getDb().prepare('SELECT * FROM ai_keys WHERE id=?').get(keys[0].id);
  assert.equal(first.status,'cooling');
  assert.ok(Date.parse(first.cooldown_until)>Date.now());
});

test('429 without RetryInfo uses the conservative fallback cooldown',async()=>{
  resetKeys();const [key]=await addKeys(1);
  handler=async()=>({status:429,body:{message:'RESOURCE_EXHAUSTED rate limit'}});
  await assert.rejects(runWithKeyPool({models:['model-primary'],request:mockRequest}),AllKeysExhaustedError);
  const row=getDb().prepare('SELECT * FROM ai_keys WHERE id=?').get(key.id);
  assert.equal(row.status,'cooling');
  assert.ok(Date.parse(row.cooldown_until)-Date.now()>50_000);
});

test('daily quota cools a key until midnight in AI_QUOTA_RESET_TZ',async()=>{
  resetKeys();const [key]=await addKeys(1);
  handler=async()=>({status:429,body:{message:'Daily per-day request quota exceeded',details:[{'@type':'type.googleapis.com/google.rpc.QuotaFailure',violations:[{quotaId:'GenerateRequestsPerDayPerProject'}]}]}});
  await assert.rejects(runWithKeyPool({models:['model-primary'],request:mockRequest}),AllKeysExhaustedError);
  const row=getDb().prepare('SELECT * FROM ai_keys WHERE id=?').get(key.id);
  const reset=nextQuotaReset();
  assert.equal(row.status,'cooling');
  assert.ok(Math.abs(Date.parse(row.cooldown_until)-reset.getTime())<1500);
});

test('quota reset formatter is cached and repeated health probes have bounded RSS growth', async () => {
  resetKeys();
  await addKeys(2);

  const OriginalDateTimeFormat = Intl.DateTimeFormat;
  let formatterConstructions = 0;
  Intl.DateTimeFormat = function (...args) {
    formatterConstructions += 1;
    return new OriginalDateTimeFormat(...args);
  };

  try {
    const rssBefore = process.memoryUsage().rss;
    const health = await getAiHealth();
    const rssAfterFirstHealth = process.memoryUsage().rss;

    assert.equal(health.keys.length, 2);
    assert.ok(
      rssAfterFirstHealth - rssBefore < 24 * 1024 * 1024,
      'one health probe must not allocate tens of megabytes of native RSS'
    );
    assert.ok(formatterConstructions <= 1, 'health must reuse the configured timezone formatter or construct it only once');

    const otherTimezone = 'Pacific/Chatham';
    const constructionsBeforeOtherTimezone = formatterConstructions;
    nextQuotaReset(new Date(), otherTimezone);
    assert.equal(formatterConstructions, constructionsBeforeOtherTimezone + 1, 'a new timezone creates exactly one cached formatter');

    const constructionsAfterWarmup = formatterConstructions;
    const rssBeforeRepeatedCalls = process.memoryUsage().rss;
    for (let i = 0; i < 200; i += 1) {
      await getAiHealth();
      nextQuotaReset(new Date(), otherTimezone);
    }
    const rssAfterRepeatedCalls = process.memoryUsage().rss;

    assert.equal(formatterConstructions, constructionsAfterWarmup, 'repeated calls reuse both cached formatters');
    assert.ok(
      rssAfterRepeatedCalls - rssBeforeRepeatedCalls < 24 * 1024 * 1024,
      'repeated health and quota-reset calls must not cause unbounded RSS growth'
    );
  } finally {
    Intl.DateTimeFormat = OriginalDateTimeFormat;
  }
});

test('503 storms use bounded full jitter, preserve keys, and advance through the model chain',async()=>{
  resetKeys();await addKeys(2);const seen=[];const delays=[];
  handler=async({model})=>{seen.push(model);return model==='model-primary'?{status:503,body:{message:'temporarily unavailable'}}:{status:200,body:{text:'{"ok":true}'}}};
  const result=await runWithKeyPool({models:['model-primary','model-fallback'],request:mockRequest,random:()=>0,wait:async ms=>delays.push(ms)});
  assert.deepEqual(result,{text:'{"ok":true}'});
  assert.ok(seen.filter(model=>model==='model-primary').length>=6);
  assert.ok(seen.includes('model-fallback'));
  assert.ok(delays.every(delay=>delay>=0&&delay<=60_000));
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM ai_keys WHERE status='disabled'").get().n,0);
});

test('401/403 invalid credentials disable only the bad key and continue',async()=>{
  resetKeys();const keys=await addKeys(2);
  handler=async({key})=>key==='test-gemini-key-01-secret-value'
    ? {status:401,body:{message:'API key not valid'}}
    : {status:200,body:{text:'{"ok":true}'}};
  await runWithKeyPool({models:['model-primary'],request:mockRequest});
  assert.equal(getDb().prepare('SELECT status FROM ai_keys WHERE id=?').get(keys[0].id).status,'disabled');
  assert.equal(getDb().prepare('SELECT status FROM ai_keys WHERE id=?').get(keys[1].id).status,'healthy');
});

test('slow requests time out and rotate; malformed structured JSON gets one schema retry and repair',async()=>{
  resetKeys();await addKeys(2);
  handler=async({key})=>key==='test-gemini-key-01-secret-value'?{hang:true}:{status:200,body:{text:'{"ok":true}'}};
  const result=await runWithKeyPool({models:['model-primary'],request:mockRequest,maxSameKeyRetries:1,timeoutMs:15,wait:async()=>{}});
  assert.deepEqual(result,{text:'{"ok":true}'});

  let calls=0;
  setGeminiTransportForTests(async()=>({text:++calls===1?'{"valid":':'{"valid":true,}'}));
  const parsed=await geminiStructuredJson({prompt:'Return JSON',responseSchema:{type:'object'},model:'model-primary'});
  assert.deepEqual(parsed,{valid:true});
  assert.equal(calls,2);
});

test('seven-key chaos: six mid-run failures still allow the batch request to complete',async()=>{
  resetKeys();const keys=await addKeys(7);
  handler=async({key})=>Number(key.match(/key-(\d+)/)?.[1])<=6
    ? {status:503,body:{message:'upstream unavailable'}}
    : {status:200,body:{text:'{"batch":"complete"}'}};
  const result=await runWithKeyPool({models:['model-primary'],request:mockRequest,maxSameKeyRetries:1,wait:async()=>{}});
  assert.deepEqual(result,{text:'{"batch":"complete"}'});
  for(const key of keys.slice(0,6)) assert.notEqual(getDb().prepare('SELECT status FROM ai_keys WHERE id=?').get(key.id).status,'disabled');
});

test('all keys exhausted produces a typed resumeAt and persists paused_quota execution state',async()=>{
  resetKeys();const [key]=await addKeys(1);
  handler=async()=>({status:429,body:{message:'Daily quota exceeded per day'}});
  let exhausted;
  try { await runWithKeyPool({models:['model-primary'],request:mockRequest}); }
  catch(error) { exhausted=error; }
  assert.ok(exhausted instanceof AllKeysExhaustedError);
  assert.ok(Number.isFinite(Date.parse(exhausted.resumeAt)));
  const user=await getOrCreateDefaultUser();
  const execution=await createExecution({userId:user.id,instruction:'P1 quota pause test'});
  await updateExecutionStatus(execution.id,'paused_quota',{resumeAt:exhausted.resumeAt,errorCode:'AI_KEYS_EXHAUSTED',errorMessage:'Quota pause test'});
  const persisted=getDb().prepare('SELECT status,resume_at FROM executions WHERE id=?').get(execution.id);
  assert.equal(persisted.status,'paused_quota');
  assert.equal(persisted.resume_at,exhausted.resumeAt);
  assert.ok(getDb().prepare('SELECT id FROM ai_keys WHERE id=?').get(key.id));
});


test('short RPM cooldown waits once and retries the model loop while daily quota remains', async () => {
  resetKeys();
  const keys = await addKeys(2);
  const { env } = await import('../src/config/env.js');
  const originalLimits = env.AI_LIMITS;
  env.AI_LIMITS = { default: { rpm: 1, tpm: 1_000_000, rpd: 1_000 } };
  const windowStart = new Date(Date.now() - 30_000).toISOString();
  getDb().prepare('UPDATE ai_keys SET rpm_used=1,rpm_window_start=?').run(windowStart);
  const waits = [];
  let requests = 0;
  try {
    const result = await runWithKeyPool({
      models: ['model-primary'],
      request: async () => { requests += 1; return { ok: true }; },
      wait: async ms => {
        waits.push(ms);
        // Simulate the minute window expiring without sleeping in the test.
        getDb().prepare('UPDATE ai_keys SET rpm_used=0,rpm_window_start=?').run(new Date().toISOString());
      }
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(waits.length, 1);
    assert.ok(waits[0] > 0 && waits[0] <= 65_250);
    assert.equal(requests, 1);
    assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM ai_keys WHERE id IN (?,?)').get(keys[0].id, keys[1].id).n, 2);
  } finally {
    env.AI_LIMITS = originalLimits;
  }
});
