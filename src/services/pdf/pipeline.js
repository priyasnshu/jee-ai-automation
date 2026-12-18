import path from 'node:path';
import fs from 'node:fs/promises';
import { dbGet, dbAll, dbRun, dbTransaction } from '../../database/index.js';
import { env } from '../../config/env.js';
import { validatePdfInput } from './validator.js';
import { processPdfBatchIsolated } from './batch.js';
import { renderPdfPagesToImages } from './renderer.js';
import { assertOcrImagesAvailable } from './ocr-render-guard.js';
import { extractAndPersistFile, pageBatches, extractPass, reconcileChunk, persistCanonicalQuestions, detectDuplicates, persistDuplicateCandidates, qualityAudit, detectDiagrams } from '../questions/processing.js';
import { generateDiagram } from '../image/diagram.service.js';
import { compileUnifiedPdf } from './compiler.js';
import { auditCompiledPdf } from './auditor.js';
import { updateExecutionStatus, updateExecutionProgress, createStep, updateStep, logExecution } from '../execution.service.js';
import { safeJsonParse, json } from '../../utils/json.js';
import { internalId } from '../../utils/ids.js';
import { AllKeysExhaustedError, getAiQuotaSnapshot } from '../ai/key-pool.service.js';
import { computePageBatchHash, runIdempotentUnit } from './checkpoint.service.js';
import { runExtractionV2 } from './extraction-v2.service.js';
import { runSecondaryVerification } from '../ai/verifier.service.js';
import { verifyQuestion } from '../questions/verification-v2.service.js';
import { dedupeQuestionsV2 } from '../questions/dedupe-v2.js';
import { runReleaseLoop, computeReleaseMetrics } from './release-controller.service.js';

/** Preserve quota exhaustion as a job-level pause signal, never a per-file failure. */
export function rethrowQuotaExhaustion(error) {
  if (error instanceof AllKeysExhaustedError || error?.code === 'AI_KEYS_EXHAUSTED') throw error;
}

const STEP_COUNT = 13;
function absoluteFilePath(row) { return path.resolve(process.cwd(), row.relative_path); }
async function ensureExecutionRunning(executionId) {
  const row = await dbGet('SELECT status FROM executions WHERE id=?', [executionId]);
  if (!row) throw new Error('EXECUTION_NOT_FOUND');
  if (['cancelled','failed'].includes(row.status)) { const error = new Error('EXECUTION_CANCELLED'); error.code = 'EXECUTION_CANCELLED'; throw error; }
}
async function runStep(executionId, order, service, action, fn) {
  await ensureExecutionRunning(executionId);
  const stepId = await createStep(executionId, order, service, action);
  await updateStep(stepId, 'running');
  const started = Date.now();
  await updateExecutionProgress(executionId, Math.max(1, Math.min(97, Math.round(((order - 1) / STEP_COUNT) * 95) + 1)));
  try {
    const result = await fn();
    await updateStep(stepId, 'completed', { durationMs: Date.now() - started, ...(result?.metadata ?? {}) });
    await updateExecutionProgress(executionId, Math.max(1, Math.min(97, Math.round((order / STEP_COUNT) * 95))));
    return result;
  } catch (error) { await updateStep(stepId, 'failed', {}, error.message); throw error; }
}
async function persistCandidates(executionId, file, passNumber, batchKey, items) {
  await dbTransaction(async tx => {
    for (const q of items) await tx.run(`INSERT INTO question_candidates (id,execution_id,file_id,pass_number,batch_key,external_number,page_start,page_end,question_text,options_json,answer,needs_diagram_hint,issues_json,confidence,source_model)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE NOT EXISTS (
        SELECT 1 FROM question_candidates WHERE execution_id=? AND file_id=? AND pass_number=? AND batch_key=? AND question_text=?
      )`,[internalId('cand'),executionId,file.id,passNumber,batchKey,q.external_number,q.page_start,q.page_end,q.question_text,json(q.options),q.answer,q.needs_diagram_hint?1:0,json(q.issues),q.confidence,env.MOCK_EXTERNAL_SERVICES?'mock':env.GEMINI_MODEL||null,executionId,file.id,passNumber,batchKey,q.question_text]);
  });
}
function extractionBatches(pages) {
  const textPages=pages.filter(page=>String(page.text??'').trim());
  const imagePages=pages.filter(page=>!String(page.text??'').trim()&&page.imagePath);
  const grouped=imagePages.reduce((groups,page)=>{const last=groups.at(-1);if(last&&last.length<2&&page.pageNumber===last.at(-1).pageNumber+1)last.push(page);else groups.push([page]);return groups;},[]);
  const textBatches=pageBatches(textPages).flatMap(batch=>{const chunks=[];for(let i=0;i<batch.length;i+=8)chunks.push(batch.slice(i,i+8));return chunks;});
  return [...textBatches,...grouped];
}
async function markFileFailure(file,error,stage) {
  await dbRun(`UPDATE uploaded_files SET extraction_status='failed',extraction_error=? WHERE id=?`, [`${stage}: ${String(error?.message??error).slice(0,1500)}`,file.id]);
}
async function renderAndPersistPageImages(file,extracted) {
  const outputDir=path.resolve(process.cwd(),'storage/page-renders',file.id);
  const pages=await renderPdfPagesToImages({pdfPath:file.absolute_path,outputDir,startPage:1,pageCount:extracted.pageCount,dpi:env.PDF_RENDER_DPI});
  await dbTransaction(async tx=>{
    for(const page of pages){
      const source=extracted.pages.find(item=>item.pageNumber===page.pageNumber);const imageOnly=!String(source?.text??'').trim();
      await tx.run('UPDATE pdf_pages SET image_path=?,render_dpi=?,page_type=?,vision_status=? WHERE file_id=? AND page_number=?',[page.imagePath,page.renderDpi,imageOnly?'image_only':'text_and_image',imageOnly?'pending':'not_required',file.id,page.pageNumber]);
      if(source){source.imagePath=page.imagePath;source.pageType=imageOnly?'image_only':'text_and_image';}
    }
  });
}
async function recordEvent(executionId,type,payload){await dbRun('INSERT INTO execution_events (execution_id,event_type,payload_json) VALUES (?,?,?)',[executionId,type,json(payload)]);}

async function processPdfQuestionsExecutionInternal({executionId}){
  await updateExecutionStatus(executionId,'running',{progress:1});
  const execution=await dbGet('SELECT * FROM executions WHERE id=?',[executionId]);
  if(!execution)throw new Error('EXECUTION_NOT_FOUND');
  const files=await dbAll('SELECT * FROM uploaded_files WHERE user_id=? AND execution_id=? ORDER BY created_at ASC, id ASC',[execution.user_id,executionId]);
  const pdfFiles=files.filter(file=>file.kind==='pdf');
  if(!pdfFiles.length)throw new Error('PDF_FILES_REQUIRED');
  if(pdfFiles.length>env.MAX_PDF_COUNT)throw new Error(`MAX_PDF_COUNT_EXCEEDED:${env.MAX_PDF_COUNT}`);
  await runStep(executionId,1,'pdf','batch_intake',async()=>({metadata:{pdfCount:pdfFiles.length,maxPdfCount:env.MAX_PDF_COUNT}}));

  const validFiles=[];
  await runStep(executionId,2,'pdf','per_pdf_validation',async()=>{
    const batch=await processPdfBatchIsolated(pdfFiles,async row=>{await validatePdfInput({...row,absolute_path:absoluteFilePath(row)});return {...row,absolute_path:absoluteFilePath(row)};},async(row,error)=>{
      await markFileFailure(row,error,'validation');await recordEvent(executionId,'pdf.file_failed',{fileId:row.id,name:row.original_name,error:error.message,stage:'validation'});
    });
    validFiles.push(...batch.succeeded.map(item=>item.value));
    return {metadata:{validated:batch.succeeded.length,failed:batch.failed.length,failures:batch.failed.map(item=>({fileId:item.file.id,name:item.file.original_name,error:item.error.message}))}};
  });

  const allByFile=[];
  await runStep(executionId,3,'pdf','render_and_extract_per_pdf',async()=>{
    const batch=await processPdfBatchIsolated(validFiles,async row=>{
      const extracted=await extractAndPersistFile({executionId,file:row});
      try{await renderAndPersistPageImages(row,extracted);}
      catch(error){await dbRun(`UPDATE uploaded_files SET extraction_status=CASE WHEN extraction_status='extracted' THEN 'partial' ELSE extraction_status END,extraction_error=COALESCE(extraction_error,'') || ? WHERE id=?`,[` Page image rendering unavailable: ${error.message}`,row.id]);assertOcrImagesAvailable({pages:extracted.pages,pageCount:extracted.pageCount,renderError:error});}
      return extracted;
    },async(row,error)=>{await markFileFailure(row,error,'extraction');await recordEvent(executionId,'pdf.file_failed',{fileId:row.id,name:row.original_name,error:error.message,stage:'extraction'});});
    allByFile.push(...batch.succeeded.map(item=>({file:item.file,...item.value})));
    const pageCount=batch.succeeded.reduce((sum,item)=>sum+item.value.pageCount,0);
    if(!allByFile.length)throw new Error('ALL_PDF_FILES_FAILED_VALIDATION_OR_EXTRACTION');
    return {metadata:{successfulFiles:batch.succeeded.length,failedFiles:batch.failed.length,pages:pageCount,failures:batch.failed.map(item=>({fileId:item.file.id,name:item.file.original_name,error:item.error.message}))}};
  });

  const batchState=[];const aggregate={pass1:[],pass2:[],canonical:[]};
  const model=env.MOCK_EXTERNAL_SERVICES?'mock':(env.GEMINI_MODEL||env.GEMINI_MODEL_CHAIN[0]||'gemini-default');
  const pace=async(modelName=model)=>{if(!execution.slow_mode||env.MOCK_EXTERNAL_SERVICES)return;const quota=getAiQuotaSnapshot(modelName);if(!quota.healthyKeys)return;const perMinute=quota.healthyKeys*quota.requestsPerMinutePerKey;await new Promise(resolve=>setTimeout(resolve,Math.ceil(60000/perMinute)));};
  const runPassUnit=async({state,pages,index,passNumber})=>{
    const promptVersion=passNumber===1?'pdf-extraction-v1':'pdf-verification-v1';
    const imageBatch=pages.every(page=>Boolean(page.imagePath));
    const unitModel=passNumber===1&&imageBatch?(env.GEMINI_VISION_MODEL||model):(passNumber===2&&imageBatch&&env.SECONDARY_VERIFIER_PROVIDER==='openai'?env.OPENAI_VISION_MODEL:model);
    const contentHash=await computePageBatchHash(pages,{promptVersion,model:unitModel});
    const stage=passNumber===1?'pass_1':'pass_2';
    const cacheKey=await computePageBatchHash(pages,{promptVersion:promptVersion+'|'+stage,model:unitModel});
    const output=await runIdempotentUnit({executionId,fileId:state.file.id,pageBatchKey:`batch-${index+1}-${contentHash.slice(0,16)}`,stage,promptVersion,model:unitModel,cacheKey,
      execute:async()=>{await pace(unitModel);const parsed=await extractPass(pages,passNumber,state.file.original_name);return {raw:parsed,parsed};},
      persist:async parsed=>await persistCandidates(executionId,state.file,passNumber,`batch-${index+1}`,parsed)});
    return output.parsed;
  };
  const isolateAiFailure=async(state,stage,error)=>{
    rethrowQuotaExhaustion(error);
    state.failed=true;await markFileFailure(state.file,error,stage);
    await recordEvent(executionId,'pdf.file_failed',{fileId:state.file.id,name:state.file.original_name,error:error.message,stage});
  };
  await runStep(executionId,4,'ai','pass_1_gemini_extraction',async()=>{
    for(const item of allByFile){
      const state={file:item.file,batches:extractionBatches(item.pages),pass1:[],pass2:[],canonical:[],v2:null,failed:false};
      batchState.push(state);
      try{
      const v2Prompt='pdf-extraction-v2-stage-a-to-d-v1';
      const v2Model=env.MOCK_EXTERNAL_SERVICES?'mock':(env.GEMINI_VISION_MODEL||model);
      const v2Hash=await computePageBatchHash(item.pages,{promptVersion:v2Prompt,model:v2Model});
      const v2Unit=await runIdempotentUnit({executionId,fileId:item.file.id,pageBatchKey:'v2-all-pages',stage:'extraction_v2',promptVersion:v2Prompt,model:v2Model,cacheKey:v2Hash,
        execute:async()=>{const parsed=await runExtractionV2({pages:item.pages,fileName:item.file.original_name,model:v2Model,reextract:async({page,dpi:retryDpi})=>{
          const retryDir=path.resolve(process.cwd(),'storage/page-renders',item.file.id,'reconcile');
          const rendered=await renderPdfPagesToImages({pdfPath:item.file.absolute_path,outputDir:retryDir,startPage:page.pageNumber,pageCount:1,dpi:Math.max(300,retryDpi)});
          const retryPage={...page,imagePath:rendered[0].imagePath};
          const retry=await runExtractionV2({pages:[retryPage],fileName:item.file.original_name,model:v2Model,dpi:Math.max(300,retryDpi),reextract:async()=>null});
          return {questions:retry.questions};
        }});return {raw:parsed,parsed};}});
      state.v2=v2Unit.parsed;
      await dbTransaction(async tx=>{for(const page of state.v2.classifications??[])await tx.run('UPDATE pdf_pages SET page_class=? WHERE file_id=? AND page_number=?',[page.page_class,item.file.id,page.pageNumber]);});
      for(let i=0;i<state.batches.length;i++){
        const pass1=await runPassUnit({state,pages:state.batches[i],index:i,passNumber:1});state.pass1.push(pass1);aggregate.pass1.push(...pass1);
      }}catch(error){await isolateAiFailure(state,'gemini_pass_1',error);}
    }
    return {metadata:{candidateCount:aggregate.pass1.length,batches:batchState.reduce((n,state)=>n+state.batches.length,0),failedFiles:batchState.filter(state=>state.failed).length}};
  });
  await runStep(executionId,5,'ai','pass_2_independent_verification',async()=>{
    for(const state of batchState){if(state.failed)continue;try{
      for(let i=0;i<state.batches.length;i++){
        const pass2=await runPassUnit({state,pages:state.batches[i],index:i,passNumber:2});state.pass2.push(pass2);aggregate.pass2.push(...pass2);
        if(state.batches[i].every(page=>page.imagePath))await dbRun(`UPDATE pdf_pages SET vision_status='verified' WHERE file_id=? AND page_number IN (${state.batches[i].map(()=>'?').join(',')})`,[state.file.id,...state.batches[i].map(page=>page.pageNumber)]);
      }
    }catch(error){await isolateAiFailure(state,'independent_verification',error);}}
    return {metadata:{candidateCount:aggregate.pass2.length,failedFiles:batchState.filter(state=>state.failed).length}};
  });
  await runStep(executionId,6,'ai','reconciliation_and_persistence',async()=>{
    for(const state of batchState){if(state.failed)continue;try{
      for(let i=0;i<state.batches.length;i++){
        const pages=state.batches[i],promptVersion='pdf-reconciliation-v1';
        const contentHash=await computePageBatchHash(pages,{promptVersion,model});
        const cacheKey=await computePageBatchHash(pages,{promptVersion:promptVersion+'|reconciliation',model});
        const unit=await runIdempotentUnit({executionId,fileId:state.file.id,pageBatchKey:`batch-${i+1}-${contentHash.slice(0,16)}`,stage:'reconciliation',promptVersion,model,cacheKey,
          execute:async()=>{await pace();const parsed=await reconcileChunk(pages,state.pass1[i]??[],state.pass2[i]??[],state.file.original_name);return {raw:parsed,parsed};}});
        const reconciliation=unit.parsed;
        const canonical=reconciliation.questions.map(q=>({...q,fileId:state.file.id,fileName:state.file.original_name,batchKey:`batch-${i+1}`,reconciliation:reconciliation.decisions}));
        state.canonical.push(canonical);aggregate.canonical.push(...canonical);
        await recordEvent(executionId,'pdf.reconciliation_batch',{fileId:state.file.id,batch:i+1,pass1Count:state.pass1[i]?.length??0,pass2Count:state.pass2[i]?.length??0,canonicalCount:canonical.length,decisions:reconciliation.decisions});
      }
    }catch(error){await isolateAiFailure(state,'reconciliation',error);}}
    if(!aggregate.canonical.length)throw new Error('NO_QUESTIONS_FOUND_IN_SUCCESSFUL_PDFS');
    const persisted=await persistCanonicalQuestions({executionId,questions:aggregate.canonical,topic:execution.topic,chapter:execution.chapter,requestedCount:execution.requested_count});
    
    for(const state of batchState){
      const variants=dedupeQuestionsV2(state.v2?.questions??[]);
      for(const q of variants){
      const pageStart=Math.min(...q.source.pages),pageEnd=Math.max(...q.source.pages);
      const match=await dbGet('SELECT id FROM questions WHERE execution_id=? AND source_file_id=? AND ((question_number IS NOT NULL AND question_number=?) OR (source_page_start<=? AND source_page_end>=?)) ORDER BY CASE WHEN question_number=? THEN 0 ELSE 1 END LIMIT 1',[executionId,state.file.id,q.external_number,pageStart,pageStart,q.external_number]);
      if(match)await dbRun(`UPDATE questions SET statement_latex=?,statement_plain=?,figure_refs_json=?,teacher_answer=?,teacher_solution_latex=?,solved_answer=?,answer_source=?,per_field_confidence_json=?,flags_json=?,reconstructed_stem=?,hinglish_original=?,english_translation=?,teacher_markings_json=?,variant_group_id=?,supersedes_question_id=? WHERE id=?`,[q.statement_latex,q.statement_plain,json(q.figure_refs),q.teacher_answer,q.teacher_solution_latex,q.solved_answer,q.answer_source,json(q.per_field_confidence),json(q.flags),q.reconstructed_stem,q.hinglish_original,q.english_translation,json(q.teacher_markings),q.variant_group_id,q.supersedes_question_id,match.id]);
    }
      for(const issue of state.v2?.unresolved??[]){
        await recordEvent(executionId,'pdf.extraction_v2_census_mismatch',{fileId:state.file.id,...issue});
        const row=await dbGet('SELECT id,flags_json FROM questions WHERE execution_id=? AND source_file_id=? AND source_page_start<=? AND source_page_end>=? LIMIT 1',[executionId,state.file.id,issue.page,issue.page]);
        if(row){const flags=safeJsonParse(row.flags_json,[]);flags.push('census_mismatch:'+issue.type);await dbRun("UPDATE questions SET flags_json=?,status='needs_review',updated_at=CURRENT_TIMESTAMP WHERE id=?",[json([...new Set(flags)]),row.id]);}
      }
    }
    return {metadata:{canonicalCount:persisted.length,pass1Count:aggregate.pass1.length,pass2Count:aggregate.pass2.length,v2Questions:batchState.reduce((n,s)=>n+(s.v2?.questions?.length??0),0),censusMismatches:batchState.reduce((n,s)=>n+(s.v2?.unresolved?.length??0),0),failedFiles:batchState.filter(state=>state.failed).length}};
  });
  await runStep(executionId,7,'questions','duplicate_detection',async()=>{const pairs=await detectDuplicates(executionId);const duplicates=await persistDuplicateCandidates(executionId,pairs);return {metadata:{candidatePairs:pairs.length,duplicates:duplicates.length}};});
  await runStep(executionId,8,'questions','question_quality_audit_and_verification_v2',async()=>{
    const results=await qualityAudit(executionId);
    if(env.MOCK_EXTERNAL_SERVICES)return {metadata:{results,verificationV2:'skipped_mock_mode'}};
    const questions=await dbAll("SELECT * FROM questions WHERE execution_id=? AND status<>'rejected' ORDER BY created_at ASC, id ASC",[executionId]);
    let verified=0,needsReview=0,sourceErrors=0,weak=0;
    for(const question of questions){
      const page=await dbGet('SELECT image_path FROM pdf_pages WHERE file_id=? AND page_number=?',[question.source_file_id,question.source_page_start??question.source_page]);
      const prompt='Independently transcribe and solve this JEE question. Use only the stem and figure, never the teacher answer or teacher solution. Return JSON with blind_transcription, independent_answer, recomputed_expression, expected_unit, actual_unit, quantity_type. Use null when uncertain.\nQUESTION:\n'+(question.statement_plain??question.question_text);
      const responseSchema={type:'object',properties:{blind_transcription:{type:'string'},independent_answer:{type:['string','null']},recomputed_expression:{type:['string','null']},expected_unit:{type:['string','null']},actual_unit:{type:['string','null']},quantity_type:{type:['string','null']}},required:['blind_transcription','independent_answer','recomputed_expression','expected_unit','actual_unit','quantity_type']};
      let independent=null,level='weak';
      try{const second=await runSecondaryVerification({prompt,imagePaths:page?.image_path?[page.image_path]:[],responseSchema});independent=second.result;level=second.provider==='openai'?'strong':'weak';}
      catch(error){await recordEvent(executionId,'verification_v2_independent_check_failed',{questionId:question.id,error:error.message});}
      const result=verifyQuestion({primaryTranscription:question.statement_plain??question.question_text,blindTranscription:independent?.blind_transcription,independentSolve:independent?.independent_answer,recomputedAnswer:independent?.recomputed_expression,teacherAnswer:question.teacher_answer??question.answer??question.solved_answer,expectedUnit:independent?.expected_unit,actualUnit:independent?.actual_unit,quantityType:independent?.quantity_type,statementLatex:question.statement_latex??question.latex_text??'',optionsLatex:safeJsonParse(question.options_json,[]),teacherSolutionLatex:question.teacher_solution_latex??'',census:{complete:!String(question.flags_json??'').includes('census_mismatch')},requiresFigure:Boolean(question.needs_diagram),figureRefs:safeJsonParse(question.figure_refs_json,[]),diagramScore:question.diagram_approval_score??0},{independenceLevel:level});
      await dbRun("UPDATE questions SET verification_signals_json=?,verification_score=?,independence_level=?,source_error_note=?,status=?,answer=COALESCE(?,answer),solved_answer=COALESCE(?,solved_answer),updated_at=CURRENT_TIMESTAMP WHERE id=?",[json(result.signals),result.verificationScore,result.independenceLevel,result.sourceErrorNote,result.status,result.correctedAnswer,result.correctedAnswer,question.id]);
      if(result.status==='verified')verified++;else if(result.status==='source_error_suspected')sourceErrors++;else needsReview++;
      if(level==='weak')weak++;
      await recordEvent(executionId,'question.verification_v2',{questionId:question.id,...result});
    }
    return {metadata:{results,verificationV2:{total:questions.length,verified,needsReview,sourceErrors,weakIndependence:weak}}};
  });
  await runStep(executionId,9,'ai','diagram_detection_and_routing',async()=>{const results=await detectDiagrams(executionId);return {metadata:{results}};});
  await runStep(executionId,10,'image','diagram_generation_and_vision_gate',async()=>{
    const questions=await dbAll(`SELECT * FROM questions WHERE execution_id=? AND needs_diagram=1 AND status<>'rejected' ORDER BY created_at ASC, id ASC`,[executionId]);
    const generated=[];const unavailable=[];
    for(const question of questions){try{
      const sourcePage=await dbGet('SELECT image_path FROM pdf_pages WHERE file_id=? AND page_number=?',[question.source_file_id,question.source_page_start??question.source_page]);
      const result=await generateDiagram({executionId,question,diagramType:question.diagram_type||'other',reason:question.diagram_reason||'Diagram required by source question.',requiredLabels:safeJsonParse(question.required_labels_json,[]),sourceSlideImagePath:sourcePage?.image_path||null});
      generated.push({questionId:question.id,...result});
    }catch(error){unavailable.push({questionId:question.id,error:error.message});await dbRun("UPDATE questions SET status='needs_review',updated_at=CURRENT_TIMESTAMP WHERE id=?",[question.id]);}}
    return {metadata:{generated,unavailable,approvalThreshold:env.DIAGRAM_APPROVAL_THRESHOLD}};
  });
  let releaseResult=null;
  await runStep(executionId,11,'pdf','release_controller_rounds',async()=>{
    if(!env.ENABLE_PDF_COMPILATION)return {metadata:{enabled:false,skipped:true}};
    const loadQuestions=async()=>await dbAll('SELECT * FROM questions WHERE execution_id=? ORDER BY created_at ASC, id ASC',[executionId]);
    const independentCensusCount=batchState.reduce((count,state)=>count+(state.v2?.questions?.length??0),0);
    const census={expectedCount:independentCensusCount||aggregate.canonical.length};
    const initialQuestions=await loadQuestions();
    const quarantinedIds=initialQuestions.filter(q=>['needs_review','source_error_suspected'].includes(q.status)).map(q=>q.id);
    const sourceErrorNotes=initialQuestions.filter(q=>q.status==='source_error_suspected'&&q.source_error_note).map(q=>({questionId:q.id,note:q.source_error_note}));
    const modelsUsed=[...new Set([model,env.GEMINI_VISION_MODEL,env.SECONDARY_VERIFIER_PROVIDER].filter(Boolean))];
    releaseResult=await runReleaseLoop({
      executionId,questions:initialQuestions,census,quarantinedIds,sourceErrorNotes,
      independenceLevel:initialQuestions.some(q=>q.independence_level==='weak')?'mixed':'strong',
      modelsUsed,
      compileFn:async({draftWatermark,round,finalWatermarked})=>{
        const suffix=finalWatermarked?'release-final':'release-r'+round;
        const appendix=await compileUnifiedPdf({executionId,includeAnswerKey:false,questionStatuses:['needs_review','source_error_suspected'],includeFallbackDiagrams:true,draftWatermark:false,title:'Needs Review Appendix',artifactSuffix:'needs-review-r'+round});
        const answerKey=await compileUnifiedPdf({executionId,includeAnswerKey:true,answerKeyOnly:true,questionStatuses:['verified'],draftWatermark,title:'Verified Answer Key',artifactSuffix:'answer-key-'+round});
        const compileQuestions=initialQuestions.length ? initialQuestions : await loadQuestions();
        const verifiedCount=compileQuestions.filter(question=>question.status==='verified').length;
        const mainStatuses=verifiedCount>0?['verified']:['verified','needs_review'];
        const main=await compileUnifiedPdf({executionId,includeAnswerKey:false,questionStatuses:mainStatuses,includeFallbackDiagrams:verifiedCount===0,draftWatermark,artifactSuffix:suffix});
        return {...main,questions:await loadQuestions(),census,needsReviewPdfPath:appendix.pdfPath,answerKeyPath:answerKey.pdfPath};
      },
      auditFn:async({compiled:artifact})=>auditCompiledPdf({executionId,compiledPdfId:artifact.id}),
      repairFn:async({failingMetrics,questions:current,audit})=>{
        const actionable=new Set(failingMetrics.filter(metric=>['transcription_agreement','solution_agreement'].includes(metric)));
        if(!actionable.size)return {noOp:true,reason:'No targeted repair strategy is available for the remaining failed metrics.'};
        const targets=current.filter(q=>q.status!=='verified'||
          (actionable.has('transcription_agreement')&&Number(safeJsonParse(q.verification_signals_json,{}).s1??0)<env.RELEASE_THRESHOLD)||
          (actionable.has('solution_agreement')&&Number(safeJsonParse(q.verification_signals_json,{}).s2??0)<env.RELEASE_THRESHOLD)).slice(0,12);
        if(!targets.length)return {noOp:true,reason:'No eligible question units matched the failing verification metrics.'};
        for(const question of targets){
          const page=await dbGet('SELECT image_path FROM pdf_pages WHERE file_id=? AND page_number=?',[question.source_file_id,question.source_page_start??question.source_page]);
          if(!page?.image_path)continue;
          const prompt='Independently re-transcribe and solve this question from the source image only. Do not use the teacher answer or previous solution. Return JSON with blind_transcription, independent_answer, recomputed_expression, expected_unit, actual_unit, quantity_type. Use null when uncertain.\nQUESTION:\n'+(question.statement_plain??question.question_text);
          try{
            const independent=await runSecondaryVerification({prompt,imagePaths:[page.image_path]});
            const result=verifyQuestion({primaryTranscription:question.statement_plain??question.question_text,blindTranscription:independent.result?.blind_transcription,independentSolve:independent.result?.independent_answer,recomputedAnswer:independent.result?.recomputed_expression,teacherAnswer:question.teacher_answer??question.answer??question.solved_answer,expectedUnit:independent.result?.expected_unit,actualUnit:independent.result?.actual_unit,quantityType:independent.result?.quantity_type,statementLatex:question.statement_latex??question.latex_text??'',optionsLatex:safeJsonParse(question.options_json,[]),teacherSolutionLatex:question.teacher_solution_latex??'',census:{complete:!String(question.flags_json??'').includes('census_mismatch')},requiresFigure:Boolean(question.needs_diagram),figureRefs:safeJsonParse(question.figure_refs_json,[]),diagramScore:question.diagram_approval_score??0},{independenceLevel:independent.provider==='openai'?'strong':'weak'});
            await dbRun("UPDATE questions SET verification_signals_json=?,verification_score=?,independence_level=?,source_error_note=?,status=?,answer=COALESCE(?,answer),solved_answer=COALESCE(?,solved_answer),updated_at=CURRENT_TIMESTAMP WHERE id=?",[json(result.signals),result.verificationScore,result.independenceLevel,result.sourceErrorNote,result.status,result.correctedAnswer,result.correctedAnswer,question.id]);
          }catch(error){await recordEvent(executionId,'release.targeted_repair_failed',{questionId:question.id,error:error.message});}
        }
        const updated=await loadQuestions();
        return {questions:updated,modelsUsed:[env.SECONDARY_VERIFIER_PROVIDER],metrics:computeReleaseMetrics({questions:updated,census,audit,threshold:env.RELEASE_THRESHOLD})};
      }
    });
    return {metadata:{status:releaseResult.status,roundsRun:releaseResult.roundsRun,draftWatermark:releaseResult.draftWatermark,metrics:releaseResult.metrics,reportPath:releaseResult.reportPath,certificatePath:releaseResult.certificatePath}};
  });
  await runStep(executionId,12,'pdf','release_artifact_validation',async()=>{
    if(!releaseResult)return {metadata:{skipped:true,reason:'Release controller unavailable.'}};
    if(!releaseResult.compiled?.pdfPath)throw new Error('RELEASE_COMPILED_PDF_MISSING');
    return {metadata:{compiledPdfId:releaseResult.compiled.id,questionCount:releaseResult.compiled.questionCount,needsReviewPdfPath:releaseResult.needsReviewPdfPath,answerKeyPath:releaseResult.answerKeyPath}};
  });
  await runStep(executionId,13,'pdf','release_completion_gate',async()=>{
    const summary=await dbGet(`SELECT COUNT(*) AS total,COUNT(*) FILTER (WHERE status='needs_review') AS needs_review,COUNT(*) FILTER (WHERE status='source_error_suspected') AS source_errors,COUNT(*) FILTER (WHERE status='rejected') AS rejected FROM questions WHERE execution_id=?`,[executionId]);
    const fileFailureRow=await dbGet("SELECT COUNT(*) AS total FROM uploaded_files WHERE execution_id=? AND extraction_status IN ('failed','partial','ocr_required')",[executionId]);
    const fileFailures=Number(fileFailureRow.total);
    const released=releaseResult?.status==='released'&&Boolean(releaseResult.metrics?.passing)&&Number(summary.total)>0&&fileFailures===0;
    const status=released?'completed':'waiting_review';await updateExecutionStatus(executionId,status,{progress:100});
    await logExecution(executionId,'pdf','release_completion_gate','info',`Phase 7 release ${status}.`,{...summary,fileFailures,releaseStatus:releaseResult?.status??'unavailable',draftWatermark:releaseResult?.draftWatermark??true,gatePassed:released});
    return {metadata:{status,gatePassed:released,releaseStatus:releaseResult?.status??'unavailable',...summary,fileFailures}};
  });
  return await dbGet('SELECT * FROM executions WHERE id=?',[executionId]);
}


/** Persist quota pause independently of BullMQ's in-memory job state. */
export async function processPdfQuestionsExecution({ executionId }) {
  try {
    return await processPdfQuestionsExecutionInternal({ executionId });
  } catch (error) {
    if (error instanceof AllKeysExhaustedError || error?.code === 'AI_KEYS_EXHAUSTED') {
      await updateExecutionStatus(executionId, 'paused_quota', {
        resumeAt: error.resumeAt,
        errorCode: 'AI_KEYS_EXHAUSTED',
        errorMessage: 'All configured Gemini keys are cooling or quota-limited. The job will resume automatically.'
      });
    }
    throw error;
  }
}
