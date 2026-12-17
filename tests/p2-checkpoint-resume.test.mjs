import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let db, checkpoint, estimatePdfProcessing, tempDir, userId, fileId, executionId;
before(async()=>{
 tempDir=await fs.mkdtemp(path.join(os.tmpdir(),'p2-checkpoint-'));
 process.env.NODE_ENV='test';
 process.env.AUTH_REQUIRED='false';
 process.env.ADMIN_PASSWORD='p2-test-password-is-long-enough';
 process.env.DATABASE_URL=path.join(tempDir,'test.sqlite');
 process.env.SESSION_SECRET='test-session-secret-that-is-at-least-32-bytes';
 process.env.ADMIN_EMAIL='p2-test@example.test';
 process.env.MOCK_EXTERNAL_SERVICES='true';
 process.env.GEMINI_API_KEY='';
 const database=await import('../src/database/index.js');
 await database.runMigrations();db=database.getDb();
 checkpoint=await import('../src/services/pdf/checkpoint.service.js');
 ({estimatePdfProcessing}=await import('../src/services/pdf/estimator.service.js'));
 userId='p2-user';fileId='p2-file';executionId='p2-execution';
 db.prepare('INSERT INTO users(id,email,password_hash,display_name) VALUES(?,?,?,?)').run(userId,'p2-test@example.test','test-hash','P2 test');
 db.prepare("INSERT INTO uploaded_files(id,user_id,original_name,stored_name,relative_path,mime_type,size_bytes,sha256,kind) VALUES(?,?,?,?,?,?,?,?, 'pdf')").run(fileId,userId,'fixture.pdf','p2-fixture.pdf','storage/p2-fixture.pdf','application/pdf',10,'fixture-sha');
 db.prepare("INSERT INTO executions(id,user_id,instruction,status) VALUES(?,?,?,'queued')").run(executionId,userId,'P2 checkpoint test');
 db.exec('CREATE TABLE checkpoint_test_effects(batch_key TEXT PRIMARY KEY)');
});
after(async()=>{
 try{const {closeDb}=await import('../src/database/index.js');await closeDb();}catch{}
 if(tempDir)await fs.rm(tempDir,{recursive:true,force:true});
});

test('crash after batch 2 resumes at first incomplete unit without duplicate effects',async()=>{
 let aiCalls=0;
 const runBatch=async(batch)=>{
  const pages=[{pageNumber:batch,text:'fixture page '+batch}];
  const hash=await checkpoint.computePageBatchHash(pages,{promptVersion:'extract-v1',model:'mock'});
  return await checkpoint.runIdempotentUnit({executionId,fileId,pageBatchKey:'batch-'+batch,stage:'pass_1',promptVersion:'extract-v1',model:'mock',cacheKey:hash,
   execute:async()=>{aiCalls++;return {raw:{batch},parsed:{batch}};},
   persist:parsed=>db.prepare('INSERT OR IGNORE INTO checkpoint_test_effects(batch_key) VALUES(?)').run('batch-'+parsed.batch)});
 };
 await runBatch(1);await runBatch(2);
 await assert.rejects(async()=>{throw new Error('simulated worker crash after batch 2');},/simulated worker crash/);
 for(let batch=1;batch<=4;batch++)await runBatch(batch);
 assert.equal(aiCalls,4,'completed batches 1-2 must not call the model again');
 assert.equal(db.prepare('SELECT COUNT(*) n FROM checkpoint_test_effects').get().n,4,'each completed batch must persist one effect');
 assert.deepEqual((await checkpoint.checkpointStats(executionId)).find(row=>row.status==='completed')?.count,4);
});

test('content-addressed cache reuses identical content and invalidates prompt/model changes',async()=>{
 const imagePath=path.join(tempDir,'page.png');await fs.writeFile(imagePath,Buffer.from([137,80,78,71,1,2,3]));
 const pages=[{pageNumber:1,imagePath}];
 const original=await checkpoint.computePageBatchHash(pages,{promptVersion:'prompt-v1',model:'model-a'});
 const same=await checkpoint.computePageBatchHash(pages,{promptVersion:'prompt-v1',model:'model-a'});
 const promptChanged=await checkpoint.computePageBatchHash(pages,{promptVersion:'prompt-v2',model:'model-a'});
 const modelChanged=await checkpoint.computePageBatchHash(pages,{promptVersion:'prompt-v1',model:'model-b'});
 assert.equal(original,same);assert.notEqual(original,promptChanged);assert.notEqual(original,modelChanged);
 let calls=0;
 const first=await checkpoint.runIdempotentUnit({executionId,fileId,pageBatchKey:'image-batch-1',stage:'pass_1',promptVersion:'prompt-v1',model:'model-a',cacheKey:original,execute:async()=>{calls++;return {raw:{ok:true},parsed:{ok:true}};}});
 const cached=await checkpoint.runIdempotentUnit({executionId,fileId,pageBatchKey:'image-batch-copy',stage:'pass_1',promptVersion:'prompt-v1',model:'model-a',cacheKey:original,execute:async()=>{calls++;return {raw:{},parsed:{}};}});
 assert.equal(first.fromCache,false);assert.equal(cached.fromCache,true);assert.equal(cached.aiCalls,0);assert.equal(calls,1);
 for(const [key,promptVersion,model] of [[promptChanged,'prompt-v2','model-a'],[modelChanged,'prompt-v1','model-b']]){
  await checkpoint.runIdempotentUnit({executionId,fileId,pageBatchKey:'miss-'+key.slice(0,8),stage:'pass_1',promptVersion,model,cacheKey:key,execute:async()=>{calls++;return {raw:{ok:true},parsed:{ok:true}};}});
 }
 assert.equal(calls,3,'changing prompt or model must require a fresh call');
});

test('56-page estimator computes seven batches and detects insufficient daily quota',async()=>{
 const estimate=await estimatePdfProcessing({totalPages:56,passes:3,slowMode:true,model:'mock'});
 assert.equal(estimate.batchCount,7);
 assert.equal(estimate.estimatedCalls,21);
 assert.equal(estimate.totalPages,56);
 assert.equal(estimate.requiresMultiDay,true,'no configured key capacity must require multi-day scheduling');
 assert.equal(estimate.recommendedSlowMode,true);
});

test('canonical question persistence is transactional and idempotent on resume',async()=>{
 const {persistCanonicalQuestions}=await import('../src/services/questions/processing.js');
 const question={fileId,fileName:'fixture.pdf',external_number:'1',page_start:1,page_end:1,
  question_text:'Calculate the acceleration of a body.',options:[],answer:null,confidence:0.9,
  needs_diagram_hint:false,subject:'physics',question_type:'numerical',subquestions:[],
  solution_text:null,latex_text:null,batchKey:'batch-1'};
 const first=await persistCanonicalQuestions({executionId,questions:[question],topic:'Mechanics',chapter:'Kinematics'});
 const second=await persistCanonicalQuestions({executionId,questions:[question],topic:'Mechanics',chapter:'Kinematics'});
 assert.equal(first.length,1);assert.equal(second.length,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM questions WHERE execution_id=?').get(executionId).n,1);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM question_versions WHERE question_id=?').get(first[0].id).n,1);
});
