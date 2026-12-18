import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { env } from '../../config/env.js';
import { dbGet, dbAll, dbRun } from '../../database/index.js';
import { internalId } from '../../utils/ids.js';
import { safeJsonParse, json } from '../../utils/json.js';
import { isPdfFile } from '../../utils/files.js';
import { buildPrintableHtml, buildPureNodePdf } from './pdf.pure.js';
import { latexToUnicode } from '../../utils/math.js';
import { sanitizeSvg } from '../image/diagram.router.js';
import { logger } from '../logger.js';

async function renderHtmlToPdf(htmlPath, pdfPath) {
  let browser;
  try {
    let chromium;
    try { ({ chromium } = await import('playwright')); }
    catch { ({ chromium } = await import('playwright-core')); }
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 1800 } });
    await page.goto(`file://${path.resolve(htmlPath)}`, { waitUntil: 'load', timeout: 30000 });
    await page.emulateMedia({ media: 'print' });
    await page.evaluate(() => document.fonts.ready);
    await page.pdf({ path: pdfPath, format: 'A4', printBackground: true, preferCSSPageSize: true, margin: { top: '0', right: '0', bottom: '0', left: '0' } });
    return 'playwright';
  } finally { await browser?.close().catch(() => {}); }
}

export async function compileUnifiedPdf({ executionId, includeAnswerKey = false, questionStatuses = ['verified'], includeFallbackDiagrams, draftWatermark = false, answerKeyOnly = false, title = '', subtitle = '', kicker = '', artifactSuffix = '', outputDir = path.resolve(process.cwd(), 'storage/generated') } = {}) {
  if (!executionId) throw new TypeError('executionId is required.');
  if (!env.ENABLE_PDF_COMPILATION) throw new Error('PDF compilation is disabled by configuration.');
  const execution = await dbGet('SELECT id, topic, chapter FROM executions WHERE id=?', [executionId]);
  if (!execution) throw new Error('EXECUTION_NOT_FOUND');
  const statuses = Array.isArray(questionStatuses) && questionStatuses.length ? questionStatuses : ['verified'];
  const fallbackDiagramsEnabled = includeFallbackDiagrams ?? statuses.includes('needs_review');
  const questions = await dbAll(`SELECT q.* FROM questions q LEFT JOIN uploaded_files f ON f.id=q.source_file_id WHERE q.execution_id=? AND q.status IN (${statuses.map(() => '?').join(',')}) ORDER BY COALESCE(f.created_at, q.created_at), COALESCE(q.source_page_start, q.source_page, 2147483647), q.id`, [executionId, ...statuses]);
  const cleanTitle = title || `${execution.chapter || execution.topic || 'JEE'} — Question Bank`;
  const diagramRows = await dbAll(`SELECT * FROM diagrams WHERE execution_id=? ORDER BY created_at, id`, [executionId]);
  const threshold = env.DIAGRAM_APPROVAL_THRESHOLD;
  const questionIds = new Set(questions.map(question => question.id));
  const eligibleRows = diagramRows.filter(diagram => diagram.question_id && questionIds.has(diagram.question_id));
  const approvedByQuestion = new Map();
  for (const diagram of eligibleRows) {
    if (diagram.approval_status === 'approved' && Number(diagram.approval_score) >= threshold && diagram.svg_path && !approvedByQuestion.has(diagram.question_id)) approvedByQuestion.set(diagram.question_id, diagram);
  }
  const approved = [...approvedByQuestion.values()];
  const unapprovedDiagramQuestionIds = [...new Set([
    ...eligibleRows.map(d => d.question_id).filter(questionId => !approvedByQuestion.has(questionId)),
    ...questions.filter(question => question.needs_diagram && !approvedByQuestion.has(question.id)).map(question => question.id)
  ])];
  const svgByDiagramId = {};
  for (const diagram of approved) {
    const source = await fs.readFile(path.resolve(diagram.svg_path), 'utf8');
    svgByDiagramId[diagram.id] = sanitizeSvg(source);
  }
  const fallbackByQuestion = new Map();
  if (fallbackDiagramsEnabled) {
    for (const diagram of eligibleRows) {
      if (!approvedByQuestion.has(diagram.question_id)) fallbackByQuestion.set(diagram.question_id, diagram);
    }
  }
  for (const diagram of fallbackByQuestion.values()) {
    const cropPath = diagram.cleaned_crop_path || diagram.crop_path;
    if (cropPath) {
      try {
        const crop = await fs.readFile(path.resolve(cropPath));
        svgByDiagramId[diagram.id] = '<img src="data:image/png;base64,' + crop.toString('base64') + '" alt="Question diagram" />';
        continue;
      } catch { /* Fall back to the SVG when a crop is missing or unreadable. */ }
    }
    if (diagram.svg_path) {
      try {
        svgByDiagramId[diagram.id] = sanitizeSvg(await fs.readFile(path.resolve(diagram.svg_path), 'utf8'));
      } catch { /* No usable fallback diagram is available. */ }
    }
  }
  const items = questions.map(q => {
    const preferredStem = [q.statement_plain, q.question_text]
      .filter(value => typeof value === 'string' && value.trim())
      .sort((a, b) => b.trim().length - a.trim().length)[0] || q.latex_text || '';
    const hasMathDelimiters = String(preferredStem).includes('$') || String(preferredStem).includes('\\(');
    const statement = hasMathDelimiters ? preferredStem : latexToUnicode(preferredStem);
    const diagram = approvedByQuestion.get(q.id) || fallbackByQuestion.get(q.id);
    const hasEmbeddedDiagram = diagram && Object.prototype.hasOwnProperty.call(svgByDiagramId, diagram.id);
    return { ...q, statement_plain: statement, options: safeJsonParse(q.options_json, []), diagram_id: hasEmbeddedDiagram ? diagram.id : null, diagram_svg_path: diagram?.svg_path ?? null };
  });
  const markers = questions.map(q => `QUESTION_MARKER:${q.id}`);
  const manifest = {
    executionId, questionStatuses: statuses, draftWatermark: Boolean(draftWatermark), answerKeyOnly: Boolean(answerKeyOnly), expectedQuestionIds: questions.map(q => q.id), expectedQuestionMarkers: markers,
    expectedApprovedDiagramIds: approved.map(d => d.id), unapprovedDiagramQuestionIds,
    diagramApprovalThreshold: threshold, includeAnswerKey: Boolean(includeAnswerKey)
  };
  const id = internalId('pdf');
  const outDir = path.resolve(outputDir);
  await fs.mkdir(outDir, { recursive: true });
  const suffix = artifactSuffix ? '-' + String(artifactSuffix).replace(/[^a-z0-9_-]/gi, '') : '';
  const htmlPath = path.join(outDir, `${id}${suffix}.html`);
  const pdfPath = path.join(outDir, `${id}${suffix}.pdf`);
  const html = buildPrintableHtml({ title: cleanTitle, subtitle, kicker, items, svgByDiagramId, includeAnswerKey, draftWatermark, answerKeyOnly });
  await fs.writeFile(htmlPath, html, { encoding: 'utf8', mode: 0o600 });
  let renderer = 'playwright';
  try { await renderHtmlToPdf(htmlPath, pdfPath); }
  catch (error) {
    if (approved.length) throw new Error(`CHROMIUM_REQUIRED_FOR_APPROVED_DIAGRAMS: ${error.message}`);
    renderer = 'pure-node';
    logger.warn({ err: error, executionId }, 'Chromium PDF rendering unavailable; using pure-Node PDF fallback');
    const pdfItems = items.map(item => ({ ...item, solution_text: item.solution_text }));
    await fs.writeFile(pdfPath, buildPureNodePdf({ title: cleanTitle, subtitle, items: pdfItems, includeAnswerKey, draftWatermark, answerKeyOnly }), { mode: 0o600 });
  }
  if (!(await isPdfFile(pdfPath))) throw new Error('PDF_COMPILATION_OUTPUT_INVALID');
  const bytes = await fs.readFile(pdfPath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const info = { ...manifest, renderer, sha256, generatedAt: new Date().toISOString() };
  await dbRun(`INSERT INTO compiled_pdfs (id,execution_id,file_path,html_path,sha256,page_count,question_count,diagram_count,manifest_json,qa_status)
    VALUES (?,?,?,?,?,0,?,?,?,'pending')`, [id, executionId, pdfPath, htmlPath, sha256, questions.length, approved.length, json(info)]);
  return { id, executionId, pdfPath, htmlPath, sha256, renderer, questionCount: questions.length, diagramCount: approved.length, manifest: info };
}
