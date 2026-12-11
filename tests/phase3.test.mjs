import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DIAGRAM_ENGINES, routeDiagramEngine, sanitizeSvg } from '../src/services/image/diagram.router.js';
import { scoreDiagramRubric } from '../src/services/image/diagram.score.js';
import { escapeHtml, normalizeMathForAsciiPdf, buildPureNodePdf } from '../src/services/pdf/pdf.pure.js';
import { SCIENTIFIC_DIAGRAM_TYPES, QuestionCandidateSchema } from '../src/services/questions/schemas.js';
import { processPdfBatchIsolated } from '../src/services/pdf/batch.js';

test('all seven diagram engines are present and immutable', () => {
  assert.equal(Object.isFrozen(DIAGRAM_ENGINES), true);
  assert.deepEqual(DIAGRAM_ENGINES, ['geogebra','desmos','circuitlab','phet','inkscape','molview','chemsketch']);
});

test('all 19 scientific diagram categories are represented', () => {
  assert.equal(SCIENTIFIC_DIAGRAM_TYPES.length, 19);
  assert.equal(new Set(SCIENTIFIC_DIAGRAM_TYPES).size, 19);
});

test('diagram routing selects the expected scientific tool families', () => {
  const cases = [
    ['circuit', 'circuitlab'], ['molecule benzene', 'molview'], ['chemical reaction', 'chemsketch'],
    ['Plot U(x) and F-t graph', 'desmos'], ['circle tangent in coordinate geometry', 'geogebra'],
    ['spring pendulum oscillations and waves', 'phet'], ['inclined plane pulley free body diagram and ray optics', 'inkscape']
  ];
  for (const [questionText, expected] of cases) assert.equal(routeDiagramEngine({ questionText }), expected, questionText);
});

test('SVG sanitizer blocks script, foreignObject, event handlers and external URLs', () => {
  const dirty = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><script>alert(1)</script><foreignObject>bad</foreignObject><rect onclick="run()" onload=run fill="url(javascript:evil)" xlink:href="https://evil.test/a.svg"/><a href="http://evil.test">x</a></svg>';
  const safe = sanitizeSvg(dirty);
  assert.match(safe, /^<svg/);
  assert.doesNotMatch(safe, /<script|foreignObject|onclick|onload|javascript:|xlink:href|href="http/i);
  assert.throws(() => sanitizeSvg('<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>'), /DOCTYPE|entities/i);
});

test('weighted diagram score rejects a 96% candidate with one hard failure', () => {
  const rubric = { geometric_structure: 0.96, scientific_correctness: 0.96, labels_and_annotations: 0.96, question_consistency: 0.96, visual_quality: 0.96 };
  const pass = scoreDiagramRubric(rubric, [], 0.9);
  assert.equal(pass.approved, true);
  assert.equal(pass.weighted, 0.96);
  const reject = scoreDiagramRubric(rubric, [{ rule_id: 'wrong_polarity' }], 0.9);
  assert.equal(reject.weighted, 0.96);
  assert.equal(reject.approved, false);
});

test('question schema retains subquestions, LaTeX, solution, subject and question type', () => {
  const parsed = QuestionCandidateSchema.parse({
    page_start: 1, page_end: 2, question_text: 'Calculate force from F=ma.',
    subquestions: [{ label: '(a)', question_text: 'Find acceleration.' }],
    latex_text: 'F=ma', solution_text: 'Use Newton second law.', subject: 'physics', question_type: 'numerical'
  });
  assert.equal(parsed.subquestions.length, 1);
  assert.equal(parsed.latex_text, 'F=ma');
  assert.equal(parsed.subject, 'physics');
  assert.equal(parsed.question_type, 'numerical');
});

test('math symbols are normalized to readable ASCII tokens', () => {
  const source = 'θ α β γ δ Δ μ π ω Ω λ σ φ η √ ± × ÷ ≤ ≥ ≠ ≈ ∞ ° ² ³ ¹ ⁰ ⁻¹ ⁻² → ← ↔';
  const value = normalizeMathForAsciiPdf(source);
  for (const token of ['theta','alpha','beta','gamma','delta','Delta','mu','pi','omega','Omega','lambda','sigma','phi','eta','sqrt','+/-','<=','>=','!=','approx','infinity','deg','^2','^3','^1','^0','^-1','^-2','->','<-','<->']) assert.ok(value.includes(token), `Missing ${token}`);
  assert.match(value, /^[\x20-\x7E]+$/);
});

test('pure Node PDF is valid PDF 1.4 and Poppler extracts preserved math tokens', t => {
  let poppler = true;
  try { execFileSync('pdftotext', ['-v'], { stdio: 'ignore' }); } catch { poppler = false; }
  if (!poppler) return t.skip('pdftotext is not installed');
  const dir = mkdtempSync(join(tmpdir(), 'phase3-pdf-'));
  try {
    const pdfPath = join(dir, 'questions.pdf');
    const pdf = buildPureNodePdf({ title: 'Math paper', subtitle: 'Phase 3', items: [{ id: 'q-math-1', question_text: 'θ + α = β; √x; Δ; 10²; 5 → 6', answer: 'π', solution_text: 'Use theta and sqrt.' }], includeAnswerKey: true });
    assert.ok(pdf.subarray(0, 8).toString('ascii').startsWith('%PDF-1.4'));
    writeFileSync(pdfPath, pdf);
    const extracted = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    for (const token of ['QUESTION_MARKER:q-math-1','theta','alpha','beta','sqrt','Delta','^2','->','ANSWER KEY & VERIFIED SOLUTIONS','pi']) assert.ok(extracted.includes(token), `Poppler output missing ${token}: ${extracted}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('HTML escaping remains safe for untrusted strings', () => {
  assert.equal(escapeHtml('<script>&"'), '&lt;script&gt;&amp;&quot;');
});

test('one invalid PDF does not abort successful siblings in a 30-file batch', async () => {
  const files = Array.from({ length: 30 }, (_, i) => ({ id: `pdf-${i}`, valid: i !== 12 && i !== 25 }));
  const failed = [];
  const result = await processPdfBatchIsolated(files, async file => {
    if (!file.valid) throw new Error('invalid signature');
    return { extracted: true, id: file.id };
  }, async (file, error) => failed.push({ id: file.id, message: error.message }));
  assert.equal(result.succeeded.length, 28);
  assert.equal(result.failed.length, 2);
  assert.deepEqual(failed.map(item => item.id), ['pdf-12','pdf-25']);
  assert.equal(result.succeeded[0].value.extracted, true);
});
