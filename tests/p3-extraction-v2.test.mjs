import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
process.env.AUTH_REQUIRED='false';process.env.NODE_ENV='test';process.env.DATABASE_URL=path.join(os.tmpdir(),'p3-v2-'+process.pid+'.sqlite');
process.env.SESSION_SECRET='test-session-secret-at-least-32-characters-long';process.env.ADMIN_EMAIL='test@example.com';process.env.MOCK_EXTERNAL_SERVICES='true';
const {box2dToPixels}=await import('../src/services/pdf/renderer.js');
const {buildSlidingWindows,buildQuestionUnits,reconcilePageCensus,classifyPageHeuristic}=await import('../src/services/pdf/extraction-v2.service.js');
const {dedupeQuestionsV2}=await import('../src/services/questions/dedupe-v2.js');
test('box2d normalized conversion and clamping',()=>{
 assert.deepEqual(box2dToPixels({box2d:[100,200,500,800],width:1000,height:500}),{x:200,y:50,width:600,height:200});
 assert.deepEqual(box2dToPixels({box2d:[-10,-20,1200,1400],width:100,height:80}),{x:0,y:0,width:100,height:80});
});
test('Stage A plus Stage B sliding window attaches continuation and solution-only pages',()=>{
 const pages=[{pageNumber:1,text:'Q1. Find x'},{pageNumber:2,text:'continued: assume x positive'},{pageNumber:3,text:'Solution: x = 4'}];
 const cs=pages.map(p=>({page_class:classifyPageHeuristic(p)}));assert.deepEqual(cs.map(x=>x.page_class),['QUESTION','CONTINUATION','SOLUTION_ONLY']);
 const units=buildQuestionUnits(buildSlidingWindows(pages,cs));assert.ok(units.some(u=>u.hasSolutionOnly&&u.pageNumbers.includes(1)&&u.pageNumbers.includes(3)));
});
test('Stage D census flags missed stem, numbering gap, incomplete MCQ and missing figure',()=>{
 const census={items:[{question_number:'1',first_eight_words:'Find speed of the car now',option_count:4,mentions_figure:false},{question_number:'3',first_eight_words:'As shown in figure find force',option_count:4,mentions_figure:true}]};
 const q=[{source:{pages:[1]},statement_plain:'Find speed of the car now',type:'single_mcq',options:['A','B','C','D'],figure_refs:[]},{source:{pages:[1]},statement_plain:'As shown in figure find force',type:'single_mcq',options:['A','B','C'],figure_refs:[]}];
 const result=reconcilePageCensus(census,q,1);assert.ok(result.issues.some(i=>i.type==='numbering_gap'));assert.ok(result.issues.some(i=>i.type==='option_count'));assert.ok(result.issues.some(i=>i.type==='missing_figure_ref'));
 const missed=reconcilePageCensus({items:[...census.items,{question_number:'4',first_eight_words:'Calculate missing resistance value',option_count:4,mentions_figure:false}]},q,1);assert.ok(missed.issues.some(i=>i.type==='missed_question'));
});
test('variant dedupe never merges differing physical condition or numeric expression',()=>{
 const r=dedupeQuestionsV2([{id:'a',statement_plain:'A block moves on rough surface length l',figure_refs:[]},{id:'b',statement_plain:'A block moves on rough surface length l + x',figure_refs:[]}]);
 assert.equal(r.length,2);assert.equal(r[0].variant_group_id,r[1].variant_group_id);assert.ok(r.every(q=>q.flags.includes('variant_detected')));
});

test('Stage C schema preserves teacher answer, solved fallback, Hinglish and reconstructed stems',async()=>{
 const {ExtractionV2QuestionSchema}=await import('../src/services/questions/schemas.js');
 const base={source:{pdf:'jee.pdf',pages:[2]},type:'subjective',statement_latex:'',statement_plain:'Question text',options:[],figure_refs:[],teacher_answer:'B',teacher_solution_latex:null,solved_answer:'B',answer_source:'teacher',per_field_confidence:{answer:.95},flags:[],reconstructed_stem:null,hinglish_original:'yeh kya hai',english_translation:'what is this',teacher_markings:[{type:'tick',target:'option B',text:null}]};
 const teacher=ExtractionV2QuestionSchema.parse(base);assert.equal(teacher.teacher_answer,'B');assert.equal(teacher.hinglish_original,'yeh kya hai');assert.equal(teacher.english_translation,'what is this');
 const solved=ExtractionV2QuestionSchema.parse({...base,teacher_answer:null,answer_source:'solved'});assert.equal(solved.answer_source,'solved');
 const reconstructed=ExtractionV2QuestionSchema.parse({...base,reconstructed_stem:'Reconstructed stem',flags:['reconstructed_stem']});assert.ok(reconstructed.flags.includes('reconstructed_stem'));
});
test('Stage D invokes targeted reconciliation callback on mismatch',async()=>{
 const {reconcileWithTargetedRetry}=await import('../src/services/pdf/extraction-v2.service.js');
 let calls=0;const result=await reconcileWithTargetedRetry({items:[{question_number:'1',first_eight_words:'Find force now',option_count:4,mentions_figure:false}]},[],1,async()=>{calls++;return {questions:[]};});
 assert.equal(calls,1);assert.equal(result.ok,false);
});
