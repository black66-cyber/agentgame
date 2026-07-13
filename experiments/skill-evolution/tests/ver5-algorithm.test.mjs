import assert from "node:assert/strict";
import test from "node:test";
import { rankSkillsByPower, scoreSkillAgainstTask } from "../../../server/services/runtime/skill-match.service.js";
import { compareEvolutionValue, computeSkillExecutionValue, ensureVer5SkillSchema, evaluateSkillCandidate, validateSkillSchema } from "../../../server/services/trace/skill-value-gate.service.js";

test("ver5 matcher enforces must-trigger activation before semantic ranking", () => {
  const goal = "安排明天的会议日程，避开午休和固定事件";
  const calendar = skill({
    id: "calendar",
    name: "Calendar Scheduler",
    description: "Schedule meetings around fixed events and lunch constraints.",
    tags: ["schedule", "calendar"],
    must_trigger_tags: ["schedule"],
  });
  const presentation = skill({
    id: "presentation",
    name: "Meeting Presentation",
    description: "Create meeting slides and presentation notes.",
    tags: ["presentation"],
    must_trigger_tags: ["presentation"],
    algorithm_metadata: { phi_last: 1 },
  });
  const ranked = rankSkillsByPower(goal, [presentation, calendar]);

  assert.equal(scoreSkillAgainstTask(goal, presentation).activation_pass, false);
  assert.equal(ranked[0].skill.id, "calendar");
  assert.ok(ranked[0].match.power > 0);
});

test("ver5 Power includes the most recent execution-value prior", () => {
  const goal = "extract structured table records from a document";
  const low = skill({ id: "low", algorithm_metadata: { value_last: 0.2 } });
  const high = skill({ id: "high", algorithm_metadata: { value_last: 0.9 } });
  const ranked = rankSkillsByPower(goal, [low, high]);

  assert.equal(ranked[0].skill.id, "high");
  assert.ok(ranked[0].match.value_prior > ranked[1].match.value_prior);
});

test("ver5 candidate patch gate requires template validity and feedback-grounded patch score", () => {
  const stable = skill({
    id: "calendar",
    name: "Calendar Scheduler",
    description: "Schedule meetings around constraints.",
    tags: ["schedule", "calendar"],
    content: ensureVer5SkillSchema("# Calendar Scheduler\n\n## Purpose\n\nSchedule meetings around constraints.\n", {
      id: "calendar",
      name: "Calendar Scheduler",
      description: "Schedule meetings around constraints.",
      activation_condition: "Use for calendar scheduling tasks.",
    }),
    algorithm_metadata: { last_candidate_patch_score: 0.1 },
  });
  const candidate = {
    ...stable,
    id: "candidate",
    content: `${stable.content}\n## Conditional Rule\n\n- When requests exceed the daily cap, use daily_cap as the unscheduled reason.\n`,
  };
  const gate = evaluateSkillCandidate({
    goal: "schedule calendar requests with a daily meeting cap",
    stableSkill: stable,
    candidateSkill: candidate,
    feedbackText: "When requests exceed the daily cap, use daily_cap as the unscheduled reason.",
  });

  assert.equal(validateSkillSchema(candidate.content).valid, true);
  assert.equal(gate.schema.valid, true);
  assert.ok(gate.alignment > 0.8);
  assert.ok(gate.generalization > 0.8);
  assert.ok(gate.patch_score > gate.baseline_patch_score);
  assert.equal(gate.pass, true);
});

test("execution value uses grader quality plus relative time and token costs", () => {
  const before = computeSkillExecutionValue({
    quality: 0.6,
    runtime: 10,
    tokenCost: 100,
    baselineRuntime: 10,
    baselineTokenCost: 100,
    alpha: 1,
    epsilon: 1e-6,
  });
  const after = computeSkillExecutionValue({
    quality: 0.8,
    runtime: 5,
    tokenCost: 50,
    baselineRuntime: 10,
    baselineTokenCost: 100,
    alpha: 1,
    epsilon: 1e-6,
  });
  const comparison = compareEvolutionValue({ beforeValueGate: before, afterValueGate: after });

  assert.equal(before.Q, 0.6);
  assert.equal(after.Q, 0.8);
  assert.ok(after.V > before.V);
  assert.ok(comparison.quality_delta > 0);
  assert.ok(comparison.time_delta > 0);
  assert.ok(comparison.token_delta > 0);
});

function skill(patch = {}) {
  return {
    id: "document",
    name: "Document Table Extractor",
    description: "Extract structured table records from documents.",
    tags: ["document", "structure"],
    must_trigger_tags: [],
    activation_condition: "Use for document extraction.",
    content: "# Document Table Extractor\n\nExtract structured table records from documents.",
    quality_score: 0,
    algorithm_metadata: {},
    ...patch,
  };
}
