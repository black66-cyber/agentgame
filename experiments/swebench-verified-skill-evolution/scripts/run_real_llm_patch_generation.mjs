#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { env as projectEnv } from "../../../server/config/env.js";
import { createLlmAdapter } from "../../../server/adapters/llm.adapter.js";
import { validateSkillSchema } from "../../../server/services/trace/skill-value-gate.service.js";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const VENV_PY = path.join(ROOT, ".venv", "bin", "python");
const INSTANCE_COUNT = Number(arg("--instance-count") || 10);
const INSTANCE_IDS = (arg("--instance-ids") || "").split(",").map((item) => item.trim()).filter(Boolean);
const ROUNDS = Number(arg("--rounds") || 5);
const PATCH_GATE_MAX_ATTEMPTS = Number(arg("--patch-gate-max-attempts") || process.env.PATCH_GATE_MAX_ATTEMPTS || 1);
const VALUE_GATE_MAX_ATTEMPTS = Number(arg("--value-gate-max-attempts") || process.env.VALUE_GATE_MAX_ATTEMPTS || 1);
// Opt-in run-level guard. The historical runner behavior remains unchanged
// unless this flag is enabled for a rerun that requires a valid Round 1 row.
const REQUIRE_FIRST_ROUND_RECORD = parseBoolean(arg("--require-first-round-record") || process.env.SWEBENCH_REQUIRE_FIRST_ROUND_RECORD || "false");
const FIRST_ROUND_MAX_RETRIES = Number(arg("--first-round-max-retries") || process.env.SWEBENCH_FIRST_ROUND_MAX_RETRIES || 12);
const VERIFIER_MAX_ATTEMPTS = Math.max(1, Number(arg("--verifier-max-attempts") || process.env.SWEBENCH_VERIFIER_MAX_ATTEMPTS || 3));
const VERIFIER_RETRY_DELAY_SECONDS = Math.max(0, Number(arg("--verifier-retry-delay-seconds") || process.env.SWEBENCH_VERIFIER_RETRY_DELAY_SECONDS || 30));
const AGENT_TIMEOUT_SECONDS = Number(arg("--agent-timeout") || process.env.SWEBENCH_AGENT_TIMEOUT_SECONDS || 0);
const PATCH_BACKEND = normalizePatchBackend(arg("--patch-backend") || process.env.SWEBENCH_PATCH_BACKEND || "direct_llm");
const ARM = normalizeArm(arg("--arm") || process.env.SWEBENCH_SKILL_ARM || "evolving_skill");
const SEED_SKILL_FILE = arg("--seed-skill-file");
const SKILL_SELECTION_JSON = arg("--skill-selection-json");
const RESUME = flag("--resume");
const EXPORT_SKILL_ROUNDS = new Set(String(arg("--export-skill-rounds") || "").split(",")
  .map((item) => Number(item.trim()))
  .filter((item) => Number.isInteger(item) && item > 0));
const RUN_ID = arg("--run-id") || `real_llm_10task_${timestamp()}`;
const RUN_DIR = path.join(ROOT, "runs", RUN_ID);
const MODEL_NAME = "openclaw-real-llm-patch-generation";
const OPENCLAW = process.env.OPENCLAW_CLI_PATH || "openclaw";
const DOCKER_BIN = "/Applications/Docker.app/Contents/Resources/bin";
const llmAdapter = createLlmAdapter(projectEnv.llm);

if (PATCH_BACKEND === "direct_llm" && !llmAdapter.isEnabled()) {
  throw new Error("SWEBENCH_PATCH_BACKEND=direct_llm requires LLM_PROVIDER, LLM_API_KEY, LLM_BASE_URL, and LLM_MODEL in server/.env or environment.");
}

fs.mkdirSync(RUN_DIR, { recursive: true });

const instances = loadInstances(INSTANCE_COUNT, INSTANCE_IDS);
const skillSelectionMetadata = SKILL_SELECTION_JSON ? readJson(path.resolve(SKILL_SELECTION_JSON)) : null;
const seedSkillOverride = SEED_SKILL_FILE ? (() => {
  const sourceFile = path.resolve(SEED_SKILL_FILE);
  if (!fs.existsSync(sourceFile)) throw new Error(`--seed-skill-file does not exist: ${sourceFile}`);
  const text = fs.readFileSync(sourceFile, "utf8");
  if (!text.trim()) throw new Error(`--seed-skill-file is empty: ${sourceFile}`);
  return { sourceFile, text, sha256: crypto.createHash("sha256").update(text).digest("hex") };
})() : null;
const manifest = {
  benchmark: "SWE-bench Verified",
  run_id: RUN_ID,
  arm: ARM,
  patch_generation_backend: PATCH_BACKEND,
  patch_generation_model: PATCH_BACKEND === "direct_llm" ? projectEnv.llm.model : "openclaw-agent",
  instance_count: INSTANCE_COUNT,
  rounds: ROUNDS,
  skill_selection: skillSelectionMetadata,
  seed_skill: seedSkillOverride
    ? { source_file: seedSkillOverride.sourceFile, sha256: seedSkillOverride.sha256 }
    : null,
  export_skill_rounds: [...EXPORT_SKILL_ROUNDS],
  retry_policy: {
    patch_gate_max_attempts: PATCH_GATE_MAX_ATTEMPTS,
    patch_gate_attempts_count_toward_value_gate: false,
    patch_gate_enforcement: "disabled; retained only as a backwards-compatible manifest field",
    value_gate_max_attempts: VALUE_GATE_MAX_ATTEMPTS,
    verifier_max_attempts: VERIFIER_MAX_ATTEMPTS,
    verifier_retry_delay_seconds: VERIFIER_RETRY_DELAY_SECONDS,
    agent_timeout_seconds: AGENT_TIMEOUT_SECONDS,
    first_round_record_policy: {
      enabled: REQUIRE_FIRST_ROUND_RECORD,
      required_fields: ["agent_execution_time_seconds>0", "agent_execution_token_count>0", "Q∈{0,1}", "verifier_status", "verifier_harness_seconds>0"],
      max_retries: FIRST_ROUND_MAX_RETRIES,
      invalid_record_action: "Do not append the placeholder to rounds.jsonl; retry the same Round 1 with the same Skill state.",
      actual_attempt_audit: "The underlying API/verifier attempt remains in attempts.jsonl for cost auditing.",
    },
    value_gate_failure_policy: "Evaluate one candidate by default. Verifier is authoritative for patch format/apply and behavioral failures; if ValueGate rejects a candidate, keep the previous accepted round result for scoring, but retain a separately reviewed failure-derived Skill Patch for the next round when eligible.",
    patch_diagnostics_policy: "The local format check is diagnostic-only. Every generated repair_diff is sent to the official Verifier, including malformed or non-applying diffs, so the Verifier feedback can drive a skill_patch.",
    verifier_retry_classification: "Retry infrastructure/ambiguous verifier failures only. Deterministic patch application failures, such as Patch Apply Failed or failed hunks, are recorded as patch_apply_failed without rerunning the same prediction.",
  },
  skill_patch_operations: {
    append: "Append new rules, workflow steps, or notes to the end of the skill document.",
    insert_after: "Insert new content after an explicit target text, heading, or existing rule in the skill document.",
    replace: "Replace an existing skill text span with a new text span.",
    delete: "Delete an existing skill text span from the skill document.",
  },
  arms: {
    no_skill: "Only a neutral no-skill placeholder is supplied; no repair guidance and no skill evolution are performed. This measures repeated LLM sampling plus verifier feedback without a skill scaffold.",
    frozen_skill: "The initial skill is supplied every round but never updated. This measures repeated LLM sampling plus a static skill scaffold.",
    evolving_skill: "Accepted traces and eligible failed traces update the skill with reviewed reusable workflow/pitfall rules; rejected task results roll back only the result ledger, not an independently accepted Skill Patch.",
    matched_skill: "Transfer wrapper mode: per-instance matcher selects a frozen skill; this child runner executes the selected instance as frozen_skill.",
    matched_skill_or_none: "Transfer wrapper mode: per-instance matcher selects a frozen skill or falls back to no_skill; this child runner records selection metadata.",
  },
  q_definition: "Q = 1 if official SWE-bench instance report has resolved=true else 0",
  value_gate_definition: "ResultGate: after baseline, require Q non-regression, resolved=true, no PASS_TO_PASS regression, and DeltaV > 0; Skill Patch eligibility is evaluated independently from this result gate.",
  accounting: {
    agent_execution_time_seconds: PATCH_BACKEND === "direct_llm"
      ? "Attempt-level cost: sum of direct project LLM adapter wall time for every actual repair_diff generation attempt in an instance-round, including malformed diffs sent to Verifier."
      : "Attempt-level cost: sum of OpenClaw agent call wall time for every actual repair_diff generation attempt in an instance-round, including malformed diffs sent to Verifier.",
    agent_execution_token_count: PATCH_BACKEND === "direct_llm"
      ? "Attempt-level cost: sum of direct project LLM adapter chat/completions usage for every actual repair_diff generation attempt in an instance-round, including malformed diffs sent to Verifier."
      : "Attempt-level cost: sum of OpenClaw agentMeta.usage for every actual repair_diff generation attempt in an instance-round, including malformed diffs sent to Verifier.",
    tool_call_count: PATCH_BACKEND === "direct_llm"
      ? "Tool calls reported by the direct LLM adapter response; this direct patch-generation prompt does not register tools, so the value is 0 unless the provider returns tool_calls."
      : "Tool calls reported by the OpenClaw provider metadata; N/A when the CLI does not expose them.",
    accepted_round_metrics: "Q, verifier result, patch/skill decisions, and carried-forward accepted result are read from rounds.jsonl; failed-without-previous-result rows can contain zero placeholders for cost fields.",
    verifier_harness_seconds: "Official SWE-bench Docker verifier wall time; logged separately and excluded from value gate.",
    excluded: "Trace analysis, feedback analysis, skill patch generation, candidate patch selection, internal repair decisions, safety/generalization checks, value comparison, and verifier execution are excluded from agent execution cost.",
  },
  instances: instances.map((item) => ({
    instance_id: item.instance_id,
    repo: item.repo,
    difficulty: item.difficulty,
    patch_chars_gold: item.patch?.length || 0,
  })),
};
writeTextFile(path.join(RUN_DIR, "manifest.json"), JSON.stringify(manifest, null, 2));

const allRows = [];
const roundsFile = path.join(RUN_DIR, "rounds.jsonl");
for (const instance of instances) {
  console.log(`\n=== Instance ${instance.instance_id} (${instance.repo}) ===`);
  const seedSkill = seedSkillOverride?.text ?? (ARM === "no_skill" ? emptySkill(instance) : initialSkill(instance));
  let skill = seedSkill;
  let executionFeedback = [
    `Initial attempt. Generate a minimal production-code patch for ${instance.instance_id}.`,
    "Use official verifier feedback after each round to repair the patch.",
  ].join("\n");
  let baselineValueGate = null;
  let previousValueGate = null;
  let previousAcceptedRow = null;

  const completedRowsByRound = RESUME ? latestRowsByRound(readJsonl(roundsFile).filter((row) => row.instance_id === instance.instance_id)) : new Map();
  for (let round = 1; round <= ROUNDS; round += 1) {
    const resumedRow = completedRowsByRound.get(round);
    if (RESUME && resumedRow && isRoundCompleteForResume(resumedRow)) {
      console.log(`[resume] ${new Date().toISOString()} ${instance.instance_id} round ${round}/${ROUNDS} skip existing final=${resumedRow.final_decision}`);
      allRows.push(resumedRow);
      const resumedState = stateAfterCompletedRound({ instance, round, row: resumedRow, skill, executionFeedback, baselineValueGate, previousValueGate, previousAcceptedRow });
      skill = resumedState.skill;
      executionFeedback = resumedState.executionFeedback;
      baselineValueGate = resumedState.baselineValueGate;
      previousValueGate = resumedState.previousValueGate;
      previousAcceptedRow = resumedState.previousAcceptedRow;
      continue;
    }

    console.log(`[runner] ${new Date().toISOString()} ${instance.instance_id} round ${round}/${ROUNDS} start arm=${ARM} backend=${PATCH_BACKEND}`);
    const skillPath = path.join(RUN_DIR, "skills", `${instance.instance_id}__round_${pad(round)}.SKILL.md`);
    writeTextFile(skillPath, skill);

    const roundArgs = {
      instance,
      round,
      skill,
      skillPath,
      executionFeedback,
      baselineValueGate,
      previousValueGate,
      previousAcceptedRow,
    };
    let roundResult = null;
    try {
      roundResult = REQUIRE_FIRST_ROUND_RECORD && round === 1
        ? await runFirstRoundUntilValid(roundArgs)
        : await runRoundWithRetries(roundArgs);
    } catch (error) {
      const failureRow = infrastructureFailureRowFromError({ error, instance, round, skillPath });
      if (failureRow) {
        console.error(`[runner] ${new Date().toISOString()} ${instance.instance_id} round ${round}/${ROUNDS} infrastructure_failure=${failureRow.final_decision}: ${failureRow.infrastructure_error}`);
        allRows.push(failureRow);
        appendOrReplaceRoundJsonl(roundsFile, failureRow);
      }
      throw error;
    }
    console.log(`[runner] ${new Date().toISOString()} ${instance.instance_id} round ${round}/${ROUNDS} result ready`);
    const row = roundResult.row;
    row.arm = ARM;
    if (skillSelectionMetadata) attachSkillSelectionMetadata(row, skillSelectionMetadata, skill);
    skill = roundResult.skill;
    executionFeedback = roundResult.executionFeedback;
    baselineValueGate = roundResult.baselineValueGate;
    previousValueGate = roundResult.previousValueGate;
    previousAcceptedRow = roundResult.previousAcceptedRow;
    if (EXPORT_SKILL_ROUNDS.has(round)) {
      const exportPath = path.join(RUN_DIR, "exported_skills", `${instance.instance_id}__after_round_${pad(round)}.SKILL.md`);
      writeTextFile(exportPath, skill, "utf8");
      console.log(`[runner] ${new Date().toISOString()} ${instance.instance_id} round ${round}/${ROUNDS} exported_skill=${exportPath}`);
    }
    allRows.push(row);
    appendOrReplaceRoundJsonl(roundsFile, row);
    console.log(
      `round=${round} Q=${row.Q} resolved=${row.resolved} patch_diagnostics=${row.patch_diagnostics?.status ?? "carry_forward"} agent=${row.agent_execution_time_seconds}s verifier=${row.verifier_harness_seconds}s tokens=${row.agent_execution_token_count} deltaV=${row.value_comparison?.delta_v ?? "n/a"} final=${row.final_decision}`,
    );
  }
}

const summary = summarize(allRows);
writeTextFile(path.join(RUN_DIR, "summary.json"), JSON.stringify(summary, null, 2));
writeTextFile(path.join(RUN_DIR, "report.md"), renderReport(summary), "utf8");
console.log(`\nWrote ${path.join(RUN_DIR, "summary.json")}`);
console.log(`Wrote ${path.join(RUN_DIR, "report.md")}`);

function ensureParentDir(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
}

function writeTextFile(file, value, encoding = "utf8") {
  ensureParentDir(file);
  fs.writeFileSync(file, value, encoding);
}

function arg(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : null;
}

function flag(name) {
  return process.argv.includes(name);
}

function attachSkillSelectionMetadata(row, metadata, skillText) {
  row.skill_selection = metadata;
  row.selected_skill_id = metadata.selected_skill_id ?? null;
  row.match_score_power = metadata.selected_match?.power ?? null;
  row.match_score_m = metadata.selected_match?.m ?? null;
  row.match_recall_threshold = metadata.recall_threshold ?? metadata.selected_match?.recall_threshold ?? null;
  row.match_recall_pass = metadata.selected_match?.recall_pass ?? null;
  row.match_activation_pass = metadata.selected_match?.activation_pass ?? null;
  row.fallback_to_no_skill = metadata.fallback_to_no_skill === true;
  row.skill_prompt_chars = metadata.skill_prompt_chars ?? String(skillText || "").length;
  row.actual_current_skill_chars = String(skillText || "").length;
}

function parseBoolean(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

function normalizeArm(value) {
  const arm = String(value || "").trim().replace(/-/g, "_");
  const aliases = {
    empty: "no_skill",
    noskill: "no_skill",
    no_skill_empty: "no_skill",
    static_skill: "frozen_skill",
    frozen: "frozen_skill",
    skill_frozen: "frozen_skill",
    evolving: "evolving_skill",
    skill_evolution: "evolving_skill",
  };
  const normalized = aliases[arm] || arm;
  if (!["no_skill", "frozen_skill", "evolving_skill"].includes(normalized)) {
    throw new Error(`Unknown --arm "${value}". Use one of: no_skill, frozen_skill, evolving_skill.`);
  }
  return normalized;
}

function normalizePatchBackend(value) {
  const backend = String(value || "").trim().replace(/-/g, "_");
  const aliases = {
    direct: "direct_llm",
    llm: "direct_llm",
    project_llm: "direct_llm",
    openclaw_agent: "openclaw",
  };
  const normalized = aliases[backend] || backend;
  if (!["direct_llm", "openclaw"].includes(normalized)) {
    throw new Error(`Unknown --patch-backend "${value}". Use one of: direct_llm, openclaw.`);
  }
  return normalized;
}

function timestamp() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 100,
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

function loadInstances(count, instanceIds = []) {
  const idsJson = JSON.stringify(instanceIds);
  const script = `
from datasets import load_dataset
import json
ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
target_ids = set(${idsJson})
items = []
for ex in ds:
    patch = ex.get("patch") or ""
    if target_ids and ex["instance_id"] not in target_ids:
        continue
    if target_ids or len(patch) <= 1200:
        items.append({
            "instance_id": ex["instance_id"],
            "repo": ex["repo"],
            "base_commit": ex["base_commit"],
            "difficulty": ex.get("difficulty"),
            "problem_statement": ex["problem_statement"],
            "patch": patch,
            "FAIL_TO_PASS": ex.get("FAIL_TO_PASS"),
            "PASS_TO_PASS": ex.get("PASS_TO_PASS"),
        })
items = sorted(items, key=lambda x: (x.get("difficulty") or "", len(x["patch"]), x["instance_id"]))
if target_ids:
    found = {x["instance_id"] for x in items}
    missing = sorted(target_ids - found)
    if missing:
        raise SystemExit("Missing SWE-bench instance ids: " + ",".join(missing))
else:
    items = items[:${count}]
print(json.dumps(items, ensure_ascii=False))
`;
  const result = run(VENV_PY, ["-c", script], {
    cwd: path.resolve("."),
    env: hfOfflineEnv(),
  });
  if (result.status !== 0) throw new Error(`load instances failed:\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout.slice(result.stdout.indexOf("[")));
}

function initialSkill(instance) {
  return `# SWE-bench Verified Code Repair

id: swebench_verified_code_repair
name: SWE-bench Verified Code Repair
tags: swebench, code-repair, verifier
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when a future task requires generating a minimal patch for a SWE-bench Verified issue.
location: ${RUN_DIR}/skills/<instance>__round_<round>.SKILL.md

## Purpose

- Generate minimal production-code patches for real GitHub issues and use official SWE-bench verifier feedback to repair them.

## When To Use

- Use for patch-based software repair tasks with an issue statement, repository metadata, and verifier tests.
- Do not use for non-code tasks or tasks without a patch verifier.

## Inputs

- Instance id: ${instance.instance_id}
- Repository: ${instance.repo}
- Issue statement, current skill, prior verifier feedback, FAIL_TO_PASS and PASS_TO_PASS names.

## Pre-Checks

- Return a valid unified diff only.
- Prefer production-code changes over test-only changes.
- Keep the patch minimal and scoped to the issue.

## Steps

- Identify the expected behavior from the issue.
- Locate the likely implementation hook or dispatch table.
- Produce a minimal unified diff.
- After verifier failure, use failing FAIL_TO_PASS tests to repair the next patch.

## Execution Rules

- Do not include markdown fences around the patch.
- Do not modify tests in the model prediction.
- Preserve PASS_TO_PASS behavior.
- Keep the Skill compact: merge overlapping rules, remove redundant or obsolete reminders, and prefer a single conditional rule over repeated failure notes.
- Treat lower agent time and token usage as independent optimization signals; reduce broad exploration, repeated searches, repeated tool calls, and unnecessary output while preserving verifier coverage.

## Pitfalls

- Empty patches are counted as unresolved.
- Prose-only answers are invalid.
- A patch that applies cleanly can still fail if exact output strings are wrong.

## Output Contract

- Output only a unified diff beginning with "diff --git".

## Verification

- Official SWE-bench Docker verifier decides Q.

## Trace Basis

- Trace summary evidence: initial real-LLM SWE-bench repair skill.
- Output evidence: pending real LLM patch.
- Feedback evidence: none yet.
- Acceptance/value evidence: accepted=false, value_gate=pending.
`;
}

function emptySkill(instance) {
  return `No reusable skill is supplied for this control arm (${instance.instance_id}).`;
}

async function runFirstRoundUntilValid(args) {
  let retryCount = 0;
  while (FIRST_ROUND_MAX_RETRIES <= 0 || retryCount < FIRST_ROUND_MAX_RETRIES) {
    const result = await runRoundWithRetries({
      ...args,
      requireValidInitialRound: true,
    });
    if (!result.retry_required) return result;

    retryCount += 1;
    console.log(
      `[initial-round-record] ${args.instance.instance_id} Round 1 had no valid time/token/verifier record; suppressed from rounds.jsonl and retrying (${retryCount}/${FIRST_ROUND_MAX_RETRIES || "∞"}).`,
    );
  }
  throw new Error(
    `Round 1 did not produce a valid time/token/verifier record for ${args.instance.instance_id} after ${FIRST_ROUND_MAX_RETRIES} retries; no placeholder row was written.`,
  );
}

function hasValidInitialRoundRecord(row) {
  const time = Number(row?.agent_execution_time_seconds);
  const tokens = Number(row?.agent_execution_token_count);
  const q = Number(row?.Q);
  const verifierStatus = Number(row?.verifier_status);
  const hasQ = Number.isFinite(q) && (q === 0 || q === 1);
  const hasVerifierStatus = Number.isFinite(verifierStatus);
  const hasVerifierTime = Number(row?.verifier_harness_seconds) > 0;
  return time > 0 && tokens > 0 && hasQ && hasVerifierStatus && hasVerifierTime;
}

function invalidInitialRoundRecordReason(row) {
  const reasons = [];
  if (!(Number(row?.agent_execution_time_seconds) > 0)) reasons.push("missing_positive_agent_time");
  if (!(Number(row?.agent_execution_token_count) > 0)) reasons.push("missing_positive_agent_tokens");
  const q = Number(row?.Q);
  if (!(Number.isFinite(q) && (q === 0 || q === 1))) reasons.push("missing_verifier_Q");
  if (!Number.isFinite(Number(row?.verifier_status))) reasons.push("missing_verifier_status");
  if (!(Number(row?.verifier_harness_seconds) > 0)) reasons.push("missing_verifier_time");
  return reasons;
}

async function runRoundWithRetries({
  instance,
  round,
  skill,
  skillPath,
  executionFeedback,
  baselineValueGate,
  previousValueGate,
  previousAcceptedRow,
  requireValidInitialRound = false,
}) {
  let valueFeedback = executionFeedback;
  const rejectedValueAttempts = [];
  for (let valueAttempt = 1; valueAttempt <= VALUE_GATE_MAX_ATTEMPTS; valueAttempt += 1) {
    const candidate = await runCandidateWithVerifier({
      instance,
      round,
      skill,
      skillPath,
      executionFeedback: valueFeedback,
      valueAttempt,
    });
    for (const attempt of candidate.patchAttempts) appendJsonl(path.join(RUN_DIR, "attempts.jsonl"), attempt);

    const row = candidate.row;
    row.value_gate = computeRoundValueGate({
      Q: row.Q,
      agentExecutionSeconds: row.agent_execution_time_seconds,
      agentExecutionTokens: row.agent_execution_token_count,
      baselineValueGate,
    });
    const nextBaselineValueGate = baselineValueGate || row.value_gate;
    row.value_comparison = previousValueGate
      ? compareRoundValue({ before: previousValueGate, after: row.value_gate })
      : null;
    const valueDecision = decideValueGatePass({ previousValueGate, currentRow: row });
    row.value_gate_candidate_pass = valueDecision.pass;
    row.value_gate_decision_reason = valueDecision.reason;
    row.value_attempt = valueAttempt;
    row.patch_generation_attempts_used = candidate.patchAttempts.length;

    // Suppress invalid Round 1 placeholders before baseline acceptance or Skill
    // evolution can advance state. The actual attempt is already in attempts.jsonl.
    if (requireValidInitialRound && round === 1 && !hasValidInitialRoundRecord(row)) {
      appendJsonl(path.join(RUN_DIR, "suppressed_rounds.jsonl"), {
        ...row,
        record_type: "suppressed_invalid_initial_round",
        suppression_reason: invalidInitialRoundRecordReason(row),
      });
      return {
        retry_required: true,
        row: null,
        skill,
        executionFeedback,
        baselineValueGate,
        previousValueGate,
        previousAcceptedRow,
      };
    }

    const baselineRound = !previousValueGate;
    if (ARM !== "evolving_skill") {
      const verifierFeedback = feedbackFromVerifier(row);
      row.value_gate_candidate_pass = null;
      row.value_gate_decision_reason = `${ARM}_control_arm_value_gate_not_applied`;
      row.skill_update_committed = false;
      row.skill_update_policy = `${ARM} control arm: record the actual round result; do not apply ValueGate rollback or skill evolution.`;
      row.skill_patch_operations = [];
      row.skill_patch_review = null;
      row.final_decision = baselineRound ? "observed_control_baseline" : "observed_control_round";
      return {
        row,
        skill,
        executionFeedback: verifierFeedback,
        baselineValueGate: nextBaselineValueGate,
        previousValueGate: row.value_gate,
        previousAcceptedRow: row,
      };
    }

    if (baselineRound || row.value_gate_candidate_pass === true) {
      const verifierFeedback = feedbackFromVerifier(row);
      const skillEvolution = evolveSkillDeterministically({ previousSkill: skill, row, feedback: verifierFeedback, previousAcceptedRow });
      row.skill_update_committed = skillEvolution.committed;
      row.skill_update_policy = skillEvolution.policy;
      row.skill_patch_operations = skillEvolution.operations || [];
      row.skill_patch_review = skillEvolution.review || null;
      row.final_decision = baselineRound
        ? row.resolved ? "accepted_as_baseline" : "failed_baseline_skill_updated"
        : "accepted_value_gate_passed";
      return {
        row,
        skill: skillEvolution.skill,
        executionFeedback: verifierFeedback,
        baselineValueGate: nextBaselineValueGate,
        previousValueGate: row.value_gate,
        previousAcceptedRow: row,
      };
    }

    row.skill_update_committed = false;
    row.skill_update_policy = "DeltaV<=0, candidate rejected; keep the previous stable skill for this round. The next round receives the failure analysis and generates a fresh candidate patch.";
    row.skill_patch_operations = [];
    row.final_decision = "rejected_value_gate_failed";
    const failureEvolution = evolveSkillDeterministically({ previousSkill: skill, row, feedback: valueGateRetryFeedback(row, valueAttempt), previousAcceptedRow });
    row.skill_update_committed = failureEvolution.committed;
    row.skill_update_policy = failureEvolution.policy;
    row.skill_patch_operations = failureEvolution.operations || [];
    row.skill_patch_review = failureEvolution.review || null;
    skill = failureEvolution.skill;
    rejectedValueAttempts.push(row);
    appendJsonl(path.join(RUN_DIR, "attempts.jsonl"), {
      ...row,
      record_type: "value_gate_rejected_candidate",
    });
    valueFeedback = valueGateRetryFeedback(row, valueAttempt);
  }

  return {
    row: carryForwardOrFailure({
      instance,
      round,
      previousAcceptedRow,
      reason: `value_gate_failed_after_${VALUE_GATE_MAX_ATTEMPTS}_attempts`,
      attempts: rejectedValueAttempts,
    }),
    skill,
    executionFeedback: valueFeedback,
    baselineValueGate,
    previousValueGate,
    previousAcceptedRow,
  };
}

async function runCandidateWithVerifier({ instance, round, skill, skillPath, executionFeedback, valueAttempt }) {
  const patchAttempt = 1;
  const attemptLabel = `r${pad(round)}_v${pad(valueAttempt)}_p${pad(patchAttempt)}`;
  const candidate = await materializeCandidate({
    instance,
    round,
    skill,
    skillPath,
    feedback: executionFeedback,
    valueAttempt,
    patchAttempt,
    attemptLabel,
  });
  const attemptRecord = {
    ...candidate.row,
    record_type: "verifier_candidate",
    value_attempt: valueAttempt,
    patch_attempt: patchAttempt,
    final_decision: "sent_to_verifier",
  };
  return { row: candidate.row, patchAttempts: [attemptRecord], patchDiagnostics: candidate.patchDiagnostics };
}

async function materializeCandidate({ instance, round, skill, skillPath, feedback, valueAttempt, patchAttempt, attemptLabel }) {
  const predPath = path.join(RUN_DIR, "predictions", `${instance.instance_id}__${attemptLabel}.jsonl`);
  const llmOutputPath = path.join(RUN_DIR, "llm_outputs", `${instance.instance_id}__${attemptLabel}.json`);
  let llm = null;
  let patch = "";
  if (shouldReusePrediction({ predPath, llmOutputPath })) {
    const reused = readExistingPrediction({ predPath, llmOutputPath });
    llm = reused.llm;
    patch = reused.patch;
    console.log(`[runner] ${new Date().toISOString()} ${instance.instance_id} ${attemptLabel} reuse existing prediction=${predPath}`);
  } else {
    llm = await generatePatch({ instance, skill, previousFeedback: feedback, round, valueAttempt, patchAttempt, attemptLabel });
    patch = normalizePatch(llm.text);
    ensureParentDir(predPath);
    fs.writeFileSync(
      predPath,
      JSON.stringify({
        instance_id: instance.instance_id,
        model_name_or_path: `${MODEL_NAME}-${attemptLabel}`,
        model_patch: patch,
      }) + "\n",
    );
    ensureParentDir(llmOutputPath);
    fs.writeFileSync(
      llmOutputPath,
      JSON.stringify({ ...llm, normalized_patch: patch, value_attempt: valueAttempt, patch_attempt: patchAttempt }, null, 2),
    );
  }

  const patchDiagnostics = runPatchFormatDiagnostics({ instance, round, patch, attemptLabel });
  const verifierAttempts = [];
  let finalRow = null;
  let finalVerifier = null;
  for (let verifierAttempt = 1; verifierAttempt <= VERIFIER_MAX_ATTEMPTS; verifierAttempt += 1) {
    const verifier = await runVerifier({ instanceId: instance.instance_id, predictionPath: predPath, round, attemptLabel, verifierAttempt });
    const row = summarizeRound({
      instance,
      round,
      skillPath,
      predPath,
      patch,
      llm,
      verifier,
      patchDiagnostics,
      valueAttempt,
      patchAttempt,
      attemptLabel,
      verifierAttempt,
    });
    const decision = classifyVerifierOutcome(row, verifier);
    verifierAttempts.push({
      attempt: verifierAttempt,
      status: verifier.status,
      run_id: verifier.run_id,
      seconds: verifier.verifier_harness_seconds,
      report_found: row.verifier_report_found,
      infrastructure_ok: row.verifier_infrastructure_ok,
      retryable: decision.retryable,
      reason: decision.reason,
      error_instances: row.verifier_summary?.error_instances ?? null,
      completed_instances: row.verifier_summary?.completed_instances ?? null,
    });
    row.verifier_attempt = verifierAttempt;
    row.verifier_attempt_count = verifierAttempt;
    row.verifier_retryable = decision.retryable;
    row.verifier_outcome_reason = decision.reason;
    row.verifier_attempts = verifierAttempts.slice();
    finalRow = row;
    finalVerifier = verifier;
    if (!decision.retryable || verifierAttempt >= VERIFIER_MAX_ATTEMPTS) break;
    console.error(`[verifier] ${new Date().toISOString()} ${instance.instance_id} ${attemptLabel} retry=${verifierAttempt}/${VERIFIER_MAX_ATTEMPTS} reason=${decision.reason} delay=${VERIFIER_RETRY_DELAY_SECONDS}s`);
    await delay(VERIFIER_RETRY_DELAY_SECONDS * 1000);
  }
  assertVerifierCompletedOrThrow({ row: finalRow, verifier: finalVerifier, instance, predictionPath: predPath, attemptLabel });
  return { row: finalRow, patchDiagnostics };
}

async function generatePatch(args) {
  return PATCH_BACKEND === "direct_llm"
    ? generatePatchWithDirectLlm(args)
    : generatePatchWithOpenClaw(args);
}

function buildPatchPrompt({ instance, skill, previousFeedback, round, valueAttempt = 1, patchAttempt = 1 }) {
  const fullPrompt = [
    "You are a software repair agent participating in SWE-bench Verified.",
    "Generate a minimal unified diff patch that resolves the issue.",
    "Output ONLY the unified diff. No markdown fences, no commentary.",
    "The official Verifier is authoritative for patch format, patch application, and behavioral correctness; local diagnostics are non-blocking.",
    "Do not include markers such as *** Begin Patch or *** End Patch.",
    "Make hunk headers match the exact number of added/removed/context lines.",
    "",
    `Instance: ${instance.instance_id}`,
    `Repository: ${instance.repo}`,
    `Difficulty: ${instance.difficulty || "unknown"}`,
    `FAIL_TO_PASS: ${instance.FAIL_TO_PASS}`,
    `PASS_TO_PASS: ${instance.PASS_TO_PASS}`,
    "",
    "Issue statement:",
    instance.problem_statement,
    "",
    "Current skill:",
    skill,
    "",
    "Verifier/user feedback from previous round:",
    previousFeedback,
    "",
    `Round: ${round}`,
    `ValueGate attempt: ${valueAttempt}/${VALUE_GATE_MAX_ATTEMPTS}`,
    `repair_diff attempt: ${patchAttempt}`,
  ].join("\n");
  return applyPromptCharLimit(fullPrompt);
}

function applyPromptCharLimit(prompt) {
  const maxChars = Number(process.env.LLM_PROMPT_MAX_CHARS || 0);
  if (!Number.isFinite(maxChars) || maxChars <= 0 || prompt.length <= maxChars) {
    return { text: prompt, original_chars: prompt.length, final_chars: prompt.length, truncated: false, max_chars: maxChars || null };
  }
  const marker = `\n\n[... prompt truncated by LLM_PROMPT_MAX_CHARS=${maxChars}; kept beginning and ending context ...]\n\n`;
  const budget = Math.max(1000, maxChars - marker.length);
  const headChars = Math.floor(budget * 0.7);
  const tailChars = budget - headChars;
  return {
    text: prompt.slice(0, headChars) + marker + prompt.slice(-tailChars),
    original_chars: prompt.length,
    final_chars: maxChars,
    truncated: true,
    max_chars: maxChars,
  };
}

async function generatePatchWithDirectLlm({ instance, skill, previousFeedback, round, valueAttempt = 1, patchAttempt = 1, attemptLabel = "" }) {
  const promptInfo = buildPatchPrompt({ instance, skill, previousFeedback, round, valueAttempt, patchAttempt });
  const prompt = promptInfo.text;
  const start = Date.now();
  const maxRetries = Number(process.env.SWEBENCH_LLM_MAX_RETRIES || 3);
  let result = null;
  const errors = [];
  for (let retry = 0; retry <= maxRetries; retry += 1) {
    console.log(`[llm] ${new Date().toISOString()} ${instance.instance_id} ${attemptLabel} request retry=${retry}/${maxRetries} prompt_chars=${promptInfo.final_chars}/${promptInfo.original_chars} prompt_truncated=${promptInfo.truncated} max_tokens=${Number(projectEnv.llm.maxTokens || 0) || "default"}`);
    result = await llmAdapter.generateText({
      purpose: "swebench_verified_patch_generation",
      system: [
        "You are a software repair agent participating in SWE-bench Verified.",
        "Return only a valid unified diff patch. Do not include markdown fences or commentary.",
        "Prefer the smallest production-code change that resolves FAIL_TO_PASS without regressing PASS_TO_PASS.",
      ].join("\n"),
      prompt,
      temperature: 0.2,
      fallback: "",
    });
    console.log(`[llm] ${new Date().toISOString()} ${instance.instance_id} ${attemptLabel} response used_llm=${result.used_llm} tokens=${Number(result.usage?.total || 0)} error=${result.error || "none"}`);
    if (result.used_llm || !isRetryableLlmError(result.error) || retry === maxRetries) break;
    errors.push(result.error);
    await delay(Math.min(30000, 5000 * (retry + 1)));
  }
  const seconds = round2((Date.now() - start) / 1000);
  if (!result.used_llm) {
    const error = new Error(`direct_llm patch generation failed for ${instance.instance_id} ${attemptLabel}: ${result.error || "unknown LLM adapter error"}${errors.length ? `; retries=${errors.length}; previous=${errors.join(" || ")}` : ""}`);
    error.llm_failure = true;
    error.llm_seconds = seconds;
    error.llm_error = result.error || "unknown LLM adapter error";
    error.llm_retry_errors = errors;
    throw error;
  }
  return {
    ok: true,
    text: result.text || "",
    error: result.error || null,
    llm_patch_seconds: seconds,
    usage: {
      input: Number(result.usage?.input || 0),
      output: Number(result.usage?.output || 0),
      total: Number(result.usage?.total || 0),
    },
    tool_call_count: Number(result.tool_call_count || 0),
    tool_call_names: (result.tool_calls || []).map((call) => call.name).filter(Boolean),
    tool_call_source: "llm_adapter_response",
    raw: JSON.stringify({
      provider: result.provider,
      model: result.model,
      purpose: result.purpose,
      used_llm: result.used_llm,
      error: result.error || null,
      usage: result.usage || null,
      retry_errors: errors,
      prompt_chars: promptInfo.final_chars,
      prompt_original_chars: promptInfo.original_chars,
      prompt_truncated: promptInfo.truncated,
      max_tokens: Number(projectEnv.llm.maxTokens || 0) || null,
      text_preview: String(result.text || "").slice(0, 2000),
    }),
    backend: "direct_llm",
    provider: result.provider,
    model: result.model,
    retry_errors: errors,
    prompt_chars: promptInfo.final_chars,
    prompt_original_chars: promptInfo.original_chars,
    prompt_truncated: promptInfo.truncated,
    max_tokens: Number(projectEnv.llm.maxTokens || 0) || null,
    session_key: null,
    session_id: null,
    attempt_label: attemptLabel,
  };
}

function generatePatchWithOpenClaw({ instance, skill, previousFeedback, round, valueAttempt = 1, patchAttempt = 1, attemptLabel = "" }) {
  const prompt = buildPatchPrompt({ instance, skill, previousFeedback, round, valueAttempt, patchAttempt });
  const sessionKey = `agent:main:swebench-real-llm:${RUN_ID}:${instance.instance_id}:${attemptLabel || `round-${round}`}`;
  const start = Date.now();
  const result = run(
    OPENCLAW,
    ["agent", "--session-key", sessionKey, "--message", prompt, "--json", "--timeout", String(AGENT_TIMEOUT_SECONDS)],
    { cwd: path.resolve("."), env: openClawEnv() },
  );
  const seconds = round2((Date.now() - start) / 1000);
  const combined = `${result.stdout || ""}\n${result.stderr || ""}`;
  if (result.status !== 0) {
    return {
      ok: false,
      text: "",
      error: combined.slice(0, 8000),
      llm_patch_seconds: seconds,
      usage: { input: 0, output: 0, total: 0 },
      raw: combined,
    };
  }
  const payload = parseOpenClawJson(combined);
  const resultEnvelope = payload?.result || payload || {};
  const text = resultEnvelope?.payloads?.map((p) => p.text || "").join("\n").trim()
    || resultEnvelope?.meta?.finalAssistantVisibleText
    || resultEnvelope?.meta?.finalAssistantRawText
    || payload?.finalAssistantVisibleText
    || "";
  const usage = resultEnvelope?.meta?.agentMeta?.usage || resultEnvelope?.meta?.agentMeta?.lastCallUsage || {};
  const toolUsage = extractOpenClawToolUsage(payload, resultEnvelope?.meta?.agentMeta || {});
  return {
    ok: true,
    text,
    llm_patch_seconds: seconds,
    usage: {
      input: Number(usage.input || usage.prompt_tokens || 0),
      output: Number(usage.output || usage.completion_tokens || 0),
      total: Number(usage.total || 0),
    },
    tool_call_count: toolUsage.count,
    tool_call_names: toolUsage.names,
    tool_call_source: toolUsage.source,
    raw: combined,
    backend: "openclaw",
    session_key: sessionKey,
    session_id: resultEnvelope?.meta?.agentMeta?.sessionId || payload?.meta?.sessionId || null,
  };
}

function extractOpenClawToolUsage(payload = {}, agentMeta = {}) {
  const candidates = [
    agentMeta.tool_call_count,
    agentMeta.toolCalls,
    agentMeta.tool_calls,
    payload.tool_call_count,
    payload.toolCalls,
    payload.tool_calls,
    payload.result?.tool_call_count,
    payload.result?.toolCalls,
    payload.result?.tool_calls,
  ];
  const raw = candidates.find((value) => Array.isArray(value) || (value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))));
  if (Array.isArray(raw)) {
    return {
      count: raw.length,
      names: raw.map((call) => call?.name || call?.function?.name || call?.type).filter(Boolean),
      source: "openclaw_provider_reported",
    };
  }
  if (raw != null && Number.isFinite(Number(raw))) {
    return { count: Number(raw), names: [], source: "openclaw_provider_reported" };
  }
  return { count: null, names: [], source: "openclaw_not_exposed" };
}

function parseOpenClawJson(text) {
  const trimmed = String(text || "").trim();
  if (trimmed.startsWith("{")) return JSON.parse(firstBalancedJson(trimmed));
  const idx = text.indexOf('{\n  "payloads"');
  if (idx < 0) {
    const alt = text.indexOf('{"payloads"');
    if (alt < 0) {
      const any = text.indexOf("{");
      return any >= 0 ? JSON.parse(firstBalancedJson(text.slice(any))) : null;
    }
    return JSON.parse(firstBalancedJson(text.slice(alt)));
  }
  return JSON.parse(firstBalancedJson(text.slice(idx)));
}

function firstBalancedJson(text) {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escape) {
        escape = false;
      } else if (ch === "\\") {
        escape = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(0, i + 1);
    }
  }
  return text;
}

function isRetryableLlmError(error = "") {
  return /\b(429|500|502|503|504|520|522|524)\b|timeout|timed out|bad_response_status_code|openai_error|fetch failed|network|ECONNRESET|ETIMEDOUT|ENOTFOUND/i.test(String(error || ""));
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizePatch(text) {
  const clean = String(text || "").trim().replace(/^```(?:diff|patch)?\s*/i, "").replace(/```$/i, "").trim();
  const idx = clean.indexOf("diff --git ");
  if (idx >= 0) return clean.slice(idx).trim() + "\n";
  return clean.startsWith("--- ") ? clean + "\n" : "";
}

function summarizePatch(patch) {
  const files = [];
  let currentFile = null;
  let hunks = 0;
  let added = 0;
  let removed = 0;
  for (const line of String(patch || "").split(/\r?\n/)) {
    const diff = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (diff) {
      currentFile = diff[2];
      if (!files.includes(currentFile)) files.push(currentFile);
      continue;
    }
    const plusFile = line.match(/^\+\+\+\s+b\/(.+)$/);
    if (plusFile && !currentFile) {
      currentFile = plusFile[1];
      if (!files.includes(currentFile)) files.push(currentFile);
      continue;
    }
    if (line.startsWith("@@ ")) hunks += 1;
    if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
    if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
  }
  return {
    files,
    file_count: files.length,
    hunks,
    added_lines: added,
    removed_lines: removed,
    total_changed_lines: added + removed,
  };
}

function runPatchFormatDiagnostics({ instance, round, patch, attemptLabel = `round_${pad(round)}` }) {
  const patchPath = path.join(RUN_DIR, "patch_checks", `${instance.instance_id}__${attemptLabel}.diff`);
  writeTextFile(patchPath, patch || "", "utf8");
  const syntax = validateUnifiedDiff(patch);
  const worktree = findPatchCheckWorktree(instance);
  if (!syntax.ok) {
    return {
      status: "diagnostic_failed_syntax",
      enforcement: "report_only",
      should_run_verifier: true,
      patch_apply_success: null,
      patch_check_tool: "unified_diff_parser",
      patch_check_file: path.relative(RUN_DIR, patchPath),
      worktree: worktree ? path.relative(path.resolve("."), worktree) : null,
      diagnostics: syntax.diagnostics,
    };
  }
  if (!worktree) {
    return {
      status: "diagnostic_syntax_ok_no_worktree",
      enforcement: "report_only",
      should_run_verifier: true,
      patch_apply_success: null,
      patch_check_tool: "git apply --check",
      patch_check_file: path.relative(RUN_DIR, patchPath),
      worktree: null,
      diagnostics: ["No local repository worktree configured; official SWE-bench verifier will perform the authoritative apply/test step."],
    };
  }
  const gitCheck = run("git", ["apply", "--check", patchPath], { cwd: worktree });
  if (gitCheck.status === 0) {
    return {
      status: "diagnostic_git_apply_ok",
      enforcement: "report_only",
      should_run_verifier: true,
      patch_apply_success: true,
      patch_check_tool: "git apply --check",
      patch_check_file: path.relative(RUN_DIR, patchPath),
      worktree: path.relative(path.resolve("."), worktree),
      diagnostics: [],
    };
  }
  const dryRun = run("patch", ["--dry-run", "-p1"], { cwd: worktree, input: patch });
  return {
    status: dryRun.status === 0 ? "diagnostic_patch_dry_run_ok" : "diagnostic_apply_failed",
    enforcement: "report_only",
    should_run_verifier: true,
    patch_apply_success: null,
    patch_check_tool: dryRun.status === 0 ? "patch --dry-run -p1" : "git apply --check / patch --dry-run -p1",
    patch_check_file: path.relative(RUN_DIR, patchPath),
    worktree: path.relative(path.resolve("."), worktree),
    diagnostics: [
      gitCheck.stderr || gitCheck.stdout || "git apply --check failed.",
      dryRun.status === 0 ? "patch --dry-run fallback passed." : (dryRun.stderr || dryRun.stdout || "patch --dry-run failed."),
    ].filter(Boolean).map((item) => String(item).slice(0, 2000)),
  };
}

function validateUnifiedDiff(patch) {
  const text = String(patch || "");
  const diagnostics = [];
  if (!text.trim()) diagnostics.push("empty_patch");
  if (!text.includes("diff --git ") && !text.startsWith("--- ")) diagnostics.push("missing_diff_header");
  if (!/^---\s+/m.test(text) || !/^\+\+\+\s+/m.test(text)) diagnostics.push("missing_file_headers");
  if (!/^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m.test(text)) diagnostics.push("missing_hunk_header");
  const hunkDiagnostics = validateHunkLineCounts(text);
  diagnostics.push(...hunkDiagnostics);
  return { ok: diagnostics.length === 0, diagnostics };
}

function validateHunkLineCounts(text) {
  const lines = String(text || "").replace(/\r?\n$/, "").split(/\r?\n/);
  const diagnostics = [];
  let current = null;
  const finish = () => {
    if (!current) return;
    if (current.oldSeen !== current.oldExpected || current.newSeen !== current.newExpected) {
      diagnostics.push(
        `hunk_line_count_mismatch:${current.header}:expected_old=${current.oldExpected},seen_old=${current.oldSeen},expected_new=${current.newExpected},seen_new=${current.newSeen}`,
      );
    }
  };
  for (const line of lines) {
    const header = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (header) {
      finish();
      current = {
        header: line,
        oldExpected: Number(header[2] || 1),
        newExpected: Number(header[4] || 1),
        oldSeen: 0,
        newSeen: 0,
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith("diff --git ") || line.startsWith("--- ") || line.startsWith("+++ ")) {
      finish();
      current = null;
      continue;
    }
    if (line.startsWith("\\ No newline")) continue;
    if (line.startsWith(" ")) {
      current.oldSeen += 1;
      current.newSeen += 1;
    } else if (line.startsWith("-")) {
      current.oldSeen += 1;
    } else if (line.startsWith("+")) {
      current.newSeen += 1;
    } else if (line === "") {
      current.oldSeen += 1;
      current.newSeen += 1;
    } else if (line.trim()) {
      diagnostics.push(`invalid_hunk_line:${line.slice(0, 120)}`);
    }
  }
  finish();
  return diagnostics;
}

function findPatchCheckWorktree(instance) {
  const configured = arg("--worktree-root") || process.env.SWEBENCH_WORKTREE_ROOT || "";
  if (!configured) return null;
  const root = path.resolve(configured);
  const repoName = String(instance.repo || "").split("/").pop();
  const candidates = [
    path.join(root, instance.instance_id),
    path.join(root, instance.repo.replace("/", "__")),
    path.join(root, repoName),
    root,
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, ".git"))) || null;
}

async function runVerifier({ instanceId, predictionPath, round, attemptLabel = `r${pad(round)}`, verifierAttempt = 1 }) {
  const runId = safeVerifierRunId(`${RUN_ID}_${attemptLabel}_vr${pad(verifierAttempt)}_${instanceId}`);
  const start = Date.now();
  const verifierLogDir = path.join(RUN_DIR, "verifier_logs");
  fs.mkdirSync(verifierLogDir, { recursive: true });
  const logFile = path.join(verifierLogDir, `${instanceId}__${attemptLabel}__verifier_${pad(verifierAttempt)}.log`);
  console.log(`[verifier] ${new Date().toISOString()} ${instanceId} ${attemptLabel} attempt=${verifierAttempt}/${VERIFIER_MAX_ATTEMPTS} start prediction=${predictionPath}`);
  const result = await runStreaming(
    VENV_PY,
    [
      "-m",
      "swebench.harness.run_evaluation",
      "--dataset_name",
      "SWE-bench/SWE-bench_Verified",
      "--predictions_path",
      path.relative(ROOT, predictionPath),
      "--instance_ids",
      instanceId,
      "--max_workers",
      "1",
      "--timeout",
      "900",
      "--cache_level",
      "env",
      "--run_id",
      runId,
      "--namespace",
      "none",
      "--report_dir",
      path.relative(ROOT, path.join(RUN_DIR, "reports", `round_${pad(round)}`)),
    ],
    {
      cwd: ROOT,
      env: {
        ...hfOfflineEnv(),
        PATH: `${DOCKER_BIN}:${process.env.PATH}`,
      },
    },
    logFile,
  );
  const seconds = round2((Date.now() - start) / 1000);
  console.log(`[verifier] ${new Date().toISOString()} ${instanceId} ${attemptLabel} attempt=${verifierAttempt}/${VERIFIER_MAX_ATTEMPTS} finish status=${result.status} seconds=${seconds} log=${logFile}`);
  return {
    status: result.status,
    verifier_harness_seconds: seconds,
    stdout: result.stdout,
    stderr: result.stderr,
    run_id: runId,
    log_file: logFile,
    attempt: verifierAttempt,
  };
}

function shouldReusePrediction({ predPath, llmOutputPath }) {
  if (String(process.env.SWEBENCH_REUSE_EXISTING_PREDICTIONS || "true").toLowerCase() === "false") return false;
  return fs.existsSync(predPath) && fs.existsSync(llmOutputPath);
}

function readExistingPrediction({ predPath, llmOutputPath }) {
  const line = fs.readFileSync(predPath, "utf8").split(/\r?\n/).find(Boolean);
  if (!line) throw new Error(`Cannot reuse empty prediction file: ${predPath}`);
  const prediction = JSON.parse(line);
  const saved = JSON.parse(fs.readFileSync(llmOutputPath, "utf8"));
  const patch = String(prediction.model_patch || saved.normalized_patch || "");
  return {
    patch,
    llm: {
      ...saved,
      ok: saved.ok !== false,
      text: saved.text || patch,
      llm_patch_seconds: Number(saved.llm_patch_seconds || 0),
      usage: saved.usage || { input: 0, output: 0, total: 0 },
      tool_call_count: saved.tool_call_count ?? 0,
      tool_call_names: saved.tool_call_names || [],
      tool_call_source: saved.tool_call_source || "reused_llm_output",
      backend: saved.backend || PATCH_BACKEND,
      provider: saved.provider || null,
      model: saved.model || null,
      reused_prediction: true,
    },
  };
}

function runStreaming(cmd, args, options = {}, logFile = null) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks = [];
    const stderrChunks = [];
    const log = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;
    if (log) log.write(`[command] ${cmd} ${args.map(shellQuote).join(" ")}\n`);
    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(chunk);
      process.stdout.write(chunk);
      if (log) log.write(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderrChunks.push(chunk);
      process.stderr.write(chunk);
      if (log) log.write(chunk);
    });
    child.on("error", (error) => {
      const chunk = Buffer.from(String(error?.stack || error || "unknown spawn error"));
      stderrChunks.push(chunk);
      process.stderr.write(chunk);
      if (log) log.write(chunk);
    });
    child.on("close", (code) => {
      if (log) log.end();
      resolve({
        status: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

function classifyVerifierOutcome(row, verifier) {
  const text = `${verifier?.stdout || ""}
${verifier?.stderr || ""}`;
  if (isDeterministicPatchApplyFailure(row, verifier)) {
    return { retryable: false, reason: "patch_apply_failed" };
  }
  if (Number(verifier?.status) !== 0) return { retryable: true, reason: `nonzero_status_${verifier?.status}` };
  if (!row?.verifier_report_found) return { retryable: true, reason: "missing_verifier_report" };
  if (/Error building image|docker\.errors\.BuildError|CondaHTTPError|gnutls_handshake|TLS connection|Could not resolve host|Connection failed|timed out|HTTP 000|Cannot connect to the Docker daemon/i.test(text)) {
    return { retryable: true, reason: "retryable_infrastructure_log_signal" };
  }
  if (Number(row?.verifier_summary?.error_instances || 0) > 0) return { retryable: true, reason: "verifier_error_instances" };
  return { retryable: false, reason: "completed" };
}

function isDeterministicPatchApplyFailure(row, verifier) {
  if (Number(verifier?.status) !== 0) return false;
  const text = `${verifier?.stdout || ""}
${verifier?.stderr || ""}`;
  return row?.patch_apply_success === false
    || /Patch Apply Failed|patch application failed|patch does not apply|Hunk #\d+ FAILED|saving rejects to file|corrupt patch|malformed patch/i.test(text);
}

function assertVerifierCompletedOrThrow({ row, verifier, instance, predictionPath, attemptLabel }) {
  const verifierCompleted = row.verifier_infrastructure_ok === true;
  if (verifierCompleted || isDeterministicPatchApplyFailure(row, verifier)) return;

  const stdout = String(verifier.stdout || "").trim();
  const stderr = String(verifier.stderr || "").trim();
  const logDir = path.join(ROOT, "logs", "run_evaluation", verifier.run_id);
  const reportDir = path.join(RUN_DIR, "reports");
  const diagnostics = [
    `[verifier:error] ${new Date().toISOString()} Verifier did not complete successfully; aborting to avoid spending more LLM budget without valid SWE-bench verification.`,
    `[verifier:error] instance=${instance.instance_id} repo=${instance.repo} attempt=${attemptLabel}`,
    `[verifier:error] status=${verifier.status} report_found=${row.verifier_report_found} infrastructure_ok=${row.verifier_infrastructure_ok} run_id=${verifier.run_id}`,
    `[verifier:error] prediction=${predictionPath}`,
    `[verifier:error] expected_log_dir=${logDir}`,
    `[verifier:error] report_dir=${reportDir}`,
  ];
  const combined = `${stdout}\n${stderr}`;
  if (/docker|DockerException|unix_socket|\/var\/run\/docker\.sock|Cannot connect to the Docker daemon/i.test(combined)) {
    diagnostics.push("[verifier:error] docker_hint=Check that Docker Desktop is running and WSL integration exposes /var/run/docker.sock inside this distro.");
  }
  if (stdout) diagnostics.push(`[verifier:stdout:last4000]\n${stdout.slice(-4000)}`);
  if (stderr) diagnostics.push(`[verifier:stderr:last4000]\n${stderr.slice(-4000)}`);
  console.error(diagnostics.join("\n"));
  const error = new Error(`Verifier failed for ${instance.instance_id} ${attemptLabel}; status=${verifier.status}; report_found=${row.verifier_report_found}`);
  error.verifier_failure = true;
  error.verifier_row = row;
  error.verifier = verifier;
  throw error;
}

function summarizeRound({ instance, round, skillPath, predPath, patch, llm, verifier, patchDiagnostics, valueAttempt = 1, patchAttempt = 1, attemptLabel = "", verifierAttempt = 1 }) {
  const summaryFiles = [
    path.join(ROOT, `${MODEL_NAME}-${attemptLabel}.${verifier.run_id}.json`),
    path.join(ROOT, `${MODEL_NAME}-round-${round}.${verifier.run_id}.json`),
  ];
  let resolved = false;
  let emptyPatch = patch.trim().length === 0;
  let report = null;
  let reportSummary = null;
  const summaryFile = summaryFiles.find((file) => fs.existsSync(file));
  if (summaryFile) {
    report = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
    reportSummary = report;
    resolved = Number(report.resolved_instances || 0) > 0;
    emptyPatch = Number(report.empty_patch_instances || 0) > 0;
    const copiedReport = path.join(RUN_DIR, "reports", path.basename(summaryFile));
    ensureParentDir(copiedReport);
    fs.copyFileSync(summaryFile, copiedReport);
  }
  const instanceReport = findInstanceReport(verifier.run_id, instance.instance_id);
  const verifierReportFound = Boolean(reportSummary || instanceReport);
  const verifierErrorInstances = Number(reportSummary?.error_instances || 0);
  if (instanceReport?.resolved === true) resolved = true;
  if (instanceReport?.patch_is_None === true || instanceReport?.patch_exists === false) emptyPatch = true;
  const logPatchApplySuccess = inferPatchApplySuccessFromLogs(verifier.run_id, instance.instance_id);
  const failToPassSuccess = instanceReport?.tests_status?.FAIL_TO_PASS?.success || [];
  const failToPassFailure = instanceReport?.tests_status?.FAIL_TO_PASS?.failure || [];
  const passToPassFailure = instanceReport?.tests_status?.PASS_TO_PASS?.failure || [];
  const patchApplySuccess = logPatchApplySuccess != null
    ? logPatchApplySuccess
    : patchDiagnostics.patch_apply_success === false
      ? false
      : patchDiagnostics.patch_apply_success;
  return {
    arm: ARM,
    instance_id: instance.instance_id,
    repo: instance.repo,
    round,
    accepted_metric_available: true,
    value_attempt: valueAttempt,
    patch_attempt: patchAttempt,
    attempt_label: attemptLabel,
    Q: resolved ? 1 : 0,
    resolved,
    empty_patch: emptyPatch,
    patch_diagnostics: patchDiagnostics,
    // Backwards-compatible alias; this is no longer an enforcement gate.
    patch_format_gate: patchDiagnostics,
    patch_apply_success: patchApplySuccess,
    patch_generation_backend: llm.backend || PATCH_BACKEND,
    patch_generation_provider: llm.provider || null,
    patch_generation_model: llm.model || null,
    llm_patch_seconds: llm.llm_patch_seconds,
    agent_execution_time_seconds: llm.llm_patch_seconds,
    verifier_harness_seconds: verifier.verifier_harness_seconds,
    task_time_seconds_deprecated: round2(llm.llm_patch_seconds + verifier.verifier_harness_seconds),
    token_input: llm.usage.input,
    token_output: llm.usage.output,
    token_total: llm.usage.total,
    agent_execution_token_count: llm.usage.total,
    tool_call_count: llm.tool_call_count ?? null,
    tool_call_names: llm.tool_call_names || [],
    tool_call_source: llm.tool_call_source || "not_exposed",
    token_source: PATCH_BACKEND === "direct_llm"
      ? "Project LLM adapter chat/completions usage for task-execution patch generation only"
      : "OpenClaw agentMeta.usage for task-execution patch-generation call only",
    skill_file: path.relative(RUN_DIR, skillPath),
    prediction_file: path.relative(RUN_DIR, predPath),
    patch_chars: patch.length,
    patch_summary: summarizePatch(patch),
    verifier_status: verifier.status,
    verifier_attempt: verifierAttempt,
    verifier_log_file: verifier.log_file ? path.relative(RUN_DIR, verifier.log_file) : null,
    verifier_report_found: verifierReportFound,
    verifier_error_instances: verifierErrorInstances,
    verifier_infrastructure_ok: verifier.status === 0 && verifierReportFound && verifierErrorInstances === 0,
    verifier_skipped_by_patch_gate: false,
    verifier_stdout: String(verifier.stdout || "").slice(-4000),
    verifier_stderr: String(verifier.stderr || "").slice(-4000),
    verifier_summary: reportSummary ? {
      completed_instances: reportSummary.completed_instances ?? null,
      resolved_instances: reportSummary.resolved_instances ?? null,
      unresolved_instances: reportSummary.unresolved_instances ?? null,
      error_instances: reportSummary.error_instances ?? null,
      empty_patch_instances: reportSummary.empty_patch_instances ?? null,
    } : null,
    fail_to_pass_success: failToPassSuccess,
    fail_to_pass_failure: failToPassFailure,
    fail_to_pass_passed_count: failToPassSuccess.length,
    fail_to_pass_failed_count: failToPassFailure.length,
    pass_to_pass_failure: passToPassFailure,
    pass_to_pass_regression_count: passToPassFailure.length,
  };
}

function findInstanceReport(runId, instanceId) {
  const base = path.join(ROOT, "logs", "run_evaluation", runId);
  if (!fs.existsSync(base)) return null;
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(p);
      if (entry.isFile() && entry.name === "report.json" && p.includes(instanceId)) {
        return JSON.parse(fs.readFileSync(p, "utf8"))[instanceId] || null;
      }
    }
  }
  return null;
}

function inferPatchApplySuccessFromLogs(runId, instanceId) {
  const base = path.join(ROOT, "logs", "run_evaluation", runId);
  if (!fs.existsSync(base)) return null;
  const stack = [base];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(p);
      if (entry.isFile() && entry.name === "run_instance.log" && p.includes(instanceId)) {
        const text = fs.readFileSync(p, "utf8");
        if (/Patch Apply Failed|malformed patch|patch:\s+\*\*\*\*/i.test(text)) return false;
        if (/Applied patch|Running evaluation|Test output/i.test(text)) return true;
      }
    }
  }
  return null;
}

function feedbackFromVerifier(row) {
  const verifierText = `${row.verifier_stdout || ""}\n${row.verifier_stderr || ""}`;
  const patchFailureSignal = row.patch_apply_success === false
    || /malformed patch|patch apply failed|patch application failed|hunk|corrupt patch|invalid patch/i.test(verifierText);
  if (row.resolved) {
    return "Approving behavior: official SWE-bench verifier resolved the instance. Preserve the successful patch strategy and avoid speculative changes.";
  }
  if (patchFailureSignal) {
    return [
      "Correcting mistake: the official Verifier reported a patch-format or patch-application failure.",
      `Verifier diagnostics: ${verifierText.replace(/\s+/g, " ").slice(-1200) || "patch did not apply cleanly"}.`,
      "Generate a syntactically valid unified diff against the exact base commit; output only the repair_diff.",
    ].join(" ");
  }
  if (row.empty_patch) {
    return "Correcting mistake: the previous attempt produced an empty or invalid patch. Generate a real unified diff against production code.";
  }
  const failing = row.fail_to_pass_failure?.length ? row.fail_to_pass_failure.join(", ") : "the remaining FAIL_TO_PASS target";
  const passed = row.fail_to_pass_success?.length ? row.fail_to_pass_success.join(", ") : "none";
  const regressions = row.pass_to_pass_failure?.length ? row.pass_to_pass_failure.join(", ") : "";
  return [
    `Correcting mistake: official verifier did not resolve the instance.`,
    `FAIL_TO_PASS passed: ${passed}.`,
    `FAIL_TO_PASS still failing: ${failing}.`,
    regressions
      ? `PASS_TO_PASS regression detected (${row.pass_to_pass_regression_count}): ${regressions}. Use a minimal patch and preserve existing behavior.`
      : "No PASS_TO_PASS regression was reported; keep the next patch minimal and targeted.",
  ].join(" ");
}

function evolveSkillDeterministically({ previousSkill, row, feedback, previousAcceptedRow = null }) {
  const skillPatch = updateSkillWithReusableRules(previousSkill, row, feedback, previousAcceptedRow);
  const review = reviewSkillPatch({ stableSkill: previousSkill, candidateSkill: skillPatch.skill, operations: skillPatch.operations, row });
  const committed = review.recommendation === "accept_candidate";
  const policy = !committed
    ? "Skill Patch rejected by post-application safety/generalization/format review; keep the stable Skill and retain the review diagnostics."
    : row.value_gate_candidate_pass === false
      ? "Candidate failed ValueGate; keep the previous accepted result for scoring, but commit only the reviewed failure-derived Skill Patch."
      : row.resolved
        ? row.value_gate_candidate_pass === null
          ? "Baseline/no prior DeltaV yet; commit the reviewed reusable Skill Patch, not full round logs."
          : "DeltaV>0, commit the reviewed reusable Skill Patch, not full round logs."
        : "Verifier failed; commit the reviewed failure-derived Skill Patch, not the failed repair_diff as a successful strategy.";
  return {
    skill: committed ? skillPatch.skill : previousSkill,
    operations: committed ? skillPatch.operations : [],
    committed,
    review,
    policy,
  };
}

function reviewSkillPatch({ stableSkill, candidateSkill, operations = [], row = null }) {
  const stable = String(stableSkill || "");
  const candidate = String(candidateSkill || "");
  const operationDiagnostics = [];
  for (const operation of operations) {
    const op = operation?.op;
    if (!["append", "insert_after", "replace", "delete"].includes(op)) {
      operationDiagnostics.push(`unsupported_skill_patch_operation:${op || "missing"}`);
      continue;
    }
    if (op === "append" && !String(operation.text || "").trim()) operationDiagnostics.push("append_requires_text");
    if (["insert_after", "replace", "delete"].includes(op) && !String(operation.target || "")) {
      operationDiagnostics.push(`${op}_requires_target`);
    } else if (["insert_after", "replace", "delete"].includes(op) && !stable.includes(String(operation.target))) {
      operationDiagnostics.push(`${op}_target_not_found_in_stable_skill`);
    }
  }
  const patchText = operations.map((operation) => `${operation.text || ""} ${operation.target || ""}`).join("\n");
  const unsafe = /password|secret|api[_ -]?key|credential|private key|sudo|rm\s+-rf|exfiltrat|bypass auth|disable security|unauthorized/i.test(patchText);
  const instanceId = String(row?.instance_id || "");
  const taskSpecific = Boolean(instanceId && patchText.includes(instanceId));
  const oneOffAnswer = /\b(?:gold answer|exact answer|only this task|this exact instance|hard-code)\b/i.test(patchText);
  const dateOrArtifact = /\b(?:19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b|\b[\w.-]+\.(?:jsonl?|csv|pdf|tex|pptx|docx)\b/i.test(patchText);
  const schema = validateSkillSchema(candidate);
  const growth = candidate.length - stable.length;
  const sizeOk = growth <= Math.max(1500, Math.floor(stable.length * 0.4));
  const safetyOk = !unsafe;
  const generalizable = !taskSpecific && !oneOffAnswer;
  const formatValid = schema.valid && operationDiagnostics.length === 0;
  const blockingIssues = [
    ...(!row?.resolved && operations.length === 0 ? ["failed_trace_produced_no_skill_patch"] : []),
    ...operationDiagnostics,
    ...(unsafe ? ["unsafe_skill_patch_content"] : []),
    ...(taskSpecific ? ["skill_patch_contains_instance_specific_identifier"] : []),
    ...(oneOffAnswer ? ["skill_patch_contains_one_off_answer_or_instruction"] : []),
    ...(formatValid ? [] : [`skill_schema_invalid:${schema.missing.join(",")}`]),
    ...(sizeOk ? [] : ["skill_patch_growth_too_large"]),
  ];
  return {
    safe: safetyOk,
    generalizable,
    format_valid: formatValid,
    size_ok: sizeOk,
    blocking_issues: blockingIssues,
    warnings: [
      ...(dateOrArtifact ? ["skill_patch_mentions_task_artifact_or_date"] : []),
      ...(growth > Math.floor(stable.length * 0.2) ? ["skill_patch_is_large_but_within_limit"] : []),
    ],
    recommendation: blockingIssues.length ? "reject_candidate" : "accept_candidate",
    operation_count: operations.length,
    operations: operations.map((operation) => operation.op),
    growth_chars: growth,
    schema,
  };
}

function updateSkillWithReusableRules(previousSkill, row, feedback, previousAcceptedRow = null) {
  const operations = [];
  let nextSkill = previousSkill;
  const pushOperation = (operation) => {
    operations.push(operation);
    nextSkill = applySkillPatchOperation(nextSkill, operation);
  };

  if (row.resolved && nextSkill.includes("- Output evidence: pending real LLM patch.")) {
    pushOperation({
      op: "replace",
      target: "- Output evidence: pending real LLM patch.",
      text: "- Output evidence: latest accepted verifier-resolved patch.",
      reason: "Replace stale initial trace evidence after an accepted verifier-resolved candidate.",
    });
  }
  if (row.resolved && nextSkill.includes("- Feedback evidence: none yet.")) {
    pushOperation({
      op: "delete",
      target: "- Feedback evidence: none yet.\n",
      reason: "Delete stale no-feedback placeholder once verifier feedback exists.",
    });
  }

  const rules = [];
  if (row.resolved) {
    rules.push("For future SWE-bench repairs, keep the patch minimal once the verifier target is resolved; avoid speculative edits after a successful verifier signal.");
  }
  if (!row.resolved) {
    const failing = row.fail_to_pass_failure?.length ? row.fail_to_pass_failure.join(", ") : "remaining FAIL_TO_PASS tests";
    rules.push(`If the verifier still fails ${failing}, do not repeat the same patch shape; use the failure feedback to locate the semantic gap before generating the next diff.`);
  }
  if (row.patch_apply_success === true) {
    rules.push("Before returning a patch, ensure it is a clean unified diff with valid file headers and internally consistent hunk line counts.");
  }
  if (row.pass_to_pass_regression_count > 0) {
    rules.push("If PASS_TO_PASS regressions appear, reduce the patch scope and preserve existing behavior outside the failing target.");
  }
  const efficientRules = distillEfficientTraceRules(row, previousAcceptedRow);
  pushBulletPatchOperation({ skill: nextSkill, heading: "## Execution Rules", rules, pushOperation });
  pushBulletPatchOperation({ skill: nextSkill, heading: "## Pitfalls", rules: distillFailurePitfalls(row, feedback), pushOperation });
  pushBulletPatchOperation({ skill: nextSkill, heading: "## Efficient Trace Rules", rules: efficientRules, pushOperation });
  const localRules = distillTaskLocalTraceRules(row);
  pushBulletPatchOperation({ skill: nextSkill, heading: "## Task-Local Efficient Trace", rules: localRules, pushOperation });
  return { skill: nextSkill, operations };
}

function pushBulletPatchOperation({ skill, heading, rules, pushOperation }) {
  const uniqueRules = rules.filter((rule) => rule && !skill.includes(rule));
  if (!uniqueRules.length) return;
  const text = uniqueRules.map((rule) => `- ${rule}`).join("\n");
  const marker = `${heading}\n\n`;
  if (skill.includes(marker)) {
    pushOperation({
      op: "insert_after",
      target: marker,
      text: `${text}\n`,
      reason: `Insert distilled rule(s) under existing ${heading}.`,
    });
    return;
  }
  pushOperation({
    op: "append",
    text: `${heading}\n\n${text}\n`,
    reason: `Append new ${heading} section because no matching heading exists.`,
  });
}

function applySkillPatchOperation(content, operation) {
  const text = String(content || "");
  const op = operation?.op;
  if (op === "append") {
    return `${text.trimEnd()}\n\n${String(operation.text || "").trimEnd()}\n`;
  }
  if (op === "insert_after") {
    const target = String(operation.target || "");
    const idx = text.indexOf(target);
    if (idx < 0) return text;
    const insertAt = idx + target.length;
    return `${text.slice(0, insertAt)}${operation.text || ""}${text.slice(insertAt)}`;
  }
  if (op === "replace") {
    const target = String(operation.target || "");
    if (!target || !text.includes(target)) return text;
    return text.replace(target, operation.text || "");
  }
  if (op === "delete") {
    const target = String(operation.target || "");
    if (!target || !text.includes(target)) return text;
    return text.replace(target, "");
  }
  return text;
}

function distillEfficientTraceRules(row, previousAcceptedRow = null) {
  const rules = [];
  const summary = row.patch_summary || {};
  const comparison = row.value_comparison || {};
  const qualityPreserved = previousAcceptedRow
    ? Number(row.Q ?? 0) >= Number(previousAcceptedRow.Q ?? 0)
    : row.resolved;
  const timeImproved = Number(comparison.time_delta ?? 0) > 0;
  const tokenImproved = Number(comparison.token_delta ?? 0) > 0;
  if (qualityPreserved && (timeImproved || tokenImproved)) {
    rules.push(row.resolved
      ? "When a candidate preserves verifier correctness while reducing agent time or token cost, distill the execution path: start from the failing test and issue keywords, locate the narrow production hook first, and avoid broad repository or web exploration unless the local search is insufficient."
      : "When an unresolved candidate still reveals a safe, lower-cost execution path, distill the avoided detour, narrower search order, or reduced context into a conditional workflow rule; do not treat the unresolved repair_diff as accepted.");
  }
  if (row.resolved && summary.file_count === 1 && summary.hunks <= 1) {
    rules.push("Prefer a one-file, one-hunk production patch when the failing behavior has a single implementation hook; stop after the smallest verifier-satisfying diff.");
  }
  if (previousAcceptedRow && row.resolved && previousAcceptedRow.resolved && row.patch_chars <= previousAcceptedRow.patch_chars) {
    rules.push("After a resolved round, reproduce the same minimal fix shape before trying alternative patches; optimize by reducing exploration, not by changing unrelated code.");
  }
  if (row.patch_apply_success === true && summary.total_changed_lines > 0 && summary.total_changed_lines <= 6) {
    rules.push("For small verifier-targeted repairs, return the compact diff directly once the implementation hook is identified; do not add explanatory prose or test-only changes.");
  }
  return rules;
}

function distillTaskLocalTraceRules(row) {
  if (!row.resolved) return [];
  const summary = row.patch_summary || {};
  const files = Array.isArray(summary.files) ? summary.files : [];
  const rules = [];
  if (files.length) {
    rules.push(`For this instance, the accepted efficient trace touched only: ${files.join(", ")}.`);
  }
  if (summary.hunks) {
    rules.push(`For this instance, preserve the accepted patch shape: ${summary.file_count || files.length} file(s), ${summary.hunks} hunk(s), ${summary.added_lines || 0} added line(s), ${summary.removed_lines || 0} removed line(s).`);
  }
  if (row.fail_to_pass_success?.length) {
    rules.push(`For this instance, the accepted trace resolves FAIL_TO_PASS: ${row.fail_to_pass_success.join("; ")}.`);
  }
  return rules;
}

function distillFailurePitfalls(row, feedback = "") {
  if (row.resolved) return [];
  const rules = [];
  const failing = row.fail_to_pass_failure?.length ? row.fail_to_pass_failure.join("; ") : "";
  if (failing) {
    rules.push(`When ${failing} still fails, treat the previous patch as incomplete; preserve useful file localization but change the semantic fix in the next round.`);
  }
  if (row.patch_apply_success === false) {
    rules.push("If the official Verifier reports a malformed or non-applying repair_diff, correct the diff structure before reasoning about behavior.");
  }
  if (row.pass_to_pass_regression_count > 0) {
    rules.push("When PASS_TO_PASS regressions appear, discard broad behavior changes and switch to a narrower production hook that only targets FAIL_TO_PASS.");
  }
  if (feedback) {
    rules.push(`Use this verifier feedback as the next-round repair target: ${String(feedback).replace(/\s+/g, " ").slice(0, 260)}.`);
  }
  return rules;
}

function valueGateRetryFeedback(row, valueAttempt) {
  return [
    "Correcting mistake: candidate patch passed patch-format/verifier execution but failed the result value gate.",
    `ValueGate attempt: ${valueAttempt}/${VALUE_GATE_MAX_ATTEMPTS}.`,
    `DeltaV=${row.value_comparison?.delta_v}; Q=${row.value_gate?.Q}; agent_time=${row.value_gate?.c_time}; agent_token=${row.value_gate?.c_token}.`,
    row.value_comparison?.quality_delta < 0 ? "Q regressed; restore task correctness." : null,
    row.value_comparison?.time_delta < 0 ? "Agent execution time increased; simplify the strategy and patch." : null,
    row.value_comparison?.token_delta < 0 ? "Agent token cost increased; reduce unnecessary context and produce a smaller diff." : null,
    "Regenerate a candidate that improves DeltaV while preserving verifier correctness.",
  ].filter(Boolean).join(" ");
}

function carryForwardOrFailure({ instance, round, previousAcceptedRow, reason, attempts = [] }) {
  if (previousAcceptedRow) {
    return {
      ...previousAcceptedRow,
      round,
      accepted_metric_available: true,
      carried_forward: true,
      carried_forward_from_round: previousAcceptedRow.round,
      final_decision: "carried_forward_previous_result",
      carry_forward_reason: reason,
      rejected_attempt_count: attempts.length,
      rejected_attempt_labels: attempts.map((attempt) => attempt.attempt_label).filter(Boolean),
      skill_patch_operations: [],
      skill_patch_review: null,
      value_attempt: null,
      patch_attempt: null,
    };
  }
  return {
    arm: ARM,
    instance_id: instance.instance_id,
    repo: instance.repo,
    round,
    accepted_metric_available: false,
    Q: 0,
    resolved: false,
    carried_forward: false,
    final_decision: "failed_no_previous_result",
    carry_forward_reason: reason,
    rejected_attempt_count: attempts.length,
    rejected_attempt_labels: attempts.map((attempt) => attempt.attempt_label).filter(Boolean),
    skill_patch_operations: [],
    skill_patch_review: null,
    patch_apply_success: false,
    agent_execution_time_seconds: 0,
    verifier_harness_seconds: 0,
    agent_execution_token_count: 0,
    fail_to_pass_passed_count: 0,
    fail_to_pass_failed_count: 0,
    pass_to_pass_regression_count: 0,
    value_gate_candidate_pass: false,
  };
}

function computeRoundValueGate({ Q, agentExecutionSeconds, agentExecutionTokens, baselineValueGate = null }) {
  const alpha = Number(process.env.VALUE_ALPHA || 1);
  const epsilon = Number(process.env.VALUE_EPSILON || 1e-6);
  const cTime = nonNegative(agentExecutionSeconds);
  const cToken = nonNegative(agentExecutionTokens);
  const baseTime = nonNegative(baselineValueGate?.c_time_base ?? baselineValueGate?.c_time ?? cTime);
  const baseToken = nonNegative(baselineValueGate?.c_token_base ?? baselineValueGate?.c_token ?? cToken);
  const timeTerm = Math.log((baseTime + epsilon) / (cTime + epsilon));
  const tokenTerm = Math.log((baseToken + epsilon) / (cToken + epsilon));
  return {
    formula: "V=alpha*Q+log((c_time(base)+epsilon)/(c_time(k)+epsilon))+log((c_token(base)+epsilon)/(c_token(k)+epsilon))",
    alpha,
    epsilon,
    Q,
    c_time_base: round4(baseTime),
    c_time: round4(cTime),
    c_token_base: round4(baseToken),
    c_token: round4(cToken),
    time_term: round4(timeTerm),
    token_term: round4(tokenTerm),
    V: round4(alpha * Number(Q || 0) + timeTerm + tokenTerm),
    cost_scope: "agent_execution_only",
  };
}

function compareRoundValue({ before, after }) {
  const alpha = Number(after?.alpha ?? before?.alpha ?? 1);
  const epsilon = Number(after?.epsilon ?? before?.epsilon ?? 1e-6);
  const qualityDelta = alpha * (Number(after?.Q ?? 0) - Number(before?.Q ?? 0));
  const timeDelta = Math.log((nonNegative(before?.c_time) + epsilon) / (nonNegative(after?.c_time) + epsilon));
  const tokenDelta = Math.log((nonNegative(before?.c_token) + epsilon) / (nonNegative(after?.c_token) + epsilon));
  const deltaV = qualityDelta + timeDelta + tokenDelta;
  return {
    formula: "DeltaV=alpha*(Q(k+1)-Q(k))+log((time(k)+epsilon)/(time(k+1)+epsilon))+log((token(k)+epsilon)/(token(k+1)+epsilon))",
    quality_delta: round4(qualityDelta),
    time_delta: round4(timeDelta),
    token_delta: round4(tokenDelta),
    delta_v: round4(deltaV),
    improved: deltaV > 0,
    decision_rule: "candidate passes only when verifier correctness is preserved, PASS_TO_PASS has no regression, and DeltaV > 0",
  };
}

function decideValueGatePass({ previousValueGate = null, currentRow }) {
  if (!previousValueGate) {
    return {
      pass: null,
      reason: "baseline_round_no_previous_value_gate",
    };
  }
  const previousQ = Number(previousValueGate?.Q ?? 0);
  const currentQ = Number(currentRow?.value_gate?.Q ?? currentRow?.Q ?? 0);
  if (currentQ < previousQ) {
    return {
      pass: false,
      reason: "quality_regressed_q_decreased",
    };
  }
  if (!currentRow?.resolved) {
    return {
      pass: false,
      reason: "quality_not_resolved",
    };
  }
  if (Number(currentRow?.pass_to_pass_regression_count || 0) > 0) {
    return {
      pass: false,
      reason: "pass_to_pass_regression",
    };
  }
  const deltaV = Number(currentRow?.value_comparison?.delta_v ?? 0);
  return {
    pass: deltaV > 0,
    reason: deltaV > 0 ? "delta_v_positive" : "delta_v_not_positive",
  };
}


function latestRowsByRound(rows) {
  const byRound = new Map();
  for (const row of rows) {
    const round = Number(row.round);
    if (!Number.isFinite(round)) continue;
    byRound.set(round, row);
  }
  return byRound;
}

function isRoundCompleteForResume(row) {
  if (!row || !row.final_decision) return false;
  if (row.infrastructure_failure === true) return false;
  if (["llm_generation_failed_after_retries", "verifier_infrastructure_failed_after_retries"].includes(row.final_decision)) return false;
  return true;
}

function stateAfterCompletedRound({ instance, round, row, skill, executionFeedback, baselineValueGate, previousValueGate, previousAcceptedRow }) {
  const postRoundSkill = readPostRoundSkill({ instance, round }) || skill;
  const nextValueGate = row.value_gate || previousValueGate;
  return {
    skill: postRoundSkill,
    executionFeedback: feedbackFromVerifier(row) || executionFeedback,
    baselineValueGate: baselineValueGate || row.value_gate || null,
    previousValueGate: nextValueGate,
    previousAcceptedRow: row.accepted_metric_available === false ? previousAcceptedRow : row,
  };
}

function readPostRoundSkill({ instance, round }) {
  const candidates = [
    path.join(RUN_DIR, "exported_skills", `${instance.instance_id}__after_round_${pad(round)}.SKILL.md`),
    path.join(RUN_DIR, "skills", `${instance.instance_id}__round_${pad(round + 1)}.SKILL.md`),
  ];
  const found = candidates.find((file) => fs.existsSync(file) && fs.statSync(file).size > 0);
  return found ? fs.readFileSync(found, "utf8") : null;
}

function infrastructureFailureRowFromError({ error, instance, round, skillPath }) {
  if (error?.llm_failure) {
    return {
      arm: ARM,
      instance_id: instance.instance_id,
      repo: instance.repo,
      round,
      accepted_metric_available: false,
      infrastructure_failure: true,
      infrastructure_failure_type: "llm_generation",
      infrastructure_error: String(error.llm_error || error.message || "unknown LLM failure").slice(0, 4000),
      llm_retry_errors: error.llm_retry_errors || [],
      final_decision: "llm_generation_failed_after_retries",
      Q: 0,
      resolved: false,
      empty_patch: true,
      patch_apply_success: null,
      patch_generation_backend: PATCH_BACKEND,
      patch_generation_provider: projectEnv.llm.provider || null,
      patch_generation_model: projectEnv.llm.model || null,
      skill_file: path.relative(RUN_DIR, skillPath),
      agent_execution_time_seconds: Number(error.llm_seconds || 0),
      llm_patch_seconds: Number(error.llm_seconds || 0),
      verifier_harness_seconds: 0,
      agent_execution_token_count: 0,
      token_input: 0,
      token_output: 0,
      token_total: 0,
      tool_call_count: null,
      verifier_status: null,
      verifier_report_found: false,
      verifier_infrastructure_ok: false,
      fail_to_pass_passed_count: 0,
      fail_to_pass_failed_count: 0,
      pass_to_pass_regression_count: 0,
      skill_update_committed: false,
      skill_patch_operations: [],
      skill_patch_review: null,
    };
  }
  if (error?.verifier_failure && error.verifier_row) {
    return {
      ...error.verifier_row,
      accepted_metric_available: false,
      infrastructure_failure: true,
      infrastructure_failure_type: "verifier",
      infrastructure_error: String(error.message || "verifier failed").slice(0, 4000),
      final_decision: "verifier_infrastructure_failed_after_retries",
      verifier_infrastructure_ok: false,
      skill_update_committed: false,
      skill_patch_operations: [],
      skill_patch_review: null,
    };
  }
  return null;
}

function appendOrReplaceRoundJsonl(file, value) {
  const rows = readJsonl(file).filter((row) => !(row.instance_id === value.instance_id && Number(row.round) === Number(value.round)));
  rows.push(value);
  rows.sort((a, b) => Number(a.round || 0) - Number(b.round || 0));
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
}

function appendJsonl(file, value) {
  fs.appendFileSync(file, `${JSON.stringify(value)}\n`);
}

function summarize(rows) {
  const attemptCostRows = summarizeAttemptCosts(readJsonl(path.join(RUN_DIR, "attempts.jsonl")));
  const byRound = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const group = rows.filter((r) => r.round === round);
    const attemptGroup = attemptCostRows.filter((r) => r.round === round && Number(r.agent_execution_time_seconds) > 0);
    const acceptedGroup = group.filter((r) => r.accepted_metric_available !== false && Number(r.agent_execution_time_seconds) > 0);
    byRound.push({
      round,
      n: group.length,
      pass_count: group.reduce((total, row) => total + (Number(row.Q) === 1 ? 1 : 0), 0),
      Q_mean: mean(group.map((r) => r.Q)),
      Q_std: std(group.map((r) => r.Q)),
      pass_rate: mean(group.map((r) => r.Q)),
      fail_rate: 1 - mean(group.map((r) => r.Q)),
      // Agent cost is attempt-level, so malformed repair_diff attempts sent to Verifier remain visible.
      agent_execution_time_mean: mean(attemptGroup.map((r) => r.agent_execution_time_seconds)),
      agent_execution_time_std: std(attemptGroup.map((r) => r.agent_execution_time_seconds)),
      agent_execution_cost_n: attemptGroup.length,
      // Keep the accepted/carry-forward round fields separately for auditability.
      accepted_round_agent_execution_time_mean: mean(acceptedGroup.map((r) => r.agent_execution_time_seconds)),
      accepted_round_agent_execution_time_std: std(acceptedGroup.map((r) => r.agent_execution_time_seconds)),
      verifier_harness_seconds_mean: mean(group.map((r) => r.verifier_harness_seconds)),
      agent_execution_token_mean: mean(attemptGroup.map((r) => r.agent_execution_token_count)),
      agent_execution_token_std: std(attemptGroup.map((r) => r.agent_execution_token_count)),
      tool_call_mean: mean(attemptGroup.map((r) => r.tool_call_count)),
      tool_call_std: std(attemptGroup.map((r) => r.tool_call_count)),
      accepted_round_agent_execution_token_mean: mean(acceptedGroup.map((r) => r.agent_execution_token_count)),
      accepted_round_agent_execution_token_std: std(acceptedGroup.map((r) => r.agent_execution_token_count)),
      accepted_round_tool_call_mean: mean(acceptedGroup.map((r) => r.tool_call_count)),
      accepted_round_tool_call_std: std(acceptedGroup.map((r) => r.tool_call_count)),
      accepted_cost_n: acceptedGroup.length,
      patch_apply_success_rate: mean(group.map((r) => r.patch_apply_success === true ? 1 : r.patch_apply_success === false ? 0 : null)),
      fail_to_pass_passed_mean: mean(group.map((r) => r.fail_to_pass_passed_count)),
      pass_to_pass_regression_mean: mean(group.map((r) => r.pass_to_pass_regression_count)),
    });
  }
  return {
    benchmark: "SWE-bench Verified",
    run_id: RUN_ID,
    accounting: manifest.accounting,
    rows,
    attempt_cost_rows: attemptCostRows,
    by_round: byRound,
  };
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function readJsonl(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function summarizeAttemptCosts(attempts) {
  const byInstanceRound = new Map();
  for (const attempt of attempts) {
    // This record is appended after the real attempt as a ValueGate audit copy;
    // exclude it or the failed candidate would be charged twice.
    if (attempt.record_type === "value_gate_rejected_candidate") continue;
    const round = Number(attempt.round);
    const instanceId = String(attempt.instance_id || "");
    if (!Number.isFinite(round) || !instanceId) continue;
    const key = `${round}::${instanceId}`;
    const current = byInstanceRound.get(key) || {
      round,
      instance_id: instanceId,
      agent_execution_time_seconds: 0,
      agent_execution_token_count: 0,
      attempt_count: 0,
      tool_call_count: 0,
      tool_calls_observed: false,
    };
    current.agent_execution_time_seconds += nonNegative(attempt.agent_execution_time_seconds);
    current.agent_execution_token_count += nonNegative(attempt.agent_execution_token_count);
    if (attempt.tool_call_count != null && Number.isFinite(Number(attempt.tool_call_count))) {
      current.tool_call_count += nonNegative(attempt.tool_call_count);
      current.tool_calls_observed = true;
    }
    current.attempt_count += 1;
    byInstanceRound.set(key, current);
  }
  return [...byInstanceRound.values()].map((row) => ({
    ...row,
    agent_execution_time_seconds: round4(row.agent_execution_time_seconds),
    agent_execution_token_count: Math.round(row.agent_execution_token_count),
    tool_call_count: row.tool_calls_observed ? row.tool_call_count : null,
    tool_calls_observed: row.tool_calls_observed,
  }));
}

function mean(values) {
  const xs = values.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  return xs.length ? round4(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
}

function std(values) {
  const xs = values.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  if (xs.length <= 1) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return round4(Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)));
}

function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

function round4(n) {
  return Math.round(Number(n) * 10000) / 10000;
}

function nonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function hfOfflineEnv() {
  const env = {
    ...process.env,
    HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1",
    HF_DATASETS_OFFLINE: process.env.HF_DATASETS_OFFLINE || "1",
  };
  if (process.env.SWEBENCH_HF_HOME) env.HF_HOME = process.env.SWEBENCH_HF_HOME;
  return env;
}

function openClawEnv() {
  const env = { ...process.env };
  delete env.CODEX_SANDBOX_NETWORK_DISABLED;
  delete env.Codex_SANDBOX_NETWORK_DISABLED;
  return env;
}

function shellQuote(value) {
  return /[^A-Za-z0-9_./:=,-]/.test(value) ? JSON.stringify(value) : value;
}

function safeVerifierRunId(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, "_");
}

function renderReport(summary) {
  const lines = [
    "# Real LLM SWE-bench Verified Patch Generation",
    "",
    `- Run: \`${RUN_ID}\``,
    "- Q: `1 if official SWE-bench resolved=true else 0`",
    "- Final accepted table: Q/time/token/tool calls are read from rounds.jsonl, where rejected later rounds carry forward the previous accepted row. Audit table: actual agent time/token/tool calls are summed from attempts.jsonl, including failed attempts.",
    "",
    "| Round | Pass/total | Pass Q | Accepted time mean | Accepted time std | Accepted token mean | Accepted token std | Accepted tool calls mean | Accepted tool calls std | Patch apply rate | FTP passed mean | PTP regression mean |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of summary.by_round) {
    lines.push(
      `| ${row.round} | ${row.pass_count}/${row.n} | ${row.Q_mean} | ${row.accepted_round_agent_execution_time_mean ?? "N/A"} | ${row.accepted_round_agent_execution_time_std ?? "N/A"} | ${row.accepted_round_agent_execution_token_mean ?? "N/A"} | ${row.accepted_round_agent_execution_token_std ?? "N/A"} | ${row.accepted_round_tool_call_mean ?? "N/A"} | ${row.accepted_round_tool_call_std ?? "N/A"} | ${row.patch_apply_success_rate} | ${row.fail_to_pass_passed_mean} | ${row.pass_to_pass_regression_mean} |`,
    );
  }
  lines.push(
    "",
    "## Actual Attempt Cost Audit",
    "",
    "| Round | Actual agent time mean | Actual token mean | Actual tool calls mean | Cost samples |",
    "| --- | ---: | ---: | ---: | ---: |",
  );
  for (const row of summary.by_round) {
    lines.push(`| ${row.round} | ${row.agent_execution_time_mean} | ${row.agent_execution_token_mean} | ${row.tool_call_mean ?? "N/A"} | ${row.agent_execution_cost_n} |`);
  }
  return `${lines.join("\n")}\n`;
}
