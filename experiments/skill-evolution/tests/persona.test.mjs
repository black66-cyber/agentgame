import assert from "node:assert/strict";
import test from "node:test";
import { buildPersonaFeedback, worstCriterion } from "../scripts/lib/persona.mjs";

test("strict persona accepts a high official grader score", () => {
  const feedback = buildPersonaFeedback({
    persona: { accept_threshold: 0.9 },
    grader: { overall_score: 0.94, coverage: 1, exact_format: 0.88 },
  });
  assert.equal(feedback.accepted, true);
  assert.equal(feedback.rating, "normal");
  assert.equal(feedback.checkpoint_status, "ready");
  assert.equal(feedback.satisfaction_score, 4);
});

test("persona rejects and targets the lowest grader criterion", () => {
  const feedback = buildPersonaFeedback({
    persona: { accept_threshold: 0.9 },
    grader: { overall_score: 0.72, coverage: 0.9, exact_format: 0.4, content: 0.85 },
    evaluationOnly: true,
  });
  assert.equal(feedback.accepted, false);
  assert.equal(feedback.evaluation_only, true);
  assert.match(feedback.refinement_instructions, /exact_format/);
  assert.equal(feedback.persona_decision.worst_criterion.name, "exact_format");
});

test("hard constraints override a passing numeric score", () => {
  const feedback = buildPersonaFeedback({
    persona: { accept_threshold: 0.85, hard_constraint_policy: "reject_on_any_hard_constraint_failure" },
    grader: { overall_score: 0.96, hard_constraint_pass: false, soft_score: 1 },
  });
  assert.equal(feedback.accepted, false);
  assert.equal(feedback.persona_decision.hard_failure, true);
  assert.match(feedback.refinement_instructions, /hard-constraint/);
});

test("worst criterion ignores overall score and text fields", () => {
  assert.deepEqual(worstCriterion({ overall_score: 0.5, error: "x", a: 0.8, b: 0.3 }), { name: "b", score: 0.3 });
});

