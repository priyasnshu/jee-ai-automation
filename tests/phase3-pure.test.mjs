import test from 'node:test';
import assert from 'node:assert/strict';
import { DIAGRAM_ENGINES, routeDiagramEngine, sanitizeSvg, buildDeterministicScientificDiagram } from '../src/services/image/diagram.router.js';
import { escapeHtml, normalizeMathForAsciiPdf, buildPureNodePdf, buildPrintableHtml } from '../src/services/pdf/pdf.pure.js';
import { scoreDiagramRubric } from '../src/services/image/diagram.score.js';

test('diagram engine list is frozen and contains the seven supported engines', () => {
  assert.equal(Object.isFrozen(DIAGRAM_ENGINES), true);
  assert.deepEqual(DIAGRAM_ENGINES, ['geogebra','desmos','circuitlab','phet','inkscape','molview','chemsketch']);
});

test('diagram routing covers representative JEE subject families', () => {
  assert.equal(routeDiagramEngine({ questionText: 'Find current in the resistor circuit' }), 'circuitlab');
  assert.equal(routeDiagramEngine({ questionText: 'Draw the benzene molecular structure' }), 'molview');
  assert.equal(routeDiagramEngine({ questionText: 'Balance this chemical reaction' }), 'chemsketch');
  assert.equal(routeDiagramEngine({ questionText: 'Plot U(x) against x' }), 'desmos');
  assert.equal(routeDiagramEngine({ questionText: 'Find the tangent to a circle' }), 'geogebra');
  assert.equal(routeDiagramEngine({ questionText: 'A spring performs oscillations' }), 'phet');
  assert.equal(routeDiagramEngine({ questionText: 'Draw the free body diagram on an inclined plane' }), 'inkscape');
});

test('SVG sanitizer removes executable and remote content', () => {
  const input = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><script>alert(1)</script><foreignObject>bad</foreignObject><rect onclick="run()" fill="url(javascript:evil)" xlink:href="https://evil.test/a.svg"/><a href="http://evil.test">x</a></svg>';
  const safe = sanitizeSvg(input);
  assert.doesNotMatch(safe, /<script|foreignObject|onclick|javascript:|xlink:href|href="http/i);
  assert.match(safe, /^<svg/);
});

test('deterministic diagram returns sanitized SVG, canonical spec and engine export', () => {
  const result = buildDeterministicScientificDiagram({ engine: 'desmos', diagramType: 'graph', questionText: 'Plot y=x', requiredLabels: ['x-axis','y-axis'] });
  assert.match(result.svg, /^<svg/);
  assert.equal(result.spec.tool_route, 'desmos');
  assert.equal(result.toolExport.format, 'graph_state_json');
  assert.deepEqual(result.spec.labels.map(label => label.text), ['x-axis','y-axis']);
});

test('math normalization preserves requested symbols as readable ASCII tokens', () => {
  const value = normalizeMathForAsciiPdf('θ α β γ δ Δ μ π ω Ω λ σ φ η √ ± × ÷ ≤ ≥ ≠ ≈ ∞ ° ² ³ ¹ ⁰ ⁻¹ ⁻² → ← ↔');
  for (const token of ['theta','alpha','beta','gamma','delta','Delta','mu','pi','omega','Omega','lambda','sigma','phi','eta','sqrt','+/-','<=','>=','!=','approx','infinity','deg','^2','^3','^1','^0','^-1','^-2','->','<-','<->']) assert.ok(value.includes(token), `Missing token ${token}`);
  assert.match(value, /^[\x20-\x7E]+$/);
});

test('pure PDF fallback is PDF 1.4 and has a separate answer-key section', () => {
  const pdf = buildPureNodePdf({ title: 'Practice', items: [{ id: 'q-1', question_text: 'Calculate θ and √x', answer: '42', solution_text: 'Verified result' }] });
  assert.ok(Buffer.isBuffer(pdf));
  const text = pdf.toString('ascii');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('QUESTION_MARKER:q-1'));
  assert.ok(text.includes('ANSWER KEY & VERIFIED SOLUTIONS'));
  assert.ok(text.includes('theta'));
  assert.ok(text.includes('sqrt'));
  assert.ok(text.endsWith('%%EOF\n'));
});

test('printable HTML escapes untrusted question content and includes reconciliation markers', () => {
  const html = buildPrintableHtml({ title: '<Paper>', items: [{ id: 'q-2', question_text: '<script>bad()</script>' }], includeAnswerKey: true });
  assert.match(html, /&lt;Paper&gt;/);
  assert.match(html, /QUESTION_MARKER:q-2/);
  assert.doesNotMatch(html, /<p><script>/);
  assert.match(html, /Answer Key &amp; Verified Solutions/);
  assert.equal(escapeHtml('a&b'), 'a&amp;b');
});

test('diagram hard failures override a passing weighted score', () => {
  const rubric = { geometric_structure: 1, scientific_correctness: 1, labels_and_annotations: 1, question_consistency: 1, visual_quality: 1 };
  assert.equal(scoreDiagramRubric(rubric, [], 0.9).approved, true);
  const rejected = scoreDiagramRubric(rubric, [{ rule_id: 'wrong_direction' }], 0.9);
  assert.equal(rejected.weighted, 1);
  assert.equal(rejected.approved, false);
  assert.equal(rejected.hardFailureCount, 1);
});
