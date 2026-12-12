import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let katex;
function getKatex() {
  if (!katex) katex = require('katex');
  return katex;
}
import path from 'node:path';
import { latexToUnicode } from '../../utils/latex-to-unicode.js';
const XML_ESCAPE = { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' };
export function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, c => XML_ESCAPE[c]); }

const MATH_TOKENS = new Map([
  ['θ','theta'],['α','alpha'],['β','beta'],['γ','gamma'],['δ','delta'],['Δ','Delta'],['μ','mu'],['π','pi'],['ω','omega'],['Ω','Omega'],['λ','lambda'],['σ','sigma'],['φ','phi'],['η','eta'],['√','sqrt'],['±','+/-'],['×',' x '],['÷',' / '],['≤','<=' ],['≥','>='],['≠','!=' ],['≈','approx'],['∞','infinity'],['°',' deg'],['⁻¹','^-1'],['⁻²','^-2'],['²','^2'],['³','^3'],['¹','^1'],['⁰','^0'],['→',' -> '],['←',' <- '],['↔',' <-> ']
]);
export function normalizeMathForAsciiPdf(value) {
  let text = String(value ?? '');
  for (const [symbol, token] of MATH_TOKENS) text = text.split(symbol).join(token);
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7E\n\r\t]/g, '?');
}

function pdfEscape(value) { return normalizeMathForAsciiPdf(value).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)').replace(/[\r\n]+/g, ' '); }
function wrap(text, max = 88) {
  const words = pdfEscape(text).split(/\s+/); const lines = []; let line = '';
  for (const word of words) { if (line && line.length + word.length + 1 > max) { lines.push(line); line = word; } else line += (line ? ' ' : '') + word; }
  if (line) lines.push(line); return lines.length ? lines : [''];
}
function pdfDocument(pages, draftWatermark = false) {
  const objects = []; const add = value => (objects.push(value), objects.length);
  const catalogId = add(''); const pagesId = add('');
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  for (const lines of pages) {
    const pageLines = draftWatermark ? ['*** UNVERIFIED DRAFT ***', ...lines] : lines;
    const commands = ['BT', '/F1 10 Tf', '48 794 Td', '13 TL'];
    for (const line of pageLines) commands.push(`(${pdfEscape(line)}) Tj`, 'T*');
    commands.push('ET');
    const stream = commands.join('\n');
    const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'ascii')} >>\nstream\n${stream}\nendstream`);
    const pageId = add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`;
  let output = '%PDF-1.4\n%ASCII\n'; const offsets = [0];
  objects.forEach((obj, i) => { offsets.push(Buffer.byteLength(output, 'ascii')); output += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const xref = Buffer.byteLength(output, 'ascii');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) output += `${String(offset).padStart(10, '0')} 00000 n \n`;
  output += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, 'ascii');
}
function itemLines(item, index) {
  const questionId = item.id ?? item.question_id ?? item.questionId ?? `item-${index + 1}`;
  const questionText = latexToUnicode(item.statement_plain ?? item.question_text ?? item.questionText ?? item.text ?? '');
  const lines = [`QUESTION_MARKER:${questionId}`, `${index + 1}. ${item.question_number ?? item.questionNumber ?? 'Question'}: ${questionText}`];
  if (item.latex_text) lines.push(`Math: ${latexToUnicode(item.latex_text)}`);
  const subquestions = Array.isArray(item.subquestions) ? item.subquestions : (() => { try { return JSON.parse(item.subquestions_json || '[]'); } catch { return []; } })();
  for (const sub of subquestions) lines.push(`  ${sub.label ?? ''} ${latexToUnicode(sub.question_text ?? '')}`);
  const options = Array.isArray(item.options) ? item.options : (() => { try { return JSON.parse(item.options_json || '[]'); } catch { return []; } })();
  for (const option of options) lines.push(`   ${latexToUnicode(typeof option === 'object' ? option.label ?? option.text ?? JSON.stringify(option) : option)}`);
  if (item.solution_text || item.solution) lines.push(`Solution: ${latexToUnicode(item.solution_text ?? item.solution)}`);
  return lines.flatMap(line => wrap(line));
}
export function buildPureNodePdf({ title = 'Question Paper', subtitle = '', items = [], includeAnswerKey = true, draftWatermark = false, answerKeyOnly = false } = {}) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array.');
  const pages = []; let page = [normalizeMathForAsciiPdf(title), normalizeMathForAsciiPdf(subtitle), ''];
  for (const [index, item] of (answerKeyOnly ? [] : items).entries()) {
    const lines = itemLines(item, index);
    if (page.length + lines.length > 56) { pages.push(page); page = [`${title} (continued)`, '']; }
    page.push(...lines, '');
  }
  pages.push(page);
  if (includeAnswerKey) {
    const key = ['ANSWER KEY & VERIFIED SOLUTIONS', ''];
    items.forEach((item, i) => {
      key.push(...wrap(`${i + 1}. Answer: ${latexToUnicode(item.answer ?? item.verified_answer ?? 'Not provided')}`));
      if (item.solution_text || item.solution) key.push(...wrap(`Verified solution: ${latexToUnicode(item.solution_text ?? item.solution)}`));
      const subs = Array.isArray(item.subquestions) ? item.subquestions : (() => { try { return JSON.parse(item.subquestions_json || '[]'); } catch { return []; } })();
      for (const sub of subs) { key.push(...wrap(`  ${sub.label ?? ''} Answer: ${latexToUnicode(sub.answer ?? 'Not provided')}`)); if (sub.solution_text) key.push(...wrap(`  Verified solution: ${latexToUnicode(sub.solution_text)}`)); }
      key.push('');
    });
    for (let i = 0; i < key.length; i += 56) pages.push(key.slice(i, i + 56));
  }
  return pdfDocument(pages, draftWatermark);
}
function renderLatexExpression(expression, displayMode = false) {
  return getKatex().renderToString(String(expression ?? ''), { throwOnError: true, displayMode });
}
export function renderMathText(value) {
  const source = String(value ?? '');
  const pattern = /(\$\$[\s\S]+?\$\$|\$[^$\n]+\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\))/g;
  let html = '', cursor = 0, match;
  while ((match = pattern.exec(source))) {
    html += escapeHtml(source.slice(cursor, match.index));
    const token = match[0];
    const displayMode = token.startsWith('$$') || token.startsWith('\\[');
    const expression = displayMode ? token.slice(2, -2) : token.startsWith('\\[') ? token.slice(2, -2) : token.startsWith('\\(') ? token.slice(2, -2) : token.slice(1, -1);
    html += renderLatexExpression(expression, displayMode);
    cursor = pattern.lastIndex;
  }
  return html + escapeHtml(source.slice(cursor));
}
function renderLatexField(value) {
  const source = String(value ?? '');
  const wrapped = /^\s*(?:\$\$[\s\S]*\$\$|\$[^$\n]+\$|\\\[[\s\S]*\\\]|\\\([\s\S]*\\\))\s*$/.test(source);
  return wrapped ? renderMathText(source) : renderLatexExpression(source, true);
}
export function buildPrintableHtml({ title = 'Question Paper', subtitle = '', items = [], svgByDiagramId = {}, includeAnswerKey = true, draftWatermark = false, answerKeyOnly = false } = {}) {
  if (!Array.isArray(items)) throw new TypeError('items must be an array.');
  const katexCss = 'file://' + path.resolve(process.cwd(), 'node_modules/katex/dist/katex.min.css');
  const body = (answerKeyOnly ? [] : items).map((item, i) => {
    const id = item.diagram_id ?? item.diagramId;
    const diagram = id && svgByDiagramId[id] ? String(svgByDiagramId[id]) : '';
    const options = Array.isArray(item.options) ? item.options : (() => { try { return JSON.parse(item.options_json || '[]'); } catch { return []; } })();
    const subquestions = Array.isArray(item.subquestions) ? item.subquestions : (() => { try { return JSON.parse(item.subquestions_json || '[]'); } catch { return []; } })();
    const subquestionHtml = subquestions.map(sub => '<li><strong>' + escapeHtml(sub.label ?? '') + '</strong> ' + renderMathText(sub.question_text ?? '') + '</li>').join('');
    const optionHtml = options.map(option => '<li>' + renderMathText(typeof option === 'object' ? option.text ?? option.label ?? '' : option) + '</li>').join('');
    const latexHtml = item.latex_text ? '<div class="latex-display">' + renderLatexField(item.latex_text) + '</div>' : '';
    const noteHtml = item.status === 'source_error_suspected' && item.source_error_note
      ? '<aside class="source-error-note"><strong>Source answer discrepancy:</strong> ' + renderMathText(item.source_error_note) + '</aside>' : '';
    const questionText = item.question_text ?? item.questionText ?? item.text ?? '';
    return '<article class="question"><span class="question-marker">QUESTION_MARKER:' + escapeHtml(item.id ?? item.question_id ?? item.questionId ?? ('item-' + (i + 1))) + '</span><h2>' + (i + 1) + '. ' + escapeHtml(item.question_number ?? item.questionNumber ?? '') + '</h2><p>' + renderMathText(questionText) + '</p>' + latexHtml + '<ul>' + optionHtml + subquestionHtml + '</ul>' + noteHtml + (diagram ? '<div class="diagram">' + diagram + '</div>' : '') + '</article>';
  }).join('');
  const key = includeAnswerKey ? '<section class="answer-key"><h1>Answer Key &amp; Verified Solutions</h1>' + items.map((item, i) => {
    const note = item.status === 'source_error_suspected' && item.source_error_note ? '<aside class="source-error-note"><strong>Source answer discrepancy:</strong> ' + renderMathText(item.source_error_note) + '</aside>' : '';
    return '<article><h2>' + (i + 1) + '. ' + renderMathText(item.answer ?? item.verified_answer ?? 'Not provided') + '</h2><p>' + renderMathText(item.solution_text ?? item.solution ?? '') + '</p>' + note + '</article>';
  }).join('') + '</section>' : '';
  return '<!doctype html><html><head><meta charset="utf-8"><title>' + escapeHtml(title) + '</title><link rel="stylesheet" href="' + escapeHtml(katexCss) + '"><style>@page{size:A4;margin:18mm}body{font:12pt Arial,sans-serif;color:#111;line-height:1.5}h1{font-size:22pt}h2{font-size:14pt}.question{break-inside:avoid;border-bottom:1px solid #ddd;padding:12px 0}.diagram svg{max-width:100%;height:auto}.answer-key{break-before:page}.answer-key article{break-inside:avoid}.latex-display{overflow-wrap:anywhere;margin:10px 0}.source-error-note{margin:10px 0;padding:8px 10px;border-left:3px solid #b7791f;background:#fff8e8;font-size:10pt;color:#543b13}.katex-display{overflow-x:auto;overflow-y:hidden}' + (draftWatermark ? 'body::before{content:"UNVERIFIED DRAFT";position:fixed;z-index:9999;top:42%;left:8%;width:84%;text-align:center;font-size:52pt;font-weight:700;letter-spacing:4px;color:rgba(180,0,0,.16);transform:rotate(-32deg);pointer-events:none;}' : '') + '</style></head><body>' + (draftWatermark ? '<div class="draft-watermark">UNVERIFIED DRAFT</div>' : '') + '<h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(subtitle) + '</p>' + body + key + '</body></html>';
}
