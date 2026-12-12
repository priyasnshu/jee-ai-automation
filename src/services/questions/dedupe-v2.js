import crypto from 'node:crypto';
const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/\s+/g,' ').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function facts(q){const s=String(q.statement_plain??q.question_text??'');return {
 numbers:[...s.matchAll(/\d+(?:\.\d+)?/g)].map(m=>m[0]).sort(),
 symbols:[...new Set(s.match(/[≤≥≠≈±×÷∑∫√πθλμΩ°→←↔∝∞∠⊥∥∈∉∪∩]/g)||[])].sort(),
 labels:[...s.matchAll(/\b(?:point|line|ray|node|vertex|angle)\s*([A-Z](?:'|′)?)/gi)].map(m=>m[1]).sort(),
 conditions:[...(s.match(/\b(?:rough|smooth|frictionless|massless|rigid|ideal|constant|uniform|at rest|released|initially|maximum|minimum|negligible|without|with)\b/gi)||[])].map(x=>x.toLowerCase()).sort()
};}
function figHash(q){return crypto.createHash('sha256').update(JSON.stringify(q.figure_refs??[])).digest('hex');}
export function dedupeQuestionsV2(questions){
 if(!Array.isArray(questions))throw new TypeError('questions must be an array');
 const out=questions.map(q=>({...q,flags:[...(q.flags??[])],variant_group_id:q.variant_group_id??null,supersedes_question_id:q.supersedes_question_id??null})),pairs=[];
 for(let i=0;i<out.length;i++)for(let j=i+1;j<out.length;j++){
  const a=norm(out[i].statement_plain??out[i].question_text),b=norm(out[j].statement_plain??out[j].question_text);
  if(!a||!b||figHash(out[i])!==figHash(out[j]))continue;
  const tokensA=new Set(a.split(' ')),tokensB=new Set(b.split(' '));
  const common=[...tokensA].filter(t=>tokensB.has(t)).length;
  const similarity=common/Math.max(1,new Set([...tokensA,...tokensB]).size);
  if(similarity<0.72)continue;
  // Similar stems are grouped for review, never collapsed. Different numbers, labels or conditions remain distinct variants.
  pairs.push([i,j]);
 }
 const parent=out.map((_,i)=>i),root=i=>parent[i]===i?i:(parent[i]=root(parent[i]));
 for(const [a,b] of pairs)parent[root(b)]=root(a);
 const groups=new Map();out.forEach((q,i)=>{const r=root(i);if(!groups.has(r))groups.set(r,[]);groups.get(r).push(i);});
 for(const ids of groups.values())if(ids.length>1){const id=crypto.createHash('sha256').update(ids.map(i=>String(out[i].id??i)).sort().join('|')).digest('hex').slice(0,24);for(const i of ids){out[i].variant_group_id=id;if(!out[i].flags.includes('variant_detected'))out[i].flags.push('variant_detected');}}
 for(const q of out)if(/\b(corrected|correction|replace(?:d|ment)?|erratum|supersedes)\b/i.test(q.statement_plain??'')){const target=q.corrects_question_id??q.supersedes_question_id;if(target)q.supersedes_question_id=target;}
 return out;
}
