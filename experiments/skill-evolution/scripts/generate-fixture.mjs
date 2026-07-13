#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const output = path.resolve(readArg("output") || "/tmp/skill-evolution-fixture.jsonl");
const rng = mulberry32(20260628);
const observations = [];
const start = Date.parse("2026-06-01T00:00:00.000Z");

for (let replicate = 1; replicate <= 3; replicate += 1) {
  for (const arm of ["evolution", "frozen"]) {
    for (const split of ["online_seen", "heldout_transfer"]) {
      for (let roundIndex = 1; roundIndex <= 6; roundIndex += 1) {
        for (let taskIndex = 1; taskIndex <= 4; taskIndex += 1) {
          for (let subtaskIndex = 1; subtaskIndex <= 3; subtaskIndex += 1) {
            const evolutionGain = arm === "evolution" ? (roundIndex - 1) * (split === "online_seen" ? 0.075 : 0.045) : 0;
            const baseAcceptance = 0.48 + evolutionGain;
            const needsRepair = rng() > Math.min(0.94, baseAcceptance);
            const repairCount = needsRepair ? (arm === "evolution" && roundIndex >= 4 ? 1 : rng() > 0.45 ? 2 : 1) : 0;
            const totalAttempts = repairCount + 1;
            for (let attemptIndex = 1; attemptIndex <= totalAttempts; attemptIndex += 1) {
              const finalAttempt = attemptIndex === totalAttempts;
              const accepted = finalAttempt && (!needsRepair || rng() < Math.min(0.97, baseAcceptance + 0.3));
              const runtime = 18 + rng() * 5 + (arm === "evolution" ? roundIndex * 0.45 : 0);
              const timestamp = new Date(start + (((replicate * 10000 + roundIndex * 1000 + taskIndex * 100 + subtaskIndex * 10 + attemptIndex) * 60) * 1000));
              observations.push({
                schema_version: "1.0",
                experiment_id: "synthetic-pipeline-check",
                arm,
                replicate,
                round_index: roundIndex,
                split,
                task_index: taskIndex,
                task_id: `${arm}-r${replicate}-round${roundIndex}-task${taskIndex}`,
                benchmark_task_id: `fixture_task_${taskIndex}`,
                subtask_id: `subtask_${subtaskIndex}`,
                subtask_index: subtaskIndex,
                attempt_index: attemptIndex,
                execution_id: `execution_${observations.length + 1}`,
                feedback_id: `feedback_${observations.length + 1}`,
                execution_success: finalAttempt ? rng() < Math.min(0.99, 0.72 + evolutionGain) : rng() < 0.82,
                accepted,
                repair_triggered: !accepted && attemptIndex < totalAttempts,
                runtime_seconds: Math.round(runtime * 100) / 100,
                grader_score: accepted ? 0.9 + rng() * 0.09 : 0.45 + rng() * 0.35,
                satisfaction_score: accepted ? (rng() > 0.35 ? 5 : 4) : (rng() > 0.5 ? 2 : 1),
                recommended_skill_ids: ["skill_productivity", "skill_structured_output", "skill_review"],
                system_top1_skill_id: "skill_productivity",
                selected_skill_id: rng() < Math.min(0.98, 0.62 + evolutionGain) ? "skill_productivity" : "skill_structured_output",
                selected_skill_rank: null,
                skill_version: arm === "evolution" ? roundIndex : 1,
                evaluation_only: split === "heldout_transfer",
                task_final_accepted: finalAttempt && subtaskIndex === 3 ? accepted : null,
                started_at: timestamp.toISOString(),
                ended_at: new Date(timestamp.getTime() + runtime * 1000).toISOString(),
                metadata: { synthetic: true },
              });
              const current = observations.at(-1);
              current.selected_skill_rank = current.recommended_skill_ids.indexOf(current.selected_skill_id) + 1;
            }
          }
        }
      }
    }
  }
}

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${observations.map((row) => JSON.stringify(row)).join("\n")}\n`);
console.log(`Wrote ${observations.length} synthetic observations to ${output}`);

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

function mulberry32(seed) {
  return () => {
    let value = seed += 0x6D2B79F5;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

