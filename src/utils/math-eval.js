import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let math;
function getMath() {
 if (!math) {
  const { all, create } = require('mathjs');
  math = create(all, { number: 'number', predictable: true });
 }
 return math;
}
function normalizeExpression(value) {
 let source=String(value??'').trim().replace(/\s+(?:J|W|N|Hz|C|V|Ohm|Ω|Pa|A|kg|m|s|mol|K)$/,'');
 if(!source)throw new TypeError('Expression must be non-empty.');
 source=source.replace(/^\$+|\$+$/g,'').replace(/\\,/g,'').replace(/\\cdot|\\times/g,'*').replace(/\\frac\s*\{([^{}]+)\}\s*\{([^{}]+)\}/g,'($1)/($2)').replace(/\\sqrt\s*\{([^{}]+)\}/g,'sqrt($1)').replace(/\^\{([^{}]+)\}/g,'^($1)').replace(/\{([^{}]+)\}/g,'($1)').replace(/\\left|\\right/g,'').replace(/[−–]/g,'-').replace(/×/g,'*').replace(/\\mathrm\s*\{([^{}]+)\}/g,'$1');
 if(!/^[\w\s.+\-*/^(),%]*$/.test(source))throw new SyntaxError('Unsupported expression syntax.');
 return source;
}
export function evaluateExpression(expression,scope={}) {
 const value=getMath().evaluate(normalizeExpression(expression),scope);
 if(typeof value!=='number'||!Number.isFinite(value))throw new TypeError('Expression must evaluate to a finite scalar.');
 return value;
}
export function compareExpressions(left,right,{tolerance=1e-8,samples=[-3,-2,-1,.5,1,2,3,4,5]}={}) {
 if(left==null||right==null||!String(left).trim()||!String(right).trim())return {equivalent:false,method:'unavailable',reason:'missing_expression'};
 const a=normalizeExpression(left),b=normalizeExpression(right);
 try {const d=getMath().simplify('('+a+')-('+b+')');if(d.isConstantNode&&Math.abs(Number(d.evaluate()))<=tolerance)return {equivalent:true,method:'symbolic'};}catch{}
 const symbols=[...new Set((a+' '+b).match(/[A-Za-z_]\w*/g)||[])].filter(x=>!['sqrt','sin','cos','tan','log','abs','pi','e'].includes(x));
 if(!symbols.length){try{const av=evaluateExpression(a),bv=evaluateExpression(b);return {equivalent:Math.abs(av-bv)<=tolerance*Math.max(1,Math.abs(av),Math.abs(bv)),method:'numeric',left:av,right:bv};}catch(error){return {equivalent:false,method:'invalid',reason:error.message};}}
 let compared=0;
 for(let i=0;i<samples.length;i++){const scope=Object.fromEntries(symbols.map((name,j)=>[name,samples[(i+j*2)%samples.length]+(name==='A'?.37:0)]));try{const av=evaluateExpression(a,scope),bv=evaluateExpression(b,scope);compared++;if(Math.abs(av-bv)>tolerance*Math.max(1,Math.abs(av),Math.abs(bv)))return {equivalent:false,method:'numeric_sampling',samplesCompared:compared,counterexample:scope,left:av,right:bv};}catch{}}
 return {equivalent:compared>0,method:'numeric_sampling',samplesCompared:compared,reason:compared?undefined:'no_valid_samples'};
}
const D={m:{L:1},cm:{L:1},mm:{L:1},km:{L:1},s:{T:1},min:{T:1},h:{T:1},kg:{M:1},g:{M:1},'m/s':{L:1,T:-1},'km/h':{L:1,T:-1},'m/s^2':{L:1,T:-2},'m/s²':{L:1,T:-2},N:{M:1,L:1,T:-2},J:{M:1,L:2,T:-2},W:{M:1,L:2,T:-3},Hz:{T:-1},C:{I:1,T:1},A:{I:1},V:{M:1,L:2,T:-3,I:-1},Ohm:{M:1,L:2,T:-3,I:-2},'Ω':{M:1,L:2,T:-3,I:-2},Pa:{M:1,L:-1,T:-2},F:{M:-1,L:-2,T:4,I:2},Wb:{M:1,L:2,T:-2,I:-1},T:{M:1,T:-2,I:-1},mol:{N:1},K:{Θ:1},'mol/L':{N:1,L:-3},'kg/m^3':{M:1,L:-3},'g/cm^3':{M:1,L:-3},eV:{M:1,L:2,T:-2},'m^2':{L:2},'m^3':{L:3}};
const aliases={ohm:'Ohm',ohms:'Ohm',newton:'N',joule:'J',watt:'W',coulomb:'C',volt:'V',metre:'m',meter:'m',second:'s',kilogram:'kg',ampere:'A'};
function dimKey(v){return Object.entries(v).filter(([,p])=>p).sort().map(x=>x[0]+':'+x[1]).join('|');}
export function checkUnitSanity({expectedUnit,actualUnit,quantityType}={}) {
 if(!expectedUnit||!actualUnit)return {compatible:null,status:'not_checked',reason:'unit_missing',quantityType:quantityType??null};
 const canonical=x=>{const v=String(x).trim().replace(/\s+/g,' ');return aliases[v.toLowerCase()]||v;};
 const e=canonical(expectedUnit),a=canonical(actualUnit);
 if(!D[e]||!D[a])return {compatible:null,status:'unknown_unit',expectedUnit:e,actualUnit:a,quantityType:quantityType??null};
 const compatible=dimKey(D[e])===dimKey(D[a]);
 return {compatible,status:compatible?'compatible':'mismatch',expectedUnit:e,actualUnit:a,quantityType:quantityType??null};
}
export function extractNumericTokens(value){return String(value??'').replace(/\\times|\\cdot/g,'×').match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:\s*\/\s*\d+)?(?:\s*×?\s*10\s*\^\s*[+-]?\d+)?/g)||[];}
