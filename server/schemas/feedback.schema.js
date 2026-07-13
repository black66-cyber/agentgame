export function normalizeFeedback(body) {
  return {
    rating: String(body.rating || "normal"),
    reasons: body.reasons || [],
    comment: String(body.comment || ""),
    source: String(body.source || "user"),
    is_explicit: body.is_explicit ?? true,
    checkpoint_status: String(body.checkpoint_status || "ready"),
    checkpoint_reasons: body.checkpoint_reasons || [],
    refinement_instructions: String(body.refinement_instructions || ""),
    accepted: typeof body.accepted === "boolean" ? body.accepted : undefined,
    evaluation_only: Boolean(body.evaluation_only),
    satisfaction_score: boundedNumber(body.satisfaction_score, 1, 5),
    grader_score: boundedNumber(body.grader_score ?? body.persona_decision?.grader_score, 0, 1),
    persona_decision: body.persona_decision && typeof body.persona_decision === "object" ? body.persona_decision : null,
  };
}

function boundedNumber(value, min, max) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return Math.max(min, Math.min(max, number));
}
