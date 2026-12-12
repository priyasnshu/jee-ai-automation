import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tempDir = mkdtempSync(join(tmpdir(), 'p5-math-rendering-'));
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = join(tempDir, 'test.sqlite');
process.env.SESSION_SECRET = 'p5-test-session-secret-at-least-32-chars';
process.env.ADMIN_EMAIL = 'p5-tests@example.invalid';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';

const { latexToUnicode } = await import('../src/utils/latex-to-unicode.js');
const { normalizeMathText } = await import('../src/utils/math.js');
const { buildPrintableHtml } = await import('../src/services/pdf/pdf.pure.js');
const { detectRawLatexInPdfText } = await import('../src/services/pdf/auditor.js');

const cases = [
  ['\\frac{a}{b}', '(a)/(b)'],
  ['\\frac{1}{2}', '(1)/(2)'],
  ['\\frac{a+b}{c-d}', '(a+b)/(c-d)'],
  ['\\frac{\\frac{a}{b}}{c}', '((a)/(b))/(c)'],
  ['\\frac{a}{\\frac{b}{c}}', '(a)/((b)/(c))'],
  ['\\sqrt{x}', '√(x)'],
  ['\\sqrt[3]{x}', '3√(x)'],
  ['\\sqrt{a^2+b^2}', '√(a²+b²)'],
  ['x^2', 'x²'],
  ['x^{-1}', 'x⁻¹'],
  ['x^{n+1}', 'xⁿ⁺¹'],
  ['x_0', 'x₀'],
  ['v_x', 'vₓ'],
  ['v_{max}', 'v(max)'],
  ['a_{12}', 'a₁₂'],
  ['\\vec{F}', 'F⃗'],
  ['\\hat{i}', 'î'],
  ['\\hat{j}', 'ĵ'],
  ['\\hat{k}', 'k̂'],
  ['\\alpha', 'α'], ['\\beta', 'β'], ['\\gamma', 'γ'], ['\\delta', 'δ'],
  ['\\epsilon', 'ε'], ['\\varepsilon', 'ϵ'], ['\\zeta', 'ζ'], ['\\eta', 'η'],
  ['\\theta', 'θ'], ['\\iota', 'ι'], ['\\kappa', 'κ'], ['\\lambda', 'λ'],
  ['\\mu', 'μ'], ['\\nu', 'ν'], ['\\xi', 'ξ'], ['\\pi', 'π'],
  ['\\rho', 'ρ'], ['\\sigma', 'σ'], ['\\tau', 'τ'], ['\\upsilon', 'υ'],
  ['\\phi', 'φ'], ['\\chi', 'χ'], ['\\psi', 'ψ'], ['\\omega', 'ω'],
  ['\\Delta', 'Δ'], ['\\Omega', 'Ω'], ['\\Theta', 'Θ'], ['\\Pi', 'Π'],
  ['\\Sigma', 'Σ'], ['\\Phi', 'Φ'], ['\\Psi', 'Ψ'], ['\\Lambda', 'Λ'],
  ['\\Gamma', 'Γ'],
  ['a\\cdot b', 'a· b'], ['a\\times b', 'a× b'], ['a\\div b', 'a÷ b'],
  ['a\\pm b', 'a± b'], ['a\\mp b', 'a∓ b'], ['x\\leq y', 'x≤ y'],
  ['x\\geq y', 'x≥ y'], ['x\\neq y', 'x≠ y'], ['x\\approx y', 'x≈ y'],
  ['a\\equiv b', 'a≡ b'], ['F\\propto r', 'F∝ r'], ['\\infty', '∞'],
  ['x\\to y', 'x→ y'], ['x\\leftarrow y', 'x← y'], ['x\\leftrightarrow y', 'x↔ y'],
  ['A\\Rightarrow B', 'A⇒ B'], ['\\sum_{i=1}^{n} i', '∑ᵢ₌₁ⁿi'],
  ['\\int_0^1 x\\,dx', '∫₀¹x dx'], ['\\partial x', '∂x'], ['\\nabla V', '∇V'],
  ['90^\\circ', '90°'], ['\\degree', '°'], ['\\angle ABC', '∠ABC'],
  ['a\\perp b', 'a⊥ b'], ['a\\parallel b', 'a∥ b'],
  ['\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}', '(a , b ; c , d)'],
  ['\\begin{bmatrix}1&0\\\\0&1\\end{bmatrix}', '[1 , 0 ; 0 , 1]'],
  ['\\left(x+1\\right)', '(x+1)'],
  ['\\text{force}', 'force'], ['\\mathrm{NaCl}', 'NaCl'],
  ['\\mathbf{F}', 'F'], ['\\mathrm{H_2O}', 'H₂O'],
  ['F=ma', 'F=ma'], ['E=mc^2', 'E=mc²'],
  ['\\Delta x = v_0t + \\frac{1}{2}at^2', 'Δx = v₀t + (1)/(2)at²'],
  ['PV=nRT', 'PV=nRT'], ['\\frac{q_1q_2}{4\\pi\\epsilon_0r^2}', '(q₁q₂)/(4πϵ₀r²)'],
  ['H_2SO_4', 'H₂SO₄'], ['\\text{m/s}^2', 'm/s²']
];

test('latexToUnicode has at least 60 deterministic regression snippets', () => {
  assert.ok(cases.length >= 60, 'regression corpus must contain at least 60 snippets');
  for (const [latex, expected] of cases) {
    const actual = latexToUnicode(latex);
    assert.equal(actual, expected, 'conversion mismatch for ' + latex);
    assert.doesNotMatch(actual, /\\[A-Za-z]+|\\begin|\\end/, 'raw LaTeX leaked for ' + latex);
  }
});

test('math utility exposes the deterministic converter for plain-text paths', () => {
  assert.equal(normalizeMathText('Energy is $E=mc^2
});

test('buildPrintableHtml emits KaTeX markup and references only local KaTeX assets', () => {
  const html = buildPrintableHtml({
    title: 'Math paper',
    items: [{
      id: 'q1',
      question_text: 'Solve $x^2+1=0$ and \\(\\alpha\\leq\\beta\\).',
      latex_text: '\\frac{1}{2}',
      options: ['$\\sqrt{x}
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /katex-display/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
).text, 'Energy is E=mc²');
  assert.equal(normalizeMathText('Energy is $E=mc^2
});

test('buildPrintableHtml emits KaTeX markup and references only local KaTeX assets', () => {
  const html = buildPrintableHtml({
    title: 'Math paper',
    items: [{
      id: 'q1',
      question_text: 'Solve $x^2+1=0$ and \\(\\alpha\\leq\\beta\\).',
      latex_text: '\\frac{1}{2}',
      options: ['\\sqrt{x}'],
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
).statement_plain, 'Energy is E=mc²');
});

test('buildPrintableHtml emits KaTeX markup and references only local KaTeX assets', () => {
  const html = buildPrintableHtml({
    title: 'Math paper',
    items: [{
      id: 'q1',
      question_text: 'Solve $x^2+1=0$ and \\(\\alpha\\leq\\beta\\).',
      latex_text: '\\frac{1}{2}',
      options: ['\\sqrt{x}'],
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
],
      subquestions: [{ label: 'Display math', question_text: '$\\frac{1}{2}$ and \\[\\sqrt{x}\\]' }],
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
).text, 'Energy is E=mc²');
  assert.equal(normalizeMathText('Energy is $E=mc^2
});

test('buildPrintableHtml emits KaTeX markup and references only local KaTeX assets', () => {
  const html = buildPrintableHtml({
    title: 'Math paper',
    items: [{
      id: 'q1',
      question_text: 'Solve $x^2+1=0$ and \\(\\alpha\\leq\\beta\\).',
      latex_text: '\\frac{1}{2}',
      options: ['\\sqrt{x}'],
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
).statement_plain, 'Energy is E=mc²');
});

test('buildPrintableHtml emits KaTeX markup and references only local KaTeX assets', () => {
  const html = buildPrintableHtml({
    title: 'Math paper',
    items: [{
      id: 'q1',
      question_text: 'Solve $x^2+1=0$ and \\(\\alpha\\leq\\beta\\).',
      latex_text: '\\frac{1}{2}',
      options: ['\\sqrt{x}'],
      status: 'source_error_suspected',
      source_error_note: 'Independent result: $x=2$.'
    }],
    includeAnswerKey: true
  });
  assert.match(html, /class="katex/);
  assert.match(html, /node_modules\/katex\/dist\/katex\.min\.css/);
  assert.match(html, /file:\/\//);
  assert.doesNotMatch(html, /https:\/\//);
  assert.match(html, /source-error-note/);
});

test('raw-LaTeX PDF audit detects every prohibited command and delimiter case', () => {
  for (const value of ['Equation \\frac{1}{2}', 'Area \\sqrt{x}', '\\begin{matrix}a\\end{matrix}', '\\left(x\\right)', 'formula $$ x $$', 'unmatched $']) {
    assert.equal(detectRawLatexInPdfText(value), true, 'must reject: ' + value);
  }
  assert.equal(detectRawLatexInPdfText('Clean text: x = 2, area is 12 cm.'), false);
  assert.equal(detectRawLatexInPdfText('Balanced currency $5 and $10.'), false);
});
