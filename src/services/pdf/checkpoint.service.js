import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { dbGet, dbAll, dbRun, dbTransaction } from '../../database/index.js';
import { json, safeJsonParse } from '../../utils/json.js';

export async function computePageBatchHash(pages, { promptVersion = 'pdf-extraction-v1', model = '' } = {}) {
  if (!Array.isArray(pages) || !pages.length) throw new TypeError('pages must be a non-empty array');
  const hash = crypto.createHash('sha256');
  hash.update(JSON.stringify({ promptVersion, model }));
  for (const page of pages) {
    hash.update(String(page.pageNumber ?? ''));
    if (page.imagePath) { hash.update('image:'); hash.update(await fs.readFile(page.imagePath)); }
    else { hash.update('text:'); hash.update(String(page.text ?? '')); }
    hash.update('\\0');
  }
  return hash.digest('hex');
}

export async function runIdempotentUnit({ executionId, fileId, pageBatchKey, stage, promptVersion, model, cacheKey, execute, persist }) {
  for (const [key, value] of Object.entries({ executionId, fileId, pageBatchKey, stage, promptVersion, model, cacheKey })) {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(key + ' is required');
  }
  if (typeof execute !== 'function') throw new TypeError('execute must be a function');
  const identity = [executionId, fileId, pageBatchKey, stage, promptVersion, model];
  const claimed = await dbTransaction(async tx => {
    const current = await tx.get('SELECT * FROM pipeline_work_units WHERE execution_id=? AND file_id=? AND page_batch_key=? AND stage=? AND prompt_version=? AND model=?', identity);
    return current?.status === 'completed' ? { completed: current } : { completed: null };
  });
  if (claimed.completed) return {
    parsed: safeJsonParse(claimed.completed.parsed_output_json), raw: safeJsonParse(claimed.completed.raw_output_json),
    fromCheckpoint: true, fromCache: false, aiCalls: 0
  };

  const cached = await dbGet('SELECT * FROM ai_response_cache WHERE cache_key=?', [cacheKey]);
  if (cached) {
    const parsed = safeJsonParse(cached.parsed_output_json), raw = safeJsonParse(cached.raw_output_json);
    await dbTransaction(async tx => {
      await tx.run('UPDATE ai_response_cache SET hit_count=hit_count+1,last_hit_at=CURRENT_TIMESTAMP WHERE cache_key=?', [cacheKey]);
      await tx.run(
        `INSERT INTO pipeline_work_units(id,execution_id,file_id,page_batch_key,stage,prompt_version,model,status,cache_key,raw_output_json,parsed_output_json,started_at,completed_at,updated_at)
         VALUES(?,?,?,?,?,?,?,'completed',?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
         ON CONFLICT(execution_id,file_id,page_batch_key,stage,prompt_version,model) DO UPDATE SET status='completed',
         cache_key=excluded.cache_key,raw_output_json=excluded.raw_output_json,parsed_output_json=excluded.parsed_output_json,
         error_message=NULL,completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP`,
        [crypto.randomUUID(), ...identity, cacheKey, cached.raw_output_json, cached.parsed_output_json]
      );
      if (persist) await persist(parsed);
    });
    return { parsed, raw, fromCheckpoint: false, fromCache: true, aiCalls: 0 };
  }

  await dbRun(
    `INSERT INTO pipeline_work_units(id,execution_id,file_id,page_batch_key,stage,prompt_version,model,status,cache_key,started_at,updated_at)
     VALUES(?,?,?,?,?,?,?,'running',?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)
     ON CONFLICT(execution_id,file_id,page_batch_key,stage,prompt_version,model) DO UPDATE SET status='running',
     cache_key=excluded.cache_key,error_message=NULL,started_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP`,
    [crypto.randomUUID(), ...identity, cacheKey]
  );

  try {
    const result = await execute();
    if (!result || !Object.hasOwn(result, 'parsed')) throw new TypeError('execute must return {raw,parsed}');
    const rawJson = json(result.raw ?? null), parsedJson = json(result.parsed);
    await dbTransaction(async tx => {
      await tx.run(
        'INSERT INTO ai_response_cache(cache_key,stage,prompt_version,model,raw_output_json,parsed_output_json) VALUES(?,?,?,?,?,?) ON CONFLICT(cache_key) DO NOTHING',
        [cacheKey, stage, promptVersion, model, rawJson, parsedJson]
      );
      await tx.run(
        `UPDATE pipeline_work_units SET status='completed',raw_output_json=?,parsed_output_json=?,error_message=NULL,
         completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE execution_id=? AND file_id=? AND page_batch_key=? AND stage=? AND prompt_version=? AND model=?`,
        [rawJson, parsedJson, ...identity]
      );
      if (persist) await persist(result.parsed);
    });
    return { ...result, fromCheckpoint: false, fromCache: false, aiCalls: 1 };
  } catch (error) {
    await dbRun(
      `UPDATE pipeline_work_units SET status='failed',error_message=?,updated_at=CURRENT_TIMESTAMP
       WHERE execution_id=? AND file_id=? AND page_batch_key=? AND stage=? AND prompt_version=? AND model=?`,
      [String(error?.message ?? error).slice(0, 2000), ...identity]
    );
    throw error;
  }
}

export async function checkpointStats(executionId) {
  return dbAll('SELECT status,COUNT(*) count FROM pipeline_work_units WHERE execution_id=? GROUP BY status', [executionId]);
}
