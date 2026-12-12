import { latexToUnicode } from './latex-to-unicode.js';

const superscript = Object.freeze({ '0':'⁰','1':'¹','2':'²','3':'³','4':'⁴','5':'⁵','6':'⁶','7':'⁷','8':'⁸','9':'⁹','+':'⁺','-':'⁻','=':'⁼','(':'⁽',')':'⁾','n':'ⁿ','i':'ⁱ' });

function superscriptize(value) {
  return [...String(value)].every(ch => superscript[ch])
    ? [...String(value)].map(ch => superscript[ch]).join('')
    : null;
}

export function normalizeMathText(input) {
  const original = String(input ?? '');
  let text = latexToUnicode(original);

  const latexSymbols = [
    [/\\theta\b/g, 'θ'], [/\\pi\b/g, 'π'], [/\\mu\b/g, 'μ'], [/\\Omega\b/g, 'Ω'],
    [/\\Delta\b/g, 'Δ'], [/\\leq/g, '≤'], [/\\geq/g, '≥'], [/\\neq/g, '≠'], [/\\approx/g, '≈'],
    [/\\times/g, '×'], [/\\cdot/g, '·']
  ];
  for (const [pattern, replacement] of latexSymbols) text = text.replace(pattern, replacement);

  text = text.replace(/\^\{([A-Za-z0-9+\-=()]+)\}/g, (_, body) => superscriptize(body) ?? `^${body}`);
  text = text.replace(/\^([0-9])/g, (_, digit) => superscript[digit]);
  text = text.replace(/\bsqrt\s*\(\s*([^()]{1,20})\s*\)/gi, '√$1');
  text = text.replace(/<=/g, '≤').replace(/>=/g, '≥').replace(/!=/g, '≠').replace(/~=|=~+/g, '≈');
  text = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();

  const supportedCommands = new Set(['alpha','beta','gamma','delta','epsilon','varepsilon','zeta','eta','theta','vartheta','iota','kappa','lambda','mu','nu','xi','omicron','pi','varpi','rho','varrho','sigma','varsigma','tau','upsilon','phi','varphi','chi','psi','omega','Gamma','Delta','Theta','Lambda','Xi','Pi','Sigma','Upsilon','Phi','Psi','Omega','cdot','ast','times','div','pm','mp','leq','le','geq','ge','neq','ne','approx','equiv','propto','infty','to','rightarrow','leftarrow','leftrightarrow','Rightarrow','Leftarrow','Leftrightarrow','mapsto','sum','prod','int','iint','oint','partial','nabla','degree','circ','angle','perp','parallel','sim','simeq','therefore','because','in','notin','subset','subseteq','supset','supseteq','cup','cap','emptyset','forall','exists','neg','land','lor','ldots','cdots','vdots','ddots','prime','primes','quad','qquad','space','frac','dfrac','tfrac','binom','sqrt','begin','end','text','textrm','mathrm','mathbf','mathit','operatorname','mathcal','mathbb','vec','overrightarrow','hat','bar','overline','underline','left','right','displaystyle','textstyle','limits','nolimits','sin','cos','tan','cot','sec','csc','log','ln','lim','max','min','exp','det','gcd']);
  const unknownCommand = [...original.matchAll(/\\([A-Za-z]+)/g)].some(([, command]) => !supportedCommands.has(command));
  const unsafeLatex = unknownCommand || /\{[^}]*$|\^[{\s]/.test(original);
  return { text, statement_plain: text, changed: text !== original, safe: !unsafeLatex };
}

export function normalizeQuestionText(input) {
  const normalized = normalizeMathText(input);
  const text = normalized.text.replace(/\s+/g, ' ').trim();
  return { ...normalized, text, statement_plain: text };
}

export function normalizeForHash(input) {
  return String(input ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export { latexToUnicode } from './latex-to-unicode.js';
