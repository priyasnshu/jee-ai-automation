import { queues } from '../queues/queues.js';
import { getDb } from '../database/index.js';
import { RouterRequestSchema } from '../validators/router.js';
import { routeInstruction } from '../services/ai/router.service.js';
import { createExecution, getExecution, listExecutions, listEvents } from '../services/execution.service.js';
import { env } from '../config/env.js';
import { internalId } from '../utils/ids.js';
import { estimatePdfProcessing } from '../services/pdf/estimator.service.js';

function getUserFiles(userId, fileIds) {
  if (!fileIds?.length) return [];
  const placeholders = fileIds.map(() => '?').join(',');
  return getDb().prepare(`SELECT id, original_name, mime_type, size_bytes, kind, page_count FROM uploaded_files WHERE user_id = ? AND id IN (${placeholders})`)
    .all(userId, ...fileIds);
}

export async function previewRouter(req, res) {
  const parsed = RouterRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'validation_error', details: parsed.error.flatten() });
  const files = getUserFiles(req.auth.user_id, parsed.data.fileIds);
  if (files.length !== parsed.data.fileIds.length) return res.status(400).json({ error: 'invalid_files', message: 'One or more files do not belong to your account.' });
  const output = await routeInstruction(parsed.data, files.map(f => ({ id: f.id, originalName: f.original_name, mimeType: f.mime_type, sizeBytes: f.size_bytes, kind: f.kind })));
  res.json({ output, lowConfidence: output.confidence < env.AUTO_PUBLISH_CONFIDENCE_THRESHOLD });
}

export async function runAutomation(req, res) {
  const parsed = RouterRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'validation_error', details: parsed.error.flatten() });
  const files = getUserFiles(req.auth.user_id, parsed.data.fileIds);
  if (files.length !== parsed.data.fileIds.length) return res.status(400).json({ error: 'invalid_files', message: 'One or more files do not belong to your account.' });

  const initialBranch = parsed.data.branch !== 'auto' ? parsed.data.branch : null;
  const execution = createExecution({
    userId: req.auth.user_id,
    instruction: parsed.data.instruction,
    branch: initialBranch,
    confidence: parsed.data.branch !== 'auto' ? 1 : null,
    topic: parsed.data.topic || null,
    chapter: parsed.data.chapter || null,
    requestedCount: parsed.data.requestedCount ?? null,
    publishToTelegram: parsed.data.publishToTelegram ?? false,
    createGoogleDoc: parsed.data.createGoogleDoc ?? false,
    priority: 'normal'
  });
  if (parsed.data.branch === 'pdf_questions') {
    const totalPages = parsed.data.totalPages ?? files.reduce((sum, file) => sum + Number(file.page_count || 0), 0);
    const estimate = totalPages > 0 ? estimatePdfProcessing({ totalPages, passes: 3, slowMode: parsed.data.slowMode }) : null;
    getDb().prepare('UPDATE executions SET slow_mode=?,estimate_json=? WHERE id=?').run(parsed.data.slowMode ? 1 : 0, JSON.stringify(estimate || {status:'unavailable',reason:'total_pages_required'}), execution.id);
  }

  if (files.length) {
    const placeholders = files.map(() => '?').join(',');
    getDb().prepare(`UPDATE uploaded_files SET execution_id = ? WHERE user_id = ? AND id IN (${placeholders})`).run(execution.id, req.auth.user_id, ...files.map(f => f.id));
  }

  const job = await queues.automation.add('route-automation', {
    executionId: execution.id,
    userId: req.auth.user_id,
    instruction: parsed.data.instruction,
    input: parsed.data,
    inputMetadata: files.map(f => ({ id: f.id, originalName: f.original_name, mimeType: f.mime_type, sizeBytes: f.size_bytes, kind: f.kind }))
  }, {
    priority: parsed.data.branch !== 'auto' ? 5 : 5,
    jobId: execution.id
  });

  res.status(202).json({ executionId: execution.id, jobId: String(job.id) });
}

export function executions(req, res) {
  res.json({ executions: listExecutions(req.auth.user_id, Number(req.query.limit) || 30) });
}

export function execution(req, res) {
  const row = getExecution(req.params.id, req.auth.user_id);
  if (!row) return res.status(404).json({ error: 'not_found', message: 'Execution not found.' });
  res.json(row);
}

export function executionEvents(req, res) {
  const row = getExecution(req.params.id, req.auth.user_id);
  if (!row) return res.status(404).json({ error: 'not_found', message: 'Execution not found.' });

  let lastId = Number(req.get('last-event-id') || req.query.after || 0);
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });

  const send = () => {
    const events = listEvents(req.params.id, lastId);
    for (const event of events) {
      res.write(`id: ${event.id}\n`);
      res.write(`event: ${event.event_type}\n`);
      res.write(`data: ${JSON.stringify(event)}\n\n`);
      lastId = event.id;
    }
  };

  send();
  const timer = setInterval(send, 1000);
  const close = () => clearInterval(timer);
  req.on('close', close);
}


export function pdfExecutions(req, res) {
  const rows = getDb().prepare("SELECT * FROM executions WHERE user_id=? AND branch='pdf_questions' ORDER BY created_at DESC LIMIT ?").all(req.auth.user_id, Math.min(Math.max(Number(req.query.limit)||30,1),100));
  res.json({ executions: rows });
}

export function processPdf(req, res) {
  req.body = { ...(req.body || {}), branch: 'pdf_questions' };
  return runAutomation(req, res);
}

export function pdfExecution(req, res) {
  const row = getExecution(req.params.id, req.auth.user_id);
  if (!row || row.branch !== 'pdf_questions') return res.status(404).json({ error: 'not_found', message: 'PDF execution not found.' });
  const db = getDb();
  const summary = db.prepare(`SELECT COUNT(*) total,
      SUM(status='verified') verified,
      SUM(status='needs_review') needs_review,
      SUM(status='rejected') rejected,
      SUM(duplicate_candidate=1) duplicates,
      SUM(needs_diagram=1) diagrams
    FROM questions WHERE execution_id=?`).get(req.params.id);
  const questions = db.prepare(`SELECT q.*, f.original_name source_filename
    FROM questions q LEFT JOIN uploaded_files f ON f.id=q.source_file_id
    WHERE q.execution_id=? ORDER BY q.rowid ASC`).all(req.params.id);
  for (const q of questions) {
    q.options = safeJson(q.options_json, []);
    q.issues = db.prepare('SELECT * FROM question_reviews WHERE question_id=? ORDER BY created_at DESC, version DESC LIMIT 1').get(q.id)?.issues_json ? safeJson(db.prepare('SELECT issues_json FROM question_reviews WHERE question_id=? ORDER BY created_at DESC, version DESC LIMIT 1').get(q.id).issues_json, []) : [];
    q.versions = db.prepare('SELECT * FROM question_versions WHERE question_id=? ORDER BY version_number DESC').all(q.id);
    q.diagram = db.prepare('SELECT id,diagram_type,provider,model,created_at FROM diagrams WHERE question_id=? ORDER BY created_at DESC LIMIT 1').get(q.id) || null;
  }
  const files = db.prepare('SELECT id,original_name,size_bytes,mime_type,page_count,extraction_status,extraction_error,sha256 FROM uploaded_files WHERE execution_id=? ORDER BY created_at').all(req.params.id);
  res.json({ execution: row, summary, files, questions, release: ownedReleaseReport(req.params.id, req.auth.user_id) || null });
}

function safeJson(value, fallback) {
  try { return JSON.parse(value ?? 'null') ?? fallback; } catch { return fallback; }
}

function getOwnedQuestion(questionId, userId) {
  return getDb().prepare(`SELECT q.*, e.user_id FROM questions q JOIN executions e ON e.id=q.execution_id WHERE q.id=? AND e.user_id=?`).get(questionId, userId);
}

export function updateQuestion(req, res) {
  const question = getOwnedQuestion(req.params.id, req.auth.user_id);
  if (!question) return res.status(404).json({ error: 'not_found', message: 'Question not found.' });
  const { questionText, options, answer } = req.body || {};
  if (typeof questionText !== 'string' || !questionText.trim()) return res.status(400).json({ error: 'validation_error', message: 'questionText is required.' });
  if (options !== undefined && (!Array.isArray(options) || options.some(option => typeof option !== 'string'))) return res.status(400).json({ error: 'validation_error', message: 'options must be an array of strings.' });
  const db=getDb();
  const nextVersion = (db.prepare('SELECT COALESCE(MAX(version_number),0)+1 next FROM question_versions WHERE question_id=?').get(question.id).next);
  const finalOptions = options ?? safeJson(question.options_json, []);
  db.prepare('UPDATE questions SET question_text=?, raw_text=?, options_json=?, answer=?, status=\'needs_review\', updated_at=CURRENT_TIMESTAMP WHERE id=?').run(questionText.trim(), questionText.trim(), JSON.stringify(finalOptions), answer ?? null, question.id);
  db.prepare(`INSERT INTO question_versions (id,question_id,version_number,question_text,options_json,answer,change_type,created_by) VALUES (?,?,?,?,?,?,?,?)`).run(`qv_${Date.now()}_${Math.random().toString(36).slice(2,8)}`,question.id,nextVersion,questionText.trim(),JSON.stringify(finalOptions),answer??null,'manual_edit',req.auth.user_id);
  res.json({ ok:true, version:nextVersion });
}

export function approveQuestion(req, res) {
  return setQuestionReviewStatus(req, res, 'verified');
}

export function rejectQuestion(req, res) {
  return setQuestionReviewStatus(req, res, 'rejected');
}

function setQuestionReviewStatus(req, res, status) {
  const question = getOwnedQuestion(req.params.id, req.auth.user_id);
  if (!question) return res.status(404).json({ error:'not_found', message:'Question not found.' });
  const db=getDb();
  const version=db.prepare('SELECT COALESCE(MAX(version_number),0) + 1 next FROM question_versions WHERE question_id=?').get(question.id).next;
  db.prepare('UPDATE questions SET status=?, updated_at=CURRENT_TIMESTAMP WHERE id=?').run(status,question.id);
  db.prepare(`INSERT INTO question_reviews (id,question_id,reviewer_type,version,status,issues_json,source) VALUES (?,?,?,?,?,?,?)`).run(`review_${Date.now()}_${Math.random().toString(36).slice(2,8)}`,question.id,'human',version,status,'[]','dashboard');
  res.json({ ok:true,status });
}



export async function downloadDiagram(req,res) {
  const row = getDb().prepare(`SELECT d.* FROM diagrams d JOIN questions q ON q.id=d.question_id JOIN executions e ON e.id=q.execution_id WHERE d.id=? AND e.user_id=?`).get(req.params.id, req.auth.user_id);
  if (!row) return res.status(404).json({error:'not_found',message:'Diagram not found.'});
  const path = row.file_path;
  try { await (await import('node:fs/promises')).access(path); } catch { return res.status(404).json({error:'missing_file',message:'Stored diagram is unavailable.'}); }
  return res.sendFile(path);
}

export async function finalizePdfExecution(req,res) {
  const row=getExecution(req.params.id,req.auth.user_id);
  if(!row || row.branch!=='pdf_questions') return res.status(404).json({error:'not_found',message:'PDF execution not found.'});
  const db=getDb();
  const summary=db.prepare(`SELECT COUNT(*) total,SUM(status='needs_review') needs_review,SUM(status='rejected') rejected FROM questions WHERE execution_id=?`).get(req.params.id);
  if(summary.needs_review || summary.rejected) return res.status(409).json({error:'review_required',message:'All questions must be approved and no questions can remain rejected before finalization.',summary});
  db.prepare("UPDATE executions SET status='completed', progress=100, completed_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.params.id);
  res.json({ok:true,status:'completed'});
}

export async function regenerateQuestionEndpoint(req,res){
  const question=getOwnedQuestion(req.params.id,req.auth.user_id);
  if(!question) return res.status(404).json({error:'not_found',message:'Question not found.'});
  const job = await queues.pdfProcessing.add('regenerate-question', { questionId:req.params.id, userId:req.auth.user_id }, { jobId:internalId('regen') });
  return res.status(202).json({ok:true,jobId:String(job.id),status:'queued'});
}

export async function compiledPdfDownload(req,res) {
  const executionRow=getExecution(req.params.id,req.auth.user_id);
  if(!executionRow || executionRow.branch!=='pdf_questions') return res.status(404).json({error:'not_found',message:'PDF execution not found.'});
  const row=getDb().prepare('SELECT * FROM compiled_pdfs WHERE execution_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(req.params.id);
  if(!row) return res.status(404).json({error:'not_found',message:'No compiled PDF is available for this execution.'});
  try { await (await import('node:fs/promises')).access(row.file_path); }
  catch { return res.status(404).json({error:'missing_file',message:'Compiled PDF file is unavailable.'}); }
  const release=ownedReleaseReport(req.params.id,req.auth.user_id);
  if(release?.draft_watermark){
    const manifest=safeJson(row.manifest_json,{});
    if(manifest.draftWatermark!==true)return res.status(409).json({error:'draft_watermark_missing',message:'The unverified draft is withheld because a watermarked PDF is unavailable.'});
    res.setHeader('X-Draft-Watermark','true');
  }
  res.setHeader('Content-Type','application/pdf');
  res.setHeader('Content-Disposition',`inline; filename="execution-${req.params.id}.pdf"`);
  return res.sendFile(row.file_path);
}


function ownedReleaseReport(executionId,userId) {
  return getDb().prepare(`SELECT rr.* FROM release_reports rr JOIN executions e ON e.id=rr.execution_id WHERE rr.execution_id=? AND e.user_id=? ORDER BY rr.created_at DESC LIMIT 1`).get(executionId,userId);
}
async function sendReleaseArtifact(req,res,field,contentType,filename) {
  const executionRow=getExecution(req.params.id,req.auth.user_id);
  if(!executionRow||executionRow.branch!=='pdf_questions')return res.status(404).json({error:'not_found',message:'PDF execution not found.'});
  const report=ownedReleaseReport(req.params.id,req.auth.user_id);
  const filePath=report?.[field];
  if(!filePath)return res.status(404).json({error:'not_found',message:'Requested release artifact is not available.'});
  try{await (await import('node:fs/promises')).access(filePath);}catch{return res.status(404).json({error:'missing_file',message:'Stored release artifact is unavailable.'});}
  res.setHeader('Content-Type',contentType);
  res.setHeader('Content-Disposition',`attachment; filename="${filename}"`);
  if(report.draft_watermark)res.setHeader('X-Draft-Watermark','true');
  return res.sendFile(filePath);
}
export function releaseReportDownload(req,res){return sendReleaseArtifact(req,res,'report_path','application/json',`release-report-${req.params.id}.json`);}
export function certificateDownload(req,res){return sendReleaseArtifact(req,res,'certificate_path','text/html; charset=utf-8',`quality-certificate-${req.params.id}.html`);}
export function needsReviewPdfDownload(req,res){return sendReleaseArtifact(req,res,'needs_review_pdf_path','application/pdf',`needs-review-${req.params.id}.pdf`);}
export function answerKeyDownload(req,res){return sendReleaseArtifact(req,res,'answer_key_path','application/pdf',`answer-key-${req.params.id}.pdf`);}
export function questionsJsonDownload(req,res){
  const executionRow=getExecution(req.params.id,req.auth.user_id);
  if(!executionRow||executionRow.branch!=='pdf_questions')return res.status(404).json({error:'not_found',message:'PDF execution not found.'});
  const questions=getDb().prepare('SELECT id,question_number,question_text,statement_plain,options_json,answer,solution_text,status,verification_score,verification_signals_json,source_error_note,source_page_start,source_page_end,needs_diagram FROM questions WHERE execution_id=? ORDER BY rowid ASC').all(req.params.id);
  return res.json({executionId:req.params.id,questions:questions.map(q=>({...q,options:safeJson(q.options_json,[]),verificationSignals:safeJson(q.verification_signals_json,{})}))});
}

export function pdfAuditDetails(req,res) {
  const executionRow=getExecution(req.params.id,req.auth.user_id);
  if(!executionRow || executionRow.branch!=='pdf_questions') return res.status(404).json({error:'not_found',message:'PDF execution not found.'});
  const db=getDb();
  const compiled=db.prepare('SELECT id,sha256,page_count,question_count,diagram_count,qa_status,created_at FROM compiled_pdfs WHERE execution_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(req.params.id);
  if(!compiled) return res.status(404).json({error:'not_found',message:'No compiled PDF audit exists.'});
  const audit=db.prepare('SELECT id,structural_ok,content_reconciled,visual_ok,diagrams_ok,completion_gate_passed,overall_score,issues_json,report_json,status,created_at FROM pdf_audits WHERE compiled_pdf_id=? ORDER BY created_at DESC LIMIT 1').get(compiled.id);
  if(!audit) return res.status(404).json({error:'not_found',message:'PDF audit has not run yet.'});
  res.json({compiledPdf:compiled,audit:{...audit,issues:safeJson(audit.issues_json,[]),report:safeJson(audit.report_json,{})}});
}

export function diagramReviews(req,res) {
  const row=getDb().prepare(`SELECT d.id,d.question_id,d.execution_id FROM diagrams d JOIN executions e ON e.id=d.execution_id WHERE d.id=? AND e.user_id=?`).get(req.params.id,req.auth.user_id);
  if(!row) return res.status(404).json({error:'not_found',message:'Diagram not found.'});
  const reviews=getDb().prepare('SELECT id,attempt_number,reviewer_provider,reviewer_model,score,rubric_json,hard_check_failures_json,critique,decision,created_at FROM diagram_reviews WHERE diagram_id=? ORDER BY attempt_number ASC').all(req.params.id)
    .map(review=>({...review,rubric:safeJson(review.rubric_json,{}),hardFailures:safeJson(review.hard_check_failures_json,[])}));
  res.json({diagramId:row.id,questionId:row.question_id,reviews});
}

export function pdfEstimate(req, res, next) {
  try {
    const body=req.body||{};
    if(!Array.isArray(body.fileIds)||body.fileIds.length>30||body.fileIds.some(id=>typeof id!=='string'||!id.trim()))
      return res.status(400).json({error:'validation_error',message:'fileIds must be an array of at most 30 file IDs.'});
    const files=getUserFiles(req.auth.user_id,body.fileIds);
    if(files.length!==body.fileIds.length)return res.status(400).json({error:'invalid_files',message:'One or more files do not belong to your account.'});
    const totalPages=body.totalPages ?? files.reduce((sum,file)=>sum+Number(file.page_count||0),0);
    const estimate=estimatePdfProcessing({totalPages,passes:body.passes??3,slowMode:body.slowMode===true});
    return res.json({estimate});
  } catch(error) { return next(error); }
}

export async function latestPdfBenchmark(req,res,next){
 try{const {readFile}=await import('node:fs/promises');const {default:path}=await import('node:path');let raw;
 try{raw=await readFile(path.resolve(process.cwd(),'docs','benchmark-latest.json'),'utf8');}
 catch(error){if(error.code==='ENOENT')return res.json({available:false,message:'No benchmark run recorded yet.'});throw error;}
 let benchmark;try{benchmark=JSON.parse(raw);}catch{return res.status(500).json({available:false,message:'The saved benchmark summary is invalid JSON.'});}
 return res.json({available:true,benchmark});}catch(error){return next(error);}
}
