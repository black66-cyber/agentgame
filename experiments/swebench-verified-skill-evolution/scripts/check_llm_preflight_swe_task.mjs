#!/usr/bin/env node
import { performance } from "node:perf_hooks";
import { spawnSync } from "node:child_process";
import path from "node:path";

configureEnvironmentFromArgs();
const { env } = await import("../../../server/config/env.js");
const { createLlmAdapter } = await import("../../../server/adapters/llm.adapter.js");

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const VENV_PY = path.join(ROOT, ".venv", "bin", "python");
const instanceId = arg("--instance-id") || "pylint-dev__pylint-7080";
const repeat = Math.max(1, Number(arg("--repeat") || 1));
const minSuccesses = Math.max(1, Number(arg("--min-successes") || repeat));
const delayMs = Math.max(0, Number(arg("--delay-ms") || 1000));
const previewChars = Math.max(0, Number(arg("--preview-chars") || 1200));
const dryRun = flag("--dry-run");
const adapter = createLlmAdapter(env.llm);

printConfig("swe-task");
const instance = loadInstance(instanceId);
const fullPrompt = buildPatchPrompt({ instance, skill: initialSkill(instance), previousFeedback: "Initial attempt. Generate a minimal production-code patch.", round: 1 });
const promptInfo = applyPromptCharLimit(fullPrompt);
console.log("[llm-preflight] swe_task " + JSON.stringify({
  instance_id: instance.instance_id,
  repo: instance.repo,
  difficulty: instance.difficulty || null,
  problem_statement_chars: String(instance.problem_statement || "").length,
  fail_to_pass_chars: JSON.stringify(instance.FAIL_TO_PASS || "").length,
  pass_to_pass_chars: JSON.stringify(instance.PASS_TO_PASS || "").length,
  prompt_original_chars: promptInfo.original_chars,
  prompt_chars: promptInfo.final_chars,
  prompt_truncated: promptInfo.truncated,
  prompt_max_chars: promptInfo.max_chars,
}));

if (dryRun) process.exit(0);
if (!adapter.isEnabled()) {
  console.error("[llm-preflight] disabled: configure LLM_PROVIDER, LLM_BASE_URL, LLM_MODEL, and LLM_API_KEY/OPENAI_API_KEY.");
  process.exit(2);
}

let successes = 0;
for (let i = 1; i <= repeat; i += 1) {
  const started = performance.now();
  console.log(`[llm-preflight] swe-task attempt=${i}/${repeat} start prompt_chars=${promptInfo.final_chars}/${promptInfo.original_chars} truncated=${promptInfo.truncated}`);
  const result = await adapter.generateText({
    purpose: "swebench_llm_preflight_real_task_patch",
    system: [
      "You are a software repair agent participating in SWE-bench Verified.",
      "Return only a valid unified diff patch. Do not include markdown fences or commentary.",
      "Prefer the smallest production-code change that resolves FAIL_TO_PASS without regressing PASS_TO_PASS.",
    ].join("\n"),
    prompt: promptInfo.text,
    temperature: 0.2,
    fallback: "",
  });
  const seconds = Number(((performance.now() - started) / 1000).toFixed(2));
  const text = String(result.text || "").trim();
  const diagnostics = validatePatchLike(text);
  const ok = Boolean(result.used_llm) && diagnostics.length === 0;
  if (ok) successes += 1;
  console.log(JSON.stringify({
    attempt: i,
    seconds,
    ok,
    used_llm: Boolean(result.used_llm),
    error: result.error || null,
    diagnostics,
    prompt_chars: promptInfo.final_chars,
    prompt_original_chars: promptInfo.original_chars,
    prompt_truncated: promptInfo.truncated,
    text_preview: text.slice(0, previewChars),
    usage: result.usage || null,
  }));
  if (i < repeat && delayMs > 0) await delay(delayMs);
}

const summary = { mode: "swe-task", instance_id: instanceId, repeat, min_successes: minSuccesses, successes, passed: successes >= minSuccesses };
console.log("[llm-preflight] summary " + JSON.stringify(summary));
process.exit(summary.passed ? 0 : 1);

function loadInstance(id) {
  const script = `
from datasets import load_dataset
import json
instance_id = ${JSON.stringify(id)}
ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
for ex in ds:
    if ex["instance_id"] == instance_id:
        print(json.dumps({
            "instance_id": ex["instance_id"],
            "repo": ex["repo"],
            "base_commit": ex["base_commit"],
            "difficulty": ex.get("difficulty"),
            "problem_statement": ex["problem_statement"],
            "patch": ex.get("patch") or "",
            "FAIL_TO_PASS": ex.get("FAIL_TO_PASS"),
            "PASS_TO_PASS": ex.get("PASS_TO_PASS"),
        }, ensure_ascii=False))
        raise SystemExit(0)
raise SystemExit("missing instance id: " + instance_id)
`;
  const result = spawnSync(VENV_PY, ["-c", script], { encoding: "utf8", env: hfOfflineEnv(), maxBuffer: 1024 * 1024 * 20 });
  if (result.status !== 0) throw new Error(`load instance failed:\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout.slice(result.stdout.indexOf("{")));
}

function buildPatchPrompt({ instance, skill, previousFeedback, round }) {
  return [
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
    "ValueGate attempt: 1/1",
    "repair_diff attempt: 1",
  ].join("\n");
}

function initialSkill(instance) {
  return `# SWE-bench Verified Code Repair

id: swebench_verified_code_repair
name: SWE-bench Verified Code Repair
tags: swebench, code-repair, verifier
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: Use when a future task requires generating a minimal patch for a SWE-bench Verified issue.
location: experiments/swebench-verified-skill-evolution/runs/<run_id>/skills/<instance>__round_<round>.SKILL.md

## Purpose

- Generate minimal production-code patches for real GitHub issues and use official SWE-bench verifier feedback to repair them.

## Steps

- Identify the expected behavior from the issue.
- Locate the likely implementation hook or dispatch table.
- Produce a minimal unified diff.
- After verifier failure, use failing FAIL_TO_PASS tests to repair the next patch.

## Execution Rules

- Do not include markdown fences around the patch.
- Do not modify tests in the model prediction.
- Preserve PASS_TO_PASS behavior.
- Keep the patch minimal and scoped to the issue.

## Output Contract

- Output only a unified diff beginning with "diff --git".

## Verification

- Official SWE-bench Docker verifier decides Q.

## Trace Basis

- Instance id: ${instance.instance_id}
- Output evidence: pending real LLM patch.
- Feedback evidence: none yet.
- Acceptance/value evidence: accepted=false, value_gate=pending.
`;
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

function validatePatchLike(text) {
  const diagnostics = [];
  if (!text.trim()) diagnostics.push("empty_response");
  if (!text.includes("diff --git ")) diagnostics.push("missing_diff_git_header");
  if (!/^---\s+/m.test(text)) diagnostics.push("missing_old_file_header");
  if (!/^\+\+\+\s+/m.test(text)) diagnostics.push("missing_new_file_header");
  if (!/^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/m.test(text)) diagnostics.push("missing_hunk_header");
  if (/```/.test(text)) diagnostics.push("contains_markdown_fence");
  return diagnostics;
}

function configureEnvironmentFromArgs() {
  setEnvFromArg("--provider", "LLM_PROVIDER");
  setEnvFromArg("--base-url", "LLM_BASE_URL");
  setEnvFromArg("--model", "LLM_MODEL");
  setEnvFromArg("--timeout-ms", "LLM_TIMEOUT_MS");
  setEnvFromArg("--max-tokens", "LLM_MAX_TOKENS");
  setEnvFromArg("--prompt-max-chars", "LLM_PROMPT_MAX_CHARS");
  const apiKeyEnv = arg("--api-key-env");
  if (apiKeyEnv) {
    const key = process.env[apiKeyEnv];
    if (!key) throw new Error(`--api-key-env ${apiKeyEnv} is not set in the environment`);
    process.env.LLM_API_KEY = key;
  }
}

function setEnvFromArg(name, envName) {
  const value = arg(name);
  if (value !== null && value !== undefined && value !== "") process.env[envName] = value;
}

function printConfig(mode) {
  console.log("[llm-preflight] config " + JSON.stringify({
    mode,
    provider: env.llm.provider,
    baseUrl: env.llm.baseUrl,
    model: env.llm.model,
    timeoutMs: env.llm.timeoutMs,
    maxTokens: env.llm.maxTokens || null,
    hasApiKey: Boolean(env.llm.apiKey),
  }));
}

function hfOfflineEnv() {
  return {
    ...process.env,
    HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1",
    HF_DATASETS_OFFLINE: process.env.HF_DATASETS_OFFLINE || "1",
  };
}

function arg(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : null;
}

function flag(name) {
  return process.argv.includes(name);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
