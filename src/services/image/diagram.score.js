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
