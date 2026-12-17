import fs from 'node:fs/promises';
import path from 'node:path';
import { dbTransaction } from '../../database/index.js';
import { env } from '../../config/env.js';
import { internalId } from '../../utils/ids.js';
import { detectRawLatexInPdfText } from './auditor.js';

const METRICS = ['question_recall','verified_rate','transcription_agreement','solution_agreement','clean_math_rendering','figure_approval_rate','layout_clean'];
const clamp = value => Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 0));
const parseJson = (value, fallback = {}) => { try { return typeof value === 'string' ? JSON.parse(value) : (value ?? fallback); } catch { return fallback; } };
const mean = values => values.length ? clamp(values.reduce((sum, value) => sum + clamp(value), 0) / values.length) : 1;
const metricAverage = metrics => mean(METRICS.map(key => metrics[key]));
const metricMinimum = metrics => Math.min(...METRICS.map(key => metrics[key]));

function censusInventory(census, questions) {
  if (Array.isArray(census)) return { count: census.length, ids: new Set(census.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean)) };
  const source = census?.questions ?? census?.items ?? census?.questionIds;
  if (Array.isArray(source)) return { count: source.length, ids: new Set(source.map(item => typeof item === 'string' ? item : item?.id).filter(Boolean)) };
  const count = Number(census?.expectedCount ?? census?.totalQuestions ?? census?.total ?? census?.count);
  return { count: Number.isFinite(count) && count >= 0 ? count : questions.length, ids: null };
}

export function computeReleaseMetrics({ questions = [], census = null, audit = null, threshold = env.RELEASE_THRESHOLD ?? 0.90 } = {}) {
  if (!Array.isArray(questions)) throw new TypeError('questions must be an array.');
  const inventory = censusInventory(census, questions);
  const included = questions.filter(question => question.status !== 'rejected');
  const matched = inventory.ids
    ? included.filter(question => inventory.ids.has(question.id)).length
    : included.length;
  const questionRecall = inventory.count === 0 ? (included.length === 0 ? 1 : 0) : clamp(matched / inventory.count);
  const verified = questions.filter(question => question.status === 'verified');
  const signals = questions.map(question => parseJson(question.verification_signals_json ?? question.verificationSignals ?? question.signals, {}));
  const s1 = signals.map(signal => Number.isFinite(Number(signal.s1)) ? clamp(signal.s1) : 0);
  const s2 = signals.map(signal => Number.isFinite(Number(signal.s2)) ? clamp(signal.s2) : 0);
  const figureQuestions = questions.filter(question => Boolean(question.needs_diagram ?? question.requiresFigure ?? question.needsFigure));
  const figureApproved = figureQuestions.filter(question =>
    question.diagram_approval_status === 'approved' ||
    question.diagramApproved === true ||
    (question.diagram_approval_score !== undefined && Number(question.diagram_approval_score) >= (env.DIAGRAM_APPROVAL_THRESHOLD ?? 0.9))
  ).length;
  const issues = audit?.issues ?? audit?.report?.issues ?? [];
  const layoutFailure = issues.some(issue => /overflow|cutoff|clipped|truncat/i.test(String(issue.category ?? '') + ' ' + String(issue.description ?? '')));
  const layoutOk = audit?.layers?.C?.visual_ok ?? audit?.visual_ok ?? audit?.visualOk ?? audit?.layout_clean;
  const mathOk = audit?.layers?.F?.math_rendering_ok ?? audit?.math_rendering_ok ?? audit?.mathRenderingOk;
  const rawLatex = audit?.rawLatexDetected === true || audit?.raw_latex_detected === true ||
    (audit?.extractedText !== undefined && detectRawLatexInPdfText(audit.extractedText));
  const metrics = {
    question_recall: questionRecall,
    verified_rate: questions.length ? clamp(verified.length / questions.length) : 1,
    transcription_agreement: questions.length ? mean(s1) : 1,
    solution_agreement: questions.length ? mean(s2) : 1,
    clean_math_rendering: mathOk === true && !rawLatex ? 1 : 0,
    figure_approval_rate: figureQuestions.length ? clamp(figureApproved / figureQuestions.length) : 1,
    layout_clean: layoutOk === true && !layoutFailure ? 1 : 0
  };
  return { ...metrics, threshold: clamp(threshold), minimum: metricMinimum(metrics), average: metricAverage(metrics), passing: METRICS.every(key => metrics[key] >= threshold), failing: METRICS.filter(key => metrics[key] < threshold) };
}

function htmlEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
}

export function buildQualityCertificateHtml(report = {}) {
  const metrics = report.metrics ?? {};
  const rows = METRICS.map(key => '<tr><th>' + htmlEscape(key.replaceAll('_',' ')) + '</th><td>' + (clamp(metrics[key]) * 100).toFixed(1) + '%</td><td>' + (metrics[key] >= (report.threshold ?? 0.9) ? 'PASS' : 'REVIEW') + '</td></tr>').join('');
  const list = values => Array.isArray(values) && values.length ? values.slice(0, 12).map(value => '<li>' + htmlEscape(typeof value === 'object' ? JSON.stringify(value) : value) + '</li>').join('') + (values.length > 12 ? '<li>+' + (values.length - 12) + ' more</li>' : '') : '<li>None</li>';
  return '<!doctype html><html><head><meta charset="utf-8"><title>Quality Certificate</title><style>@page{size:A4;margin:14mm}body{font:10pt Arial,sans-serif;color:#17202a}h1{font-size:20pt;margin-bottom:4px}.meta{color:#475569}table{width:100%;border-collapse:collapse;margin:14px 0}th,td{border:1px solid #cbd5e1;padding:7px;text-align:left}th{background:#f1f5f9}section{margin-top:10px}h2{font-size:12pt;margin-bottom:4px}.status{font-size:14pt;font-weight:bold}</style></head><body><h1>PDF Quality Certificate</h1><p class="meta">Execution ' + htmlEscape(report.executionId) + ' · Generated ' + htmlEscape(report.generatedAt) + '</p><p class="status">Status: ' + htmlEscape(String(report.status ?? 'needs_review').toUpperCase()) + '</p><p>Release threshold: ' + (Number(report.threshold ?? .9) * 100).toFixed(0) + '% · Revision rounds: ' + Number(report.roundsRun ?? 0) + '</p><table><thead><tr><th>Metric</th><th>Score</th><th>Decision</th></tr></thead><tbody>' + rows + '</tbody></table><section><h2>Quarantined questions</h2><ul>' + list(report.quarantinedIds) + '</ul></section><section><h2>Source-error notes</h2><ul>' + list(report.sourceErrorNotes) + '</ul></section><section><h2>Independence level</h2><p>' + htmlEscape(report.independenceLevel ?? 'unknown') + '</p></section><section><h2>Models used</h2><ul>' + list(report.modelsUsed) + '</ul></section><p class="meta">This certificate reflects computed release checks for the attached execution artifacts.</p></body></html>';
}

function roundSnapshot(round, metrics, audit, compiled) {
  return { round, metrics, minimum: metrics.minimum, average: metrics.average, auditStatus: audit?.status ?? null, compiledPdfId: compiled?.id ?? null, at: new Date().toISOString() };
}

async function persistReleaseReport(executionId, report) {
  const values = [report.roundsRun, report.status, report.threshold, JSON.stringify(report.metrics), JSON.stringify(report.roundsHistory), JSON.stringify(report.quarantinedIds), JSON.stringify(report.sourceErrorNotes), report.independenceLevel, JSON.stringify(report.modelsUsed), report.reportPath, report.certificatePath, report.needsReviewPdfPath, report.answerKeyPath, report.draftWatermark ? 1 : 0];
  await dbTransaction(async tx => {
    const row = await tx.get('SELECT id FROM release_reports WHERE execution_id=? ORDER BY created_at DESC, id DESC LIMIT 1', [executionId]);
    if (row) {
      await tx.run(`UPDATE release_reports SET rounds_run=?,status=?,threshold=?,metrics_json=?,rounds_history_json=?,quarantined_ids_json=?,source_error_notes_json=?,independence_level=?,models_used_json=?,report_path=?,certificate_path=?,needs_review_pdf_path=?,answer_key_path=?,draft_watermark=?,updated_at=CURRENT_TIMESTAMP WHERE id=?`, [...values, row.id]);
    } else {
      await tx.run(`INSERT INTO release_reports (id,execution_id,rounds_run,status,threshold,metrics_json,rounds_history_json,quarantined_ids_json,source_error_notes_json,independence_level,models_used_json,report_path,certificate_path,needs_review_pdf_path,answer_key_path,draft_watermark) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [internalId('release'), executionId, ...values]);
    }
  });
}

export async function runReleaseLoop({ executionId, maxRounds = env.MAX_RELEASE_ROUNDS ?? 3, threshold = env.RELEASE_THRESHOLD ?? 0.90, compileFn, auditFn, repairFn, questions = [], census = null, quarantinedIds = [], sourceErrorNotes = [], independenceLevel = 'unknown', modelsUsed = [], answerKeyPath = null, reportDir } = {}) {
  if (!executionId || typeof compileFn !== 'function' || typeof auditFn !== 'function') throw new TypeError('executionId, compileFn and auditFn are required.');
  const roundsLimit = Math.max(0, Math.min(3, Number.isInteger(Number(maxRounds)) ? Number(maxRounds) : 3));
  const safeThreshold = clamp(threshold);
  const roundsHistory = [];
  let currentQuestions = questions;
  let currentCensus = census;
  let compiled = null;
  let audit = null;
  let metrics = null;
  let stopReason = null;
  let controllerError = null;
  let roundsRun = 0;

  for (let round = 0; round <= roundsLimit; round++) {
    try {
      compiled = await compileFn({ executionId, round, draftWatermark: false, questions: currentQuestions, census: currentCensus });
      if (compiled?.questions) currentQuestions = compiled.questions;
      if (compiled?.census !== undefined) currentCensus = compiled.census;
      audit = await auditFn({ executionId, round, compiled, previousAudit: audit });
      if (audit?.questions) currentQuestions = audit.questions;
      metrics = computeReleaseMetrics({ questions: currentQuestions, census: currentCensus, audit, threshold: safeThreshold });
      roundsRun = round;
      roundsHistory.push(roundSnapshot(round, metrics, audit, compiled));
    } catch (error) {
      if (error instanceof Error && (error.name === 'AllKeysExhaustedError' || error.code === 'AI_KEYS_EXHAUSTED' || error.code === 'QUOTA_BUDGET_EXHAUSTED')) {
        stopReason = error.code ?? error.name;
      } else {
        controllerError = { name: error?.name ?? 'Error', message: String(error?.message ?? error).slice(0, 1000) };
        stopReason = 'compile_or_audit_error';
      }
      break;
    }

    if (metrics.question_recall < safeThreshold) {
      stopReason = 'question_recall_below_threshold';
      break;
    }
    if (metrics.passing || round === roundsLimit) break;
    if (typeof repairFn !== 'function') { stopReason = 'repair_unavailable'; break; }

    let repair;
    try {
      repair = await repairFn({ executionId, round: round + 1, failingMetrics: metrics.failing, metrics, questions: currentQuestions, census: currentCensus, audit, compiled });
    } catch (error) {
      if (error?.name === 'AllKeysExhaustedError' || error?.code === 'AI_KEYS_EXHAUSTED' || error?.code === 'QUOTA_BUDGET_EXHAUSTED') { stopReason = error.code ?? error.name; break; }
      throw error;
    }
    if (repair?.questions) currentQuestions = repair.questions;
    if (repair?.census !== undefined) currentCensus = repair.census;
    if (repair?.modelsUsed) modelsUsed = [...new Set([...modelsUsed, ...repair.modelsUsed])];
    if (repair?.stop === true) { stopReason = repair.reason ?? 'repair_budget_exhausted'; break; }

    // The next iteration recompiles and audits the targeted repair output.
    const previous = roundsHistory.at(-1);
    if (repair?.noOp === true) { stopReason = 'repair_noop'; break; }
    if (repair?.metrics) {
      const nextMin = metricMinimum(repair.metrics);
      const nextAvg = metricAverage(repair.metrics);
      if (nextMin <= previous.minimum && nextAvg <= previous.average) { stopReason = 'repair_did_not_improve'; break; }
    }
  }

  if (!metrics) metrics = computeReleaseMetrics({ questions: currentQuestions, census: currentCensus, audit, threshold: safeThreshold });
  let status = metrics.question_recall < safeThreshold ? 'blocked' : (metrics.passing && !controllerError ? 'released' : 'needs_review');
  const draftWatermark = status !== 'released';
  if (draftWatermark && compiled) {
    // Recompile the final artifact with the permanent per-page watermark after the release decision.
    try {
      compiled = await compileFn({ executionId, round: roundsRun, draftWatermark: true, questions: currentQuestions, census: currentCensus, finalWatermarked: true });
    } catch (error) {
      controllerError = { name: error?.name ?? 'Error', message: String(error?.message ?? error).slice(0, 1000) };
      stopReason = 'watermarked_compile_failed';
      compiled = null;
    }
  }
  const dir = path.resolve(reportDir ?? process.cwd(), 'storage/generated', String(executionId));
  await fs.mkdir(dir, { recursive: true });
  const reportPath = path.join(dir, 'release_report.json');
  const certificatePath = path.join(dir, 'quality_certificate.html');
  const finalQuarantinedIds = currentQuestions.length ? currentQuestions.filter(question => ['needs_review','source_error_suspected'].includes(question.status)).map(question => question.id) : quarantinedIds;
  const finalSourceErrorNotes = currentQuestions.length ? currentQuestions.filter(question => question.status === 'source_error_suspected' && question.source_error_note).map(question => ({ questionId: question.id, note: question.source_error_note })) : sourceErrorNotes;
  const report = {
    executionId, status, threshold: safeThreshold, roundsRun, roundsHistory, metrics: Object.fromEntries(METRICS.map(key => [key, metrics[key]])),
    quarantinedIds: finalQuarantinedIds, sourceErrorNotes: finalSourceErrorNotes, independenceLevel, modelsUsed, reportPath, certificatePath,
    needsReviewPdfPath: compiled?.needsReviewPdfPath ?? null, answerKeyPath: answerKeyPath ?? compiled?.answerKeyPath ?? null,
    draftWatermark, stopReason, controllerError, generatedAt: new Date().toISOString()
  };
  await fs.writeFile(reportPath, JSON.stringify(report, null, 2), { encoding: 'utf8', mode: 0o600 });
  await fs.writeFile(certificatePath, buildQualityCertificateHtml(report), { encoding: 'utf8', mode: 0o600 });
  await persistReleaseReport(executionId, report);
  return { ...report, compiled, audit, metrics, questions: currentQuestions };
}

export const RELEASE_METRICS = METRICS;
