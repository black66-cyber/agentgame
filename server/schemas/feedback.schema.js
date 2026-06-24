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
  };
}

