import { env } from '../../config/env.js';
import { compareExpressions, checkUnitSanity, extractNumericTokens } from '../../utils/math-eval.js';
import { validateLatexFields } from '../../utils/katex-check.js';
const DEFAULT={s1:.30,s2:.30,s4:.10,s5:.15,s6:.15};
const clamp=x=>Math.max(0,Math.min(1,Number.isFinite(Number(x))?Number(x):0));
function normalized(x){return String(x??'').toLowerCase().normalize('NFKC').replace(/\s+/g,' ').replace(/[^\p{L}\p{N}\+\-*/^=().,%]/gu,'').trim();}
function transcribe(a,b){
 if(!String(a??'').trim()||!String(b??'').trim())return {score:0,hardFailures:['transcription_missing'],numericMismatches:[]};
 const x=extractNumericTokens(a).map(v=>v.replace(/\s/g,'').toLowerCase()),y=extractNumericTokens(b).map(v=>v.replace(/\s/g,'').toLowerCase());
 const mismatch=x.length!==y.length||x.some((v,i)=>v!==y[i]);
 const na=normalized(a),nb=normalized(b),chars=[...new Set(na)];
 const similarity=na===nb?1:(na&&nb?chars.filter(c=>nb.includes(c)).length/Math.max(chars.length,new Set(nb).size):0);
 return {score:mismatch?0:clamp(similarity),hardFailures:mismatch?['numeric_mismatch']:[],numericMismatches:mismatch?[{primary:x,blind:y}]:[]};
}
function safeCompareExpressions(left,right){
 try{return compareExpressions(left,right);}
 catch{return {equivalent:null,method:'unavailable',reason:'unsupported_expression'};}
}
export function verificationWeights({requiresFigure=false,weights={}}={}){
 const w={...DEFAULT,...weights};
 if(!requiresFigure){const a={s1:w.s1,s2:w.s2,s4:w.s4,s5:w.s5},sum=Object.values(a).reduce((s,v)=>s+Math.max(0,Number(v)||0),0);return Object.fromEntries(Object.entries(a).map(([k,v])=>[k,sum?Math.max(0,Number(v)||0)/sum:0]));}
 const sum=Object.values(w).reduce((s,v)=>s+Math.max(0,Number(v)||0),0);return Object.fromEntries(Object.entries(w).map(([k,v])=>[k,sum?Math.max(0,Number(v)||0)/sum:0]));
}
export function verifyQuestion(input={},options={}){
 const hardFailures=[],s1=transcribe(input.primaryTranscription,input.blindTranscription);hardFailures.push(...s1.hardFailures);
 const deterministic=input.independentSolve&&input.recomputedAnswer?safeCompareExpressions(input.independentSolve,input.recomputedAnswer):{equivalent:false,method:'unavailable'};
 const teacherComparison=input.independentSolve&&input.teacherAnswer?safeCompareExpressions(input.independentSolve,input.teacherAnswer):{equivalent:null,method:'unavailable'};
 const sourceError=Boolean(deterministic.equivalent&&input.teacherAnswer&&teacherComparison.equivalent===false);
 const unit=checkUnitSanity({expectedUnit:input.expectedUnit,actualUnit:input.actualUnit,quantityType:input.quantityType});
 if(unit.compatible===false)hardFailures.push('unit_mismatch');
 const latex=validateLatexFields({statement_latex:input.statementLatex,options:input.optionsLatex||[],teacher_solution_latex:input.teacherSolutionLatex});if(!latex.valid)hardFailures.push('invalid_latex');
 const census=input.census||{},s5=clamp(census.total?(census.matched??0)/census.total:(census.complete===true?1:.5));
 const figure=Boolean(input.requiresFigure||(input.figureRefs||[]).length),s6=figure?clamp(input.diagramScore??0):null;
 if(figure&&input.diagramApproved!==true)hardFailures.push('figure_diagram_unapproved');
 const signals={s1:s1.score,s2:deterministic.equivalent?1:(teacherComparison.equivalent===true?.85:(input.independentSolve?.25:0)),s3:unit.compatible===null?null:(unit.compatible?1:0),s4:latex.score,s5,s6};
 const weights=verificationWeights({requiresFigure:figure,weights:options.weights||env.VERIFICATION_WEIGHTS||{}});
 const keys=figure?['s1','s2','s4','s5','s6']:['s1','s2','s4','s5'];
 let score=keys.reduce((sum,key)=>sum+(signals[key]??0)*(weights[key]??0),0);
 const independenceLevel=options.independenceLevel||input.independenceLevel||'strong',weakCapApplied=independenceLevel==='weak'&&!deterministic.equivalent;
 if(weakCapApplied)score=Math.min(score,.89);
 const threshold=options.threshold??env.VERIFICATION_THRESHOLD??.9;
 let status=hardFailures.length?'needs_review':(sourceError?'source_error_suspected':(!deterministic.equivalent||score<threshold?'needs_review':'verified'));
 const sourceErrorNote=sourceError?'Source/teacher answer: "'+input.teacherAnswer+'". Independent solve and deterministic recomputation agree on "'+input.independentSolve+'".':null;
 return {status,verificationScore:clamp(score),signals,weights,hardFailures:[...new Set(hardFailures)],independenceLevel,weakCapApplied,deterministic,teacherComparison,unit,latex,correctedAnswer:sourceError?String(input.independentSolve):null,sourceErrorNote,threshold};
}
export function applyVerificationResult(db,id,result){
 db.prepare("UPDATE questions SET verification_signals_json=?,verification_score=?,independence_level=?,source_error_note=?,status=?,answer=COALESCE(?,answer),solved_answer=COALESCE(?,solved_answer),updated_at=CURRENT_TIMESTAMP WHERE id=?")
 .run(JSON.stringify(result.signals),result.verificationScore,result.independenceLevel,result.sourceErrorNote,result.status,result.correctedAnswer,result.correctedAnswer,id);return result;
}
