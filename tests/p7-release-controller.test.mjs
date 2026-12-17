import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = mkdtempSync(join(tmpdir(), 'p7-release-'));
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = join(tempDir, 'release.sqlite');
process.env.SESSION_SECRET = 'p7-test-session-secret-at-least-32-chars';
process.env.ADMIN_EMAIL = 'p7-tests@example.invalid';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.RELEASE_THRESHOLD = '0.90';
process.env.MAX_RELEASE_ROUNDS = '3';

const { getDb, runMigrations, closeDb } = await import('../src/database/index.js');
const { runReleaseLoop, computeReleaseMetrics } = await import('../src/services/pdf/release-controller.service.js');
const { buildPrintableHtml, buildPureNodePdf } = await import('../src/services/pdf/pdf.pure.js');
const { compileUnifiedPdf } = await import('../src/services/pdf/compiler.js');
await runMigrations();
const db = getDb();
db.prepare("INSERT INTO users(id,email,password_hash,display_name) VALUES('u1','p7@example.invalid','x','P7')").run();
db.prepare("INSERT INTO executions(id,user_id,instruction,status) VALUES('e1','u1','test','running')").run();

const goodQuestions = () => [{ id:'q1', status:'verified', verification_signals_json:JSON.stringify({s1:1,s2:1}), needs_diagram:0 }];
const goodAudit = () => ({ status:'passed', layers:{C:{visual_ok:true},F:{math_rendering_ok:true}}, issues:[] });
const opts = { reportDir:tempDir };

test('Round 0 below threshold and targeted Round 1 repair releases with report and certificate', async () => {
  let compiles=0;
  const questions=[{...goodQuestions()[0],verification_signals_json:JSON.stringify({s1:.7,s2:.7})}];
  const result=await runReleaseLoop({...opts,executionId:'e1',questions,census:{expectedCount:1},compileFn:async()=>({id:'pdf'+(++compiles)}),auditFn:async()=>goodAudit(),repairFn:async()=>({questions:goodQuestions(),modelsUsed:['repair-model']})});
  assert.equal(result.status,'released');
  assert.equal(result.roundsRun,1);
  assert.equal(result.draftWatermark,false);
  assert.ok(readFileSync(result.reportPath,'utf8').includes('"status": "released"'));
  assert.match(readFileSync(result.certificatePath,'utf8'),/PDF Quality Certificate/);
  assert.equal(compiles,2);
});

test('non-improving repair triggers early stop instead of looping', async () => {
  let calls=0;
  const weak=[{...goodQuestions()[0],verification_signals_json:JSON.stringify({s1:.2,s2:.2})}];
  const census={expectedCount:1};
  const result=await runReleaseLoop({...opts,executionId:'e1',questions:weak,census,compileFn:async()=>({id:'flap'}),auditFn:async()=>goodAudit(),repairFn:async()=>{calls++;return {questions:weak,metrics:computeReleaseMetrics({questions:weak,census,audit:goodAudit()})};}});
  assert.equal(result.status,'needs_review');
  assert.equal(result.stopReason,'repair_did_not_improve');
  assert.equal(calls,1);
  assert.equal(result.roundsRun,0);
});

test('question recall below threshold blocks release regardless of other metrics', async () => {
  const result=await runReleaseLoop({...opts,executionId:'e1',questions:goodQuestions(),census:{expectedCount:2},compileFn:async()=>({id:'blocked'}),auditFn:async()=>goodAudit()});
  assert.equal(result.status,'blocked');
  assert.equal(result.draftWatermark,true);
  assert.equal(result.stopReason,'question_recall_below_threshold');
});

test('still below threshold after three improving revision rounds remains a watermarked draft', async () => {
  let score=.1;
  const census={expectedCount:1};
  const result=await runReleaseLoop({...opts,executionId:'e1',questions:[{...goodQuestions()[0],verification_signals_json:JSON.stringify({s1:score,s2:score})}],census,
    compileFn:async({draftWatermark})=>({id:'draft',draftWatermark}),auditFn:async()=>goodAudit(),
    repairFn:async()=>{score+=.2;const questions=[{...goodQuestions()[0],verification_signals_json:JSON.stringify({s1:score,s2:score})}];return {questions,metrics:computeReleaseMetrics({questions,census,audit:goodAudit()})};},maxRounds:3});
  assert.equal(result.status,'needs_review');
  assert.equal(result.roundsRun,3);
  assert.equal(result.draftWatermark,true);
});

test('main PDF selection excludes needs_review and source_error_suspected into appendix inventory', () => {
  const all=[{id:'v',status:'verified'},{id:'r',status:'needs_review'},{id:'s',status:'source_error_suspected'}];
  assert.deepEqual(all.filter(q=>q.status==='verified').map(q=>q.id),['v']);
  assert.deepEqual(all.filter(q=>['needs_review','source_error_suspected'].includes(q.status)).map(q=>q.id),['r','s']);
  const metrics=computeReleaseMetrics({questions:all,census:{expectedCount:3},audit:goodAudit()});
  assert.equal(metrics.verified_rate,1/3);
});

test('draft watermark is repeated by print CSS on every page', () => {
  const html=buildPrintableHtml({items:[{id:'q1',question_text:'x'}],draftWatermark:true});
  assert.match(html,/position:fixed/);
  assert.match(html,/UNVERIFIED DRAFT/);
  const pdf=buildPureNodePdf({items:[],draftWatermark:true}).toString('ascii');
  assert.match(pdf,/UNVERIFIED DRAFT/);
});

test('compiler writes verified-only main PDF and a separate review appendix', async () => {
  db.prepare("INSERT INTO questions(id,execution_id,question_text,status) VALUES('qv','e1','Verified question','verified'),('qr','e1','Review question','needs_review'),('qs','e1','Source discrepancy','source_error_suspected')").run();
  const main=await compileUnifiedPdf({executionId:'e1',questionStatuses:['verified'],includeAnswerKey:false,outputDir:join(tempDir,'generated'),artifactSuffix:'main'});
  const appendix=await compileUnifiedPdf({executionId:'e1',questionStatuses:['needs_review','source_error_suspected'],includeAnswerKey:false,outputDir:join(tempDir,'generated'),artifactSuffix:'appendix'});
  assert.deepEqual(main.manifest.expectedQuestionIds,['qv']);
  assert.deepEqual(appendix.manifest.expectedQuestionIds,['qr','qs']);
});

test.after(async () => { await closeDb(); rmSync(tempDir,{recursive:true,force:true}); });
