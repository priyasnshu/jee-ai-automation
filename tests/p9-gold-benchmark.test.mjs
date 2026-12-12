import test from 'node:test';
import assert from 'node:assert/strict';
import {runGoldBenchmark} from '../src/services/pdf/benchmark.service.js';
import {processPdfBatchIsolated} from '../src/services/pdf/batch.js';
test('30-PDF batch isolates one corrupt PDF and completes 29 valid siblings',async()=>{
 const files=Array.from({length:30},(_,i)=>({id:'pdf-'+(i+1),corrupt:i===17})),failures=[];
 const result=await processPdfBatchIsolated(files,async file=>{if(file.corrupt)throw new Error('synthetic corrupt PDF');return {extracted:true};},async(file,error)=>failures.push({id:file.id,message:error.message}));
 assert.equal(result.succeeded.length,29);assert.equal(result.failed.length,1);assert.equal(result.failed[0].file.id,'pdf-18');assert.equal(failures.length,1);assert.ok(result.succeeded.every(x=>x.value.extracted));
});
test('synthetic gold fixture covers variants, stitching, provenance and source-error traps',()=>{
 const b=runGoldBenchmark();assert.equal(b.mode,'synthetic_gold_fixture');assert.equal(b.checks.teacher_tick_preserved,true);assert.equal(b.checks.variant_items_distinct,true);assert.equal(b.checks.variant_group_id,'rough-incline-l');
 assert.deepEqual(b.checks.multi_page_stitch_pages,[[6,9],[19,21],[26,27],[31,32]]);assert.deepEqual(b.checks.reconstructed_pages,[38,39,45,51]);
 assert.equal(b.checks.source_errors.p45.flag,true);assert.equal(b.checks.source_errors.p51d.flag,true);assert.deepEqual(b.checks.no_teacher_answer_pages,[30,52,53,54,55]);assert.deepEqual(b.checks.hinglish_pages,[29,49]);
 assert.equal(b.checks.weak_independence.reported_confidence,0.89);assert.equal(b.metrics.recall,1);assert.equal(b.metrics.precision,1);assert.equal(b.metrics.raw_latex_count,0);assert.ok(b.metrics.diagram_approval_rate>=0.9);assert.equal(b.passed,true);assert.equal(b.checks.copyrighted_pdf_included,false);
});
test('benchmark exposes numeric gates consumed by the P8 benchmark renderer',()=>{const b=runGoldBenchmark();for(const k of ['recall','precision','verified_rate','s1_transcription','s2_solution','clean_math','figure_approval','layout_clean']){assert.equal(typeof b.metrics[k],'number');assert.equal(typeof b.gates[k].pass,'boolean');assert.equal(typeof b.gates[k].threshold,'number');}});
