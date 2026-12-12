import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';import path from 'node:path';import {mkdtempSync,rmSync} from 'node:fs';
const temp=mkdtempSync(path.join(os.tmpdir(),'p4-'));
process.env.AUTH_REQUIRED='false';process.env.NODE_ENV='test';process.env.DATABASE_URL=path.join(temp,'test.sqlite');process.env.SESSION_SECRET='p4-test-session-secret-at-least-32-characters';process.env.ADMIN_EMAIL='p4@example.test';process.env.ADMIN_PASSWORD='';process.env.MOCK_EXTERNAL_SERVICES='true';
const {compareExpressions,checkUnitSanity}=await import('../src/utils/math-eval.js');
const {validateLatexFragment}=await import('../src/utils/katex-check.js');
const {verifyQuestion,verificationWeights}=await import('../src/services/questions/verification-v2.service.js');
test('S1 hard fails sign, numeric and exponent changes',()=>{for(const [a,b] of [['-44','+44'],['value 12','value 13'],['4A^2','4A']]){const r=verifyQuestion({primaryTranscription:a,blindTranscription:b,independentSolve:'2',recomputedAnswer:'2',teacherAnswer:'2',census:{complete:true}});assert.equal(r.signals.s1,0);assert.ok(r.hardFailures.includes('numeric_mismatch'));}});
test('S2 catches p45 and p51d source errors and leaves unresolved disagreement for review',()=>{
 assert.equal(compareExpressions('-B^2/(4*A^2)','-B^2/(4*A)').equivalent,false);
 const p45=verifyQuestion({primaryTranscription:'x',blindTranscription:'x',independentSolve:'-B^2/(4*A)',recomputedAnswer:'-B^2/(4*A)',teacherAnswer:'-B^2/(4*A^2)',census:{complete:true}});
 assert.equal(p45.status,'source_error_suspected');assert.match(p45.sourceErrorNote,/-B\^2/);
 const p51=verifyQuestion({primaryTranscription:'4/2',blindTranscription:'4/2',independentSolve:'2',recomputedAnswer:'4/2',teacherAnswer:'4',census:{complete:true}});
 assert.equal(p51.status,'source_error_suspected');assert.ok(p51.sourceErrorNote);
 const unresolved=verifyQuestion({primaryTranscription:'x',blindTranscription:'x',independentSolve:'2',recomputedAnswer:'3',teacherAnswer:'4',census:{complete:true}});assert.equal(unresolved.status,'needs_review');
});
test('S3 flags dimensional mismatches',()=>{assert.equal(checkUnitSanity({expectedUnit:'m/s',actualUnit:'m/s^2'}).compatible,false);assert.equal(checkUnitSanity({expectedUnit:'J',actualUnit:'W'}).compatible,false);});
test('S4 validates and repairs LaTeX within two passes',()=>{assert.equal(validateLatexFragment('\\frac{1}{2}').valid,true);const repaired=validateLatexFragment('\\frac{1}{2');assert.equal(repaired.valid,true);assert.ok(repaired.repairs<=2);assert.equal(validateLatexFragment('\\notacommand{').valid,false);});
test('weights redistribute without a figure',()=>{const a=verificationWeights({requiresFigure:true}),b=verificationWeights({requiresFigure:false});assert.equal(a.s6,.15);assert.equal(b.s6,undefined);assert.ok(Math.abs(Object.values(b).reduce((x,y)=>x+y,0)-1)<1e-9);});
test('weak independence is capped unless deterministic recomputation passes',()=>{const a=verifyQuestion({primaryTranscription:'x',blindTranscription:'x',independentSolve:'2',recomputedAnswer:'3',teacherAnswer:'4',census:{complete:true}},{independenceLevel:'weak'});assert.ok(a.verificationScore<=.89);assert.equal(a.weakCapApplied,true);const b=verifyQuestion({primaryTranscription:'x',blindTranscription:'x',independentSolve:'2',recomputedAnswer:'2',teacherAnswer:'2',census:{complete:true}},{independenceLevel:'weak'});assert.equal(b.weakCapApplied,false);});

test('figure-requiring questions cannot verify without an approved diagram',()=>{
 const result=verifyQuestion({primaryTranscription:'x',blindTranscription:'x',independentSolve:'2',recomputedAnswer:'2',teacherAnswer:'2',census:{complete:true},requiresFigure:true,diagramScore:1,diagramApproved:false});
 assert.equal(result.verificationScore,1);
 assert.equal(result.status,'needs_review');
 assert.ok(result.hardFailures.includes('figure_diagram_unapproved'));
});
test.after(()=>rmSync(temp,{recursive:true,force:true}));
