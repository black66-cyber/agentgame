export function buildPersonaFeedback({ persona, grader, evaluationOnly = false }) {
  if (!persona || !Number.isFinite(Number(persona.accept_threshold))) {
    throw new Error("persona.accept_threshold must be a number");
  }
  if (!grader || typeof grader !== "object") throw new Error("grader result must be an object");
  const score = overallScore(grader);
  const hardFailure = hasHardFailure(persona, grader);
  const accepted = !hardFailure && score >= Number(persona.accept_threshold);
  const worst = worstCriterion(grader);
  return {
    rating: accepted ? (score >= 0.95 ? "good" : "normal") : "bad",
    accepted,
    source: "persona_simulator",
    is_explicit: true,
    checkpoint_status: accepted ? "ready" : "not_ready",
    checkpoint_reasons: accepted ? [] : [hardFailure ? "hard_constraint_failure" : worst?.name || "grader_below_threshold"],
    comment: accepted
      ? `Accepted by persona at grader score ${round(score)}.`
      : `Rejected by persona: ${hardFailure ? "a hard constraint failed" : `grader score ${round(score)} is below ${persona.accept_threshold}`}.`,
    refinement_instructions: accepted ? "" : refinementFor(worst, hardFailure),
    evaluation_only: Boolean(evaluationOnly),
    satisfaction_score: satisfactionScore(score, accepted),
    persona_decision: {
      grader_score: round(score),
      accept_threshold: Number(persona.accept_threshold),
      hard_failure: hardFailure,
      worst_criterion: worst,
    },
  };
}

export function worstCriterion(grader) {
  const ignored = new Set(["overall_score", "score", "total_score", "hard_constraint_pass", "hard_constraints_pass", "error", "warning"]);
  const candidates = Object.entries(grader)
    .filter(([name, value]) => !ignored.has(name) && Number.isFinite(Number(value)))
    .map(([name, value]) => ({ name, score: Number(value) }))
    .sort((a, b) => a.score - b.score || a.name.localeCompare(b.name));
  return candidates[0] || null;
}

function overallScore(grader) {
  for (const key of ["overall_score", "score", "total_score"]) {
    if (Number.isFinite(Number(grader[key]))) return clamp(Number(grader[key]));
  }
  const criteria = Object.entries(grader)
    .filter(([name, value]) => !["error", "warning"].includes(name) && Number.isFinite(Number(value)))
    .map(([, value]) => Number(value));
  if (!criteria.length) return 0;
  return clamp(criteria.reduce((total, value) => total + value, 0) / criteria.length);
}

function hasHardFailure(persona, grader) {
  if (grader.hard_constraint_pass === false || grader.hard_constraints_pass === false) return true;
  if (Number(grader.hard_constraint_violations || 0) > 0) return true;
  return persona.hard_constraint_policy === "reject_on_any_hard_constraint_failure"
    && (grader.error || Number(grader.overall_score) === 0);
}

function refinementFor(worst, hardFailure) {
  if (hardFailure) return "Repair the reported hard-constraint violation first; keep all already valid outputs unchanged.";
  if (!worst) return "Inspect the official grader failure and repair only the unmet output requirement.";
  return `Improve criterion '${worst.name}' (current score ${round(worst.score)}); preserve criteria that already pass.`;
}

function satisfactionScore(score, accepted) {
  if (accepted && score >= 0.95) return 5;
  if (accepted) return 4;
  if (score >= 0.7) return 3;
  if (score >= 0.4) return 2;
  return 1;
}

function clamp(value) {
  return Math.max(0, Math.min(1, value));
}

function round(value) {
  return Math.round(Number(value) * 10000) / 10000;
}

