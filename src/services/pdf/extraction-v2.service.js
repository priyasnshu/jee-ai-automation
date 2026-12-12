import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../config/env.js';
import { geminiStructuredJson, geminiVisionStructuredJson } from '../ai/gemini.service.js';
import { ExtractionV2QuestionSchema } from '../questions/schemas.js';

const loadPrompt=name=>fs.readFile(path.resolve(process.cwd(),'src/prompts',name),'utf8');
const textOf=p=>String(p.text??p.text_content??'').trim();
const firstWords=s=>String(s??'').replace(/\s+/g,' ').trim().split(' ').slice(0,8).join(' ');
const classes=['TITLE','TOPIC_LIST','THEORY','QUESTION','SOLUTION_ONLY','CONTINUATION','BLANK','END'];
export function classifyPageHeuristic(page){
 const t=textOf(page);if(!t)return 'BLANK';
 if(/end of (the )?paper/i.test(t))return 'END';
 if(/\b(solution|answer key|soln\.)\b/i.test(t)&&!/(?:Q(?:uestion)?\.?\s*)?\d+[.)-]/i.test(t))return 'SOLUTION_ONLY';
 if(/(?:^|\s)(?:Q(?:uestion)?\.?\s*)?\d{1,3}[.)-]\s+/i.test(t))return 'QUESTION';
 if(/\b(continued|contd\.|continued on next page)\b/i.test(t))return 'CONTINUATION';
 if(t.length<120&&/\b(chapter|physics|chemistry|mathematics|jee)\b/i.test(t))return 'TITLE';
 return 'THEORY';
}
export function buildSlidingWindows(pages,classifications,radius=1){
 if(!Array.isArray(pages)||!Array.isArray(classifications)||pages.length!==classifications.length)throw new TypeError('pages and classifications must align');
 return pages.map((page,i)=>({centerPage:page.pageNumber,pages:pages.slice(Math.max(0,i-radius),Math.min(pages.length,i+radius+1)),classes:classifications.slice(Math.max(0,i-radius),Math.min(pages.length,i+radius+1))}));
}
export function buildQuestionUnits(windows){
 const out=[],seen=new Set();
 for(const w of windows){const c=w.pages.findIndex(p=>p.pageNumber===w.centerPage);const kind=w.classes[c]?.page_class??w.classes[c];
  if(!['QUESTION','CONTINUATION','SOLUTION_ONLY'].includes(kind))continue;
  const pages=w.pages.filter((p,i)=>['QUESTION','CONTINUATION','SOLUTION_ONLY'].includes(w.classes[i]?.page_class??w.classes[i]));
  const key=pages.map(p=>p.pageNumber).join(',');if(seen.has(key))continue;seen.add(key);
  out.push({pages,pageNumbers:pages.map(p=>p.pageNumber),hasSolutionOnly:w.classes.some(x=>(x?.page_class??x)==='SOLUTION_ONLY')});
 }return out;
}
export async function reconcileWithTargetedRetry(census,questions,pageNumber,reextract=async()=>null,context={}){
 const found=census?.items??[],extracted=(questions??[]).filter(q=>(q.source?.pages??[]).includes(pageNumber)),issues=[];
 const stems=extracted.map(q=>firstWords(q.statement_plain));
 for(const item of found)if(!stems.some(s=>s===firstWords(item.first_eight_words)||s.includes(firstWords(item.first_eight_words))))issues.push({type:'missed_question',page:pageNumber,stem:item.first_eight_words});
 for(const q of extracted){
  if(q.type==='single_mcq'&&q.options.length!==4)issues.push({type:'option_count',page:pageNumber,expected:4,actual:q.options.length,stem:firstWords(q.statement_plain)});
  if(/as shown in (the )?figure/i.test(q.statement_plain)&&!q.figure_refs.some(f=>f.page===pageNumber))issues.push({type:'missing_figure_ref',page:pageNumber,stem:firstWords(q.statement_plain)});
 }
 const nums=found.map(x=>Number(x.question_number)).filter(Number.isFinite).sort((a,b)=>a-b);
 for(let i=1;i<nums.length;i++)if(nums[i]>nums[i-1]+1)issues.push({type:'numbering_gap',page:pageNumber,after:nums[i-1],before:nums[i]});
 return {ok:issues.length===0,issues,censusCount:found.length,extractedCount:extracted.length};
}
export function reconcilePageCensus(census,questions,pageNumber){
 const found=census?.items??[],extracted=(questions??[]).filter(q=>(q.source?.pages??[]).includes(pageNumber)),issues=[];
 const stems=extracted.map(q=>firstWords(q.statement_plain));
 for(const item of found)if(!stems.some(s=>s===firstWords(item.first_eight_words)||s.includes(firstWords(item.first_eight_words))))issues.push({type:'missed_question',page:pageNumber,stem:item.first_eight_words});
 for(const q of extracted){if(q.type==='single_mcq'&&q.options.length!==4)issues.push({type:'option_count',page:pageNumber,expected:4,actual:q.options.length,stem:firstWords(q.statement_plain)});if(/as shown in (the )?figure/i.test(q.statement_plain)&&!q.figure_refs.some(f=>f.page===pageNumber))issues.push({type:'missing_figure_ref',page:pageNumber,stem:firstWords(q.statement_plain)});}
 const nums=found.map(x=>Number(x.question_number)).filter(Number.isFinite).sort((a,b)=>a-b);for(let i=1;i<nums.length;i++)if(nums[i]>nums[i-1]+1)issues.push({type:'numbering_gap',page:pageNumber,after:nums[i-1],before:nums[i]});
 return {ok:issues.length===0,issues,censusCount:found.length,extractedCount:extracted.length};
}

function mockCensus(page){
 const t=textOf(page),items=[];const re=/(?:^|\s)(?:Q(?:uestion)?\.?\s*)?(\d{1,3})[.)-]\s*([^\n]{3,300})/gim;
 for(const m of t.matchAll(re)){const s=m[2].trim();items.push({question_number:m[1],first_eight_words:firstWords(s),option_count:(s.match(/\b[A-D][.)]/g)||[]).length,mentions_figure:/as shown in (the )?figure/i.test(s)});}
 return {items,notes:'Independent deterministic mock census'};
}
async function ask(page,prompt,responseSchema,model){
 if(page.imagePath)return geminiVisionStructuredJson({prompt,imagePaths:[page.imagePath],responseSchema,model});
 return geminiStructuredJson({prompt,responseSchema,model});
}
export async function runExtractionV2({pages,fileName='source.pdf',model=env.GEMINI_VISION_MODEL||env.GEMINI_MODEL,reextract=async()=>null,dpi=env.PDF_RENDER_DPI}){
 if(!Array.isArray(pages)||!pages.length)throw new TypeError('pages must be non-empty');
 const classifications=[];
 for(const page of pages){
  let r;
  if(env.MOCK_EXTERNAL_SERVICES)r={page_class:classifyPageHeuristic(page),confidence:.8,question_numbers:[],notes:'mock'};
  else{const p=await loadPrompt('page-classifier.txt'),schema={type:'object',properties:{page_class:{type:'string',enum:classes},confidence:{type:'number'},question_numbers:{type:'array',items:{type:'string'}},notes:{type:'string'}},required:['page_class','confidence','question_numbers','notes']};r=await ask(page,p+'\nPAGE '+page.pageNumber+'\n'+textOf(page),schema,model);}
  if(!classes.includes(r.page_class))throw new Error('V2_PAGE_CLASSIFICATION_INVALID');
  classifications.push({...r,pageNumber:page.pageNumber});
 }
 const windows=buildSlidingWindows(pages,classifications),units=buildQuestionUnits(windows);
 let questions=[];
 if(!env.MOCK_EXTERNAL_SERVICES&&units.length){
  const p=await loadPrompt('vision-extraction-v2.txt');
  const schema={type:'object',properties:{questions:{type:'array',items:{type:'object',properties:{
   id:{type:['string','null']},source:{type:'object',properties:{pdf:{type:'string'},pages:{type:'array',items:{type:'integer'}}},required:['pdf','pages']},
   subject:{type:'string',enum:['physics','chemistry','mathematics','other']},chapter:{type:['string','null']},topic:{type:['string','null']},
   type:{type:'string',enum:['single_mcq','multi_mcq','integer','numerical','subjective']},statement_latex:{type:'string'},statement_plain:{type:'string'},options:{type:'array',items:{type:'string'}},
   figure_refs:{type:'array',items:{type:'object',properties:{label:{type:['string','null']},page:{type:'integer'},box_2d:{type:'array',items:{type:'number'},minItems:4,maxItems:4},description:{type:'string'}},required:['page','box_2d','description']}},
   teacher_answer:{type:['string','null']},teacher_solution_latex:{type:['string','null']},solved_answer:{type:['string','null']},answer_source:{type:['string','null'],enum:['teacher','solved',null]},
   per_field_confidence:{type:'object',additionalProperties:{type:'number'}},flags:{type:'array',items:{type:'string'}},reconstructed_stem:{type:['string','null']},
   hinglish_original:{type:['string','null']},english_translation:{type:['string','null']},external_number:{type:['string','null']},
   teacher_markings:{type:'array',items:{type:'object',properties:{type:{type:'string',enum:['tick','circle','correction','strike_through','other']},target:{type:'string'},text:{type:['string','null']}},required:['type','target','text']}}
  },required:['source','type','statement_latex','statement_plain','options','figure_refs','teacher_answer','teacher_solution_latex','solved_answer','answer_source','per_field_confidence','flags','reconstructed_stem','hinglish_original','english_translation','teacher_markings']}}},required:['questions']};
  for(const unit of units){const src=unit.pages.map(p=>'PAGE '+p.pageNumber+'\n'+textOf(p)).join('\n');const imgs=unit.pages.filter(p=>p.imagePath).map(p=>p.imagePath);
   const r=imgs.length===unit.pages.length?await geminiVisionStructuredJson({prompt:p+'\nFILE '+fileName+'\n'+src,imagePaths:imgs.slice(0,8),responseSchema:schema,model}):await geminiStructuredJson({prompt:p+'\nFILE '+fileName+'\n'+src,responseSchema:schema,model});
   if(!Array.isArray(r.questions))throw new Error('V2_EXTRACTION_SCHEMA_INVALID');
   for(const item of r.questions){const parsed=ExtractionV2QuestionSchema.safeParse(item);if(!parsed.success)throw new Error('V2_EXTRACTION_SCHEMA_INVALID: '+parsed.error.issues.map(x=>x.path.join('.')).join(', '));questions.push(parsed.data);}
  }
 }else if(env.MOCK_EXTERNAL_SERVICES){for(const page of pages){const m=textOf(page).match(/(?:Q(?:uestion)?\.?\s*)?(\d{1,3})[.)-]\s*([\s\S]{3,300})/i);if(m)questions.push({id:null,source:{pdf:fileName,pages:[page.pageNumber]},subject:'other',chapter:null,topic:null,type:'subjective',statement_latex:'',statement_plain:m[2],options:[],figure_refs:[],teacher_answer:null,teacher_solution_latex:null,solved_answer:null,answer_source:null,per_field_confidence:{},flags:['mock_extraction'],reconstructed_stem:null,hinglish_original:null,english_translation:null,external_number:m[1],teacher_markings:[]});}}
 const censuses=[],unresolved=[];
 for(const page of pages){let census;
  if(env.MOCK_EXTERNAL_SERVICES)census=mockCensus(page);
  else{const p=await loadPrompt('page-census.txt'),schema={type:'object',properties:{items:{type:'array',items:{type:'object',properties:{question_number:{type:['string','null']},first_eight_words:{type:'string'},option_count:{type:'integer'},mentions_figure:{type:'boolean'}},required:['question_number','first_eight_words','option_count','mentions_figure']}},notes:{type:'string'}},required:['items','notes']};census=await ask(page,p+'\nPAGE '+page.pageNumber+'\n'+textOf(page),schema,model);}
  if(!Array.isArray(census.items))throw new Error('V2_CENSUS_SCHEMA_INVALID');
  let audit=reconcilePageCensus(census,questions,page.pageNumber);
  if(!audit.ok){const retry=await reextract({page,dpi:Math.max(300,dpi),issues:audit.issues,model});if(retry?.questions){questions=questions.filter(q=>!(q.source?.pages??[]).includes(page.pageNumber));questions.push(...retry.questions);}audit=reconcilePageCensus(census,questions,page.pageNumber);}
  if(!audit.ok)unresolved.push(...audit.issues);censuses.push({pageNumber:page.pageNumber,...audit});
 }
 return {classifications,windows:windows.map(w=>({centerPage:w.centerPage,pages:w.pages.map(p=>p.pageNumber)})),units:units.map(u=>u.pageNumbers),questions,censuses,unresolved};
}
