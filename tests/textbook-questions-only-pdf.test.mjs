import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildPrintableHtml, buildPureNodePdf } from '../src/services/pdf/pdf.pure.js';
import { collapseCrossLectureDuplicates, dedupeQuestionsV2 } from '../src/services/questions/dedupe-v2.js';
import { RouterRequestSchema } from '../src/validators/router.js';

test('printable HTML defaults to question-only A4 textbook layout', () => {
 const html=buildPrintableHtml({title:'Mechanics — Question Bank',items:[{id:'q1',diagram_id:'d1',question_text:'A block moves.',options:['(A) 1','B. 2','3','4'],solution_text:'LEAKED SOLUTION',status:'source_error_suspected',source_error_note:'LEAKED NOTE'}],svgByDiagramId:{d1:'<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="30"/></svg>'}});
 assert.match(html,/@page \{ size: A4; margin: 16mm 15mm 18mm 15mm;/);
 assert.match(html,/@bottom-left \{ content: none;/);
 assert.match(html,/counter\(page\).*counter\(pages\)/);
 assert.match(html,/Q1\./);
 assert.match(html,/class="q-row"/);
 assert.match(html,/class="q-fig"/);
 assert.match(html,/grid-template-columns:1fr 1fr/);
 assert.match(html,/QUESTION_MARKER:q1/);
 assert.doesNotMatch(html,/LEAKED SOLUTION|LEAKED NOTE|class="answer-key"|class="source-error-note"/);
 assert.match(html,/<strong>\(A\)<\/strong>/);
 assert.equal((html.match(/<strong>\(A\)<\/strong>/g)||[]).length,1);
});
test('bare LaTeX options render with KaTeX, prose latex is suppressed, and crop images stay in figures', () => {
 const html=buildPrintableHtml({
  items:[
   {id:'math-options',question_text:'Choose the correct expression.',options:['\\frac{g\\sqrt{3}}{r}','1/\\sqrt{3}']},
   {id:'prose-latex',question_text:'The object moves with constant acceleration through the entire interval.',latex_text:'The object moves with constant acceleration through the entire interval.'},
   {id:'image-diagram',question_text:'Refer to the figure.',diagram_id:'crop-1'}
  ],
  svgByDiagramId:{'crop-1':'<img src="data:image/png;base64,aGVsbG8=" alt="Question diagram" />'}
 });
 assert.match(html,/class="katex"/);
 const visibleHtml=html.replace(/<annotation[^>]*>[\\s\\S]*?<\\/annotation>/g,'');
 assert.doesNotMatch(visibleHtml,/\\frac|\\sqrt/);
 assert.equal((html.match(/class="latex-display"/g)||[]).length,0);
 assert.ok(html.includes('<figure class="q-fig"><img src="data:image/png;base64,aGVsbG8=" alt="Question diagram" /></figure>'));
});

test('answer key remains opt-in for HTML and enabled by default for pure-node PDF', () => {
 const item={id:'q2',question_text:'Question',answer:'42',solution_text:'Worked solution'};
 const html=buildPrintableHtml({items:[item],includeAnswerKey:true});
 assert.match(html,/class="answer-key"/);
 const pdf=buildPureNodePdf({items:[item]});
 assert.match(pdf.toString('ascii'),/ANSWER KEY & VERIFIED SOLUTIONS/);
 const questionOnly=buildPrintableHtml({items:[item]});
 assert.doesNotMatch(questionOnly,/Worked solution|class="answer-key"/);
});
test('cross-lecture exact duplicates collapse and unique subparts merge; legacy dedupe stays non-collapsing', () => {
 const questions=[
  {id:'a',source_file_id:'file-1',question_text:'Find the acceleration of a block.',subquestions:[{label:'a',question_text:'Find acceleration.'}]},
  {id:'b',source_file_id:'file-2',question_text:'Find the acceleration of a block.',subquestions:[{label:'b',question_text:'Find the force.'}]},
 ];
 const collapsed=collapseCrossLectureDuplicates(questions);
 assert.equal(collapsed.length,1);
 assert.equal(collapsed[0].id,'a');
 assert.deepEqual(collapsed[0].subquestions.map(x=>x.question_text),['Find acceleration.','Find the force.']);
 assert.equal(dedupeQuestionsV2(questions).length,2);
});
test('router accepts up to 30 files and defaults questionsOnly to true', () => {
 const base={instruction:'Extract questions',fileIds:Array.from({length:30},(_,i)=>String(i))};
 assert.equal(RouterRequestSchema.parse(base).questionsOnly,true);
 assert.throws(()=>RouterRequestSchema.parse({...base,fileIds:[...base.fileIds,'31']}));
 assert.equal(RouterRequestSchema.parse({...base,questionsOnly:false}).questionsOnly,false);
});
test('Step 3 UI exposes the default-checked questions-only toggle and payload field', async () => {
 const html=await readFile(new URL('../src/public/index.html',import.meta.url),'utf8');
 const app=await readFile(new URL('../src/public/js/app.js',import.meta.url),'utf8');
 assert.match(html,/<input id="pdfQuestionsOnly"[^>]*type="checkbox" checked/);
 assert.match(html,/Questions-only PDF \(No solutions\)/);
 assert.match(app,/questionsOnly:\$\('#pdfQuestionsOnly'\)\?\.checked!==false/);
});
