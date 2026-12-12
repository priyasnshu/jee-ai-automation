const GREEK = Object.freeze({alpha:'α',beta:'β',gamma:'γ',delta:'δ',epsilon:'ε',varepsilon:'ϵ',zeta:'ζ',eta:'η',theta:'θ',vartheta:'ϑ',iota:'ι',kappa:'κ',lambda:'λ',mu:'μ',nu:'ν',xi:'ξ',omicron:'ο',pi:'π',varpi:'ϖ',rho:'ρ',varrho:'ϱ',sigma:'σ',varsigma:'ς',tau:'τ',upsilon:'υ',phi:'φ',varphi:'ϕ',chi:'χ',psi:'ψ',omega:'ω',Gamma:'Γ',Delta:'Δ',Theta:'Θ',Lambda:'Λ',Xi:'Ξ',Pi:'Π',Sigma:'Σ',Upsilon:'Υ',Phi:'Φ',Psi:'Ψ',Omega:'Ω'});
const SYMBOLS = Object.freeze({cdot:'·',ast:'∗',times:'×',div:'÷',pm:'±',mp:'∓',leq:'≤',le:'≤',geq:'≥',ge:'≥',neq:'≠',ne:'≠',approx:'≈',equiv:'≡',propto:'∝',infty:'∞',to:'→',rightarrow:'→',leftarrow:'←',leftrightarrow:'↔',Rightarrow:'⇒',Leftarrow:'⇐',Leftrightarrow:'⇔',mapsto:'↦',sum:'∑',prod:'∏',int:'∫',iint:'∬',oint:'∮',partial:'∂',nabla:'∇',degree:'°',angle:'∠',perp:'⊥',parallel:'∥',sim:'∼',simeq:'≃',therefore:'∴',because:'∵',in:'∈',notin:'∉',subset:'⊂',subseteq:'⊆',supset:'⊃',supseteq:'⊇',cup:'∪',cap:'∩',emptyset:'∅',forall:'∀',exists:'∃',neg:'¬',land:'∧',lor:'∨',ldots:'…',cdots:'⋯',vdots:'⋮',ddots:'⋱',prime:'′',primes:'″',quad:' ',qquad:'  ',space:' ',',':' ',';':' ','!':'','%':'%','#':'#','&':'&'});
const COMMANDS = Object.freeze({...GREEK,...SYMBOLS,sin:'sin',cos:'cos',tan:'tan',cot:'cot',sec:'sec',csc:'csc',log:'log',ln:'ln',lim:'lim',max:'max',min:'min',exp:'exp',det:'det',gcd:'gcd'});
const SUP = Object.freeze({'0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻','=':'⁼','(':'⁽',')':'⁾','n':'ⁿ','i':'ⁱ'});
const SUB = Object.freeze({'0':'₀','1':'₁','2':'₂','3':'₃','4':'₄','5':'₅','6':'₆','7':'₇','8':'₈','9':'₉','+':'₊','-':'₋','=':'₌','(':'₍',')':'₎','a':'ₐ','e':'ₑ','h':'ₕ','i':'ᵢ','j':'ⱼ','k':'ₖ','l':'ₗ','m':'ₘ','n':'ₙ','o':'ₒ','p':'ₚ','r':'ᵣ','s':'ₛ','t':'ₜ','u':'ᵤ','v':'ᵥ','x':'ₓ'});
function readGroup(s,p){if(s[p]!=='{')return {value:s[p]||'',end:p+1};let d=1,i=p+1;for(;i<s.length&&d;i++){if(s[i]==='{')d++;else if(s[i]==='}')d--;}return {value:s.slice(p+1,d?s.length:i-1),end:i};}
function scriptize(v,map){const a=[...v];return a.every(c=>map[c])?a.map(c=>map[c]).join(''):'('+v+')';}
function convert(s,depth=0){
 if(depth>24)return '';let o='',i=0;
 while(i<s.length){const c=s[i];
  if(c==='\\'){const m=s.slice(i+1).match(/^([A-Za-z]+|.)/);if(!m){i++;continue;}const cmd=m[1];i+=cmd.length+1;
   if(['frac','dfrac','tfrac','binom'].includes(cmd)){while(/\s/.test(s[i]||'')&&i<s.length)i++;const a=readGroup(s,i);i=a.end;while(/\s/.test(s[i]||'')&&i<s.length)i++;const b=readGroup(s,i);i=b.end;const n=convert(a.value,depth+1),d=convert(b.value,depth+1);o+=cmd==='binom'?'('+n+' choose '+d+')':'('+n+')/('+d+')';continue;}
   if(cmd==='sqrt'){let n='';if(s[i]==='['){const e=s.indexOf(']',i);if(e>=0){n=s.slice(i+1,e);i=e+1;}}const g=readGroup(s,i);i=g.end;o+=n?n+'√('+convert(g.value,depth+1)+')':'√('+convert(g.value,depth+1)+')';continue;}
   if(cmd==='begin'){const e=readGroup(s,i);i=e.end;const close='\\end{'+e.value+'}',z=s.indexOf(close,i);if(z>=0){const content=s.slice(i,z);i=z+close.length;if(/^(p|b|B|v|V)?matrix$/.test(e.value)){const rows=content.split(/\\\\/).map(r=>r.split('&').map(x=>convert(x.trim(),depth+1).trim()).join(' , '));const l=e.value==='bmatrix'||e.value==='Bmatrix'?'[':e.value==='vmatrix'?'|':e.value==='Vmatrix'?'‖':e.value==='pmatrix'?'(':'';const r=e.value==='bmatrix'||e.value==='Bmatrix'?']':e.value==='vmatrix'?'|':e.value==='Vmatrix'?'‖':e.value==='pmatrix'?')':'';o+=l+rows.join(' ; ')+r;}else o+=convert(content,depth+1);}continue;}
   if(cmd==='end'){const g=readGroup(s,i);i=g.end;continue;}
   if(cmd==='angle'){while(i<s.length&&/\s/.test(s[i]))i++;o+='∠';continue;}
   if(['text','textrm','mathrm','mathbf','mathit','operatorname','mathcal','mathbb'].includes(cmd)){const g=readGroup(s,i);i=g.end;o+=convert(g.value,depth+1);continue;}
   if(['vec','overrightarrow','hat','bar','overline','underline'].includes(cmd)){const g=readGroup(s,i);i=g.end;const v=convert(g.value,depth+1);o+=['vec','overrightarrow'].includes(cmd)?v+'⃗':cmd==='hat'?v+'̂':cmd==='underline'?v+'̲':v+'̅';continue;}
   if(['left','right','displaystyle','textstyle','limits','nolimits','!',' '].includes(cmd))continue;
   o+=COMMANDS[cmd]??cmd;continue;
  }
  if(c==='^'||c==='_'){i++;if(c==='^'&&s.slice(i).startsWith('\\circ')){o+='°';i+=5;continue;}const g=s[i]==='{'?readGroup(s,i):{value:s[i]||'',end:i+1};i=g.end;o+=scriptize(convert(g.value,depth+1),c==='^'?SUP:SUB);continue;}
  if(c==='{'||c==='}'){i++;continue;}if(c==='~'){o+=' ';i++;continue;}o+=c;i++;
 }
 return o.replace(/[ \t]+/g,' ').replace(/\s+([,;])/g,'$1').trim();
}
export function latexToUnicode(input){let s=String(input??'').trim();s=s.replace(/\$\$([\s\S]+?)\$\$|\$([^$\n]+)\$/g,(_,display,inline)=>display??inline).replace(/\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)/g,(_,display,inline)=>display??inline);return convert(s).replace(/\s{2,}/g,' ').trim();}
export default latexToUnicode;
