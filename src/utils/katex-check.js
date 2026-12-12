import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let katex;
function getKatex() {
  if (!katex) katex = require('katex');
  return katex;
}
function fragments(value){
 const text=String(value??''),out=[],patterns=[/\$\$([\s\S]*?)\$\$/g,/\\\[([\s\S]*?)\\\]/g,/\\\(([\s\S]*?)\\\)/g,/(?<!\\)\$([^$\n]+)\$/g];
 for(const p of patterns)for(const m of text.matchAll(p))out.push(m[1].trim());
 if(!out.length&&/\\(frac|sqrt|sum|int|begin|left|right|alpha|beta|theta|cdot|times)/.test(text))out.push(text.trim());
 return [...new Set(out.filter(Boolean))];
}
function repair(source){
 let s=String(source).replace(/\\frac\s*([+-]?\d+)\s*([+-]?\d+)/g,'\\frac{$1}{$2}').replace(/\\frac\s*\{([^{}]+)\}\s*([A-Za-z0-9])/g,'\\frac{$1}{$2}');
 const l=(s.match(/\\left\b/g)||[]).length,r=(s.match(/\\right\b/g)||[]).length;
 if(l>r)s+=' \\right.';else if(r>l)s='\\left. '+s;
 let depth=0;for(const c of s){if(c==='{')depth++;if(c==='}')depth--;}
 if(depth>0)s+='}'.repeat(Math.min(depth,12));if(depth<0)s='{'.repeat(Math.min(-depth,12))+s;
 return s;
}
export function validateLatexFragment(fragment,{maxRepairPasses=2}={}){
 const original=String(fragment??'').trim();if(!original)return {valid:true,original,repaired:original,repairs:0};
 let candidate=original,error=null;const limit=Math.min(2,Math.max(0,maxRepairPasses));
 for(let pass=0;pass<=limit;pass++){try{getKatex().renderToString(candidate,{throwOnError:true,strict:'error',trust:false});return {valid:true,original,repaired:candidate,repairs:pass,changed:candidate!==original};}catch(e){error=e;if(pass===limit)break;const next=repair(candidate);if(next===candidate)break;candidate=next;}}
 return {valid:false,original,repaired:candidate,repairs:limit,error:error?.message||'invalid_latex',flag:'invalid_latex'};
}
export function validateLatexFields(fields={}){
 const results={};for(const [key,value] of Object.entries(fields)){const values=Array.isArray(value)?value:[value];results[key]=values.flatMap(item=>fragments(item).map(f=>validateLatexFragment(f)));}
 const all=Object.values(results).flat();return {valid:all.every(x=>x.valid),score:all.length?all.filter(x=>x.valid).length/all.length:1,results,invalid:all.filter(x=>!x.valid)};
}
