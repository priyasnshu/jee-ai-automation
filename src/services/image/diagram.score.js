export const DIAGRAM_SCORE_WEIGHTS = Object.freeze({
  geometric_structure: 0.25,
  scientific_correctness: 0.25,
  labels_and_annotations: 0.20,
  question_consistency: 0.20,
  visual_quality: 0.10
});
const clamp = value => Number.isFinite(Number(value)) ? Math.max(0, Math.min(1, Number(value))) : 0;

/** Pure rubric evaluator; hard failures always override the weighted score. */
export function scoreDiagramRubric(rubric = {}, hardFailures = [], threshold = 0.9) {
  // Normalize floating-point summation noise so exact rubric totals remain stable in storage and tests.
  const weighted = Math.round(Object.entries(DIAGRAM_SCORE_WEIGHTS).reduce((sum, [key, weight]) => sum + clamp(rubric?.[key]) * weight, 0) * 10000) / 10000;
  const failures = Array.isArray(hardFailures) ? hardFailures : [{ rule_id: 'invalid_hard_failures_payload' }];
  const normalizedThreshold = Number.isFinite(Number(threshold)) ? Math.max(0, Math.min(1, Number(threshold))) : 0.9;
  return { weighted, score: weighted, approved: weighted >= normalizedThreshold && failures.length === 0, threshold: normalizedThreshold, hardFailureCount: failures.length };
}

const normalizeDiagramLabel = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/[\s{}]/g, '').replace(/[′’]/g, "'");
function labelPresent(label, labels) {
  const expected = normalizeDiagramLabel(label);
  return labels.some(value => normalizeDiagramLabel(typeof value === 'object' ? value.text ?? value.label : value) === expected);
}

/** Extract conservative, diagram-relevant labels from the question stem plus explicit OCR requirements. */
export function deriveRequiredDiagramLabels(stemText = '', explicitLabels = []) {
  if (!Array.isArray(explicitLabels)) throw new TypeError('explicitLabels must be an array.');
  const source = String(stemText ?? '');
  const labels = [...explicitLabels.map(value => String(typeof value === 'object' ? value.text ?? value.label ?? '' : value).trim()).filter(Boolean)];
  for (const match of source.matchAll(/(?:∠|\bangle\s+)([A-Z]{2,3})/gi)) labels.push('∠' + match[1].toUpperCase());
  for (const match of source.matchAll(/\b[A-Za-z]\s*=\s*[-+]?\d+(?:\.\d+)?/g)) labels.push(match[0].replace(/\s+/g, ''));
  for (const match of source.matchAll(/\b\d+(?:\.\d+)?\s*(?:°|deg)(?=\s|$|[,.;])/gi)) labels.push(match[0].replace(/\s+/g, ''));
  for (const match of source.matchAll(/\b(?:smooth|rough|frictionless)\b/gi)) labels.push(match[0]);
  const seen = new Set();
  return labels.filter(label => {
    const key = normalizeDiagramLabel(label);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function hasAngleOrValueConflict(required, observed) {
  const expected = normalizeDiagramLabel(required);
  return observed.some(value => {
    const actual = normalizeDiagramLabel(typeof value === 'object' ? value.text ?? value.label : value);
    if (actual === expected) return false;
    const angle = expected.match(/(?:∠|angle)([a-z0-9]+)/);
    const seenAngle = actual.match(/(?:∠|angle)([a-z0-9]+)/);
    if (angle && seenAngle && angle[1] !== seenAngle[1]) return true;
    const numeric = expected.match(/-?\d+(?:\.\d+)?(?:°|deg)?/);
    const seenNumeric = actual.match(/-?\d+(?:\.\d+)?(?:°|deg)?/);
    return Boolean(numeric && seenNumeric && numeric[0] !== seenNumeric[0] && actual.includes(expected.replace(numeric[0], '')));
  });
}

/** Computed diagram approval: OCR and image evidence are hard gates; model rubric is advisory only. */
export function evaluateDiagramGateV2({
  rubric = {}, requiredLabels = [], ocrLabels = [], cleanedOcrLabels,
  stemText = '', renderMode = 'faithful_crop', edgeOverlapScore = null,
  threshold = 0.9
} = {}) {
  if (!Array.isArray(requiredLabels) || !Array.isArray(ocrLabels)) throw new TypeError('requiredLabels and ocrLabels must be arrays.');
  const hardFailures = [];
  const labelLossFlags = [];
  const outputOcrLabels = renderMode === 'cleaned_crop' && Array.isArray(cleanedOcrLabels) ? cleanedOcrLabels : ocrLabels;
  const wrongValues = requiredLabels.filter(label => hasAngleOrValueConflict(label, outputOcrLabels));
  for (const label of wrongValues) hardFailures.push({ rule_id: 'wrong_angle_or_value', label: String(label), severity: 'critical' });
  const missing = requiredLabels.filter(label =>
    !labelPresent(label, outputOcrLabels) &&
    !wrongValues.includes(label) &&
    !(renderMode === 'cleaned_crop' && normalizeDiagramLabel(stemText).includes(normalizeDiagramLabel(label)))
  );
  for (const label of missing) hardFailures.push({ rule_id: 'missing_required_label', label: String(label), severity: 'critical' });
  if (renderMode === 'cleaned_crop' && !Array.isArray(cleanedOcrLabels)) {
    hardFailures.push({ rule_id: 'cleaned_crop_ocr_unavailable', severity: 'critical' });
  }
  if (renderMode === 'cleaned_crop' && Array.isArray(cleanedOcrLabels)) {
    const removed = requiredLabels.filter(label =>
      labelPresent(label, ocrLabels) &&
      !labelPresent(label, cleanedOcrLabels) &&
      !normalizeDiagramLabel(stemText).includes(normalizeDiagramLabel(label))
    );
    for (const label of removed) labelLossFlags.push({ flag: 'cleaned_label_removed', label: String(label) });
  }
  if (renderMode === 'svg_redraw' && !(Number(edgeOverlapScore) >= 0.70)) {
    hardFailures.push({ rule_id: 'svg_edge_overlap_below_threshold', score: Number(edgeOverlapScore) || 0, minimum: 0.70, severity: 'critical' });
  }
  const score = scoreDiagramRubric(rubric, hardFailures, threshold);
  const needsReview = hardFailures.length > 0 || labelLossFlags.length > 0 || !score.approved;
  return {
    ...score,
    approved: score.approved && labelLossFlags.length === 0,
    needsReview,
    hardFailures,
    missingRequiredLabels: missing.map(String),
    labelLossFlags,
    labelLossFlagIds: [...new Set(labelLossFlags.map(item => item.flag))],
    renderMode,
    edgeOverlapScore: edgeOverlapScore == null ? null : Math.max(0, Math.min(1, Number(edgeOverlapScore) || 0))
  };
}

/** Evaluate crop candidates in source-fidelity order; SVG is never preferred over an approved crop. */
export function selectDiagramCandidateV2({
  candidates = [], requiredLabels = [], stemText = '', rubric = {}, threshold = 0.9
} = {}) {
  if (!Array.isArray(candidates)) throw new TypeError('candidates must be an array.');
  const order = ['faithful_crop', 'cleaned_crop', 'svg_redraw'];
  const evaluated = [];
  for (const mode of order) {
    const candidate = candidates.find(item => item?.renderMode === mode);
    if (!candidate) continue;
    const gate = evaluateDiagramGateV2({
      rubric: candidate.rubric ?? rubric,
      requiredLabels,
      ocrLabels: candidate.ocrLabels ?? [],
      cleanedOcrLabels: candidate.cleanedOcrLabels,
      stemText,
      renderMode: mode,
      edgeOverlapScore: candidate.edgeOverlapScore,
      threshold
    });
    const result = { ...candidate, ...gate, renderMode: mode };
    evaluated.push(result);
    if (gate.approved) return { ...result, selected: true, candidatesEvaluated: evaluated };
  }
  return {
    ...(evaluated.at(-1) ?? {}),
    selected: false,
    approved: false,
    needsReview: true,
    renderMode: evaluated.at(-1)?.renderMode ?? null,
    candidatesEvaluated: evaluated
  };
}
