#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createOpenClawAdapter } from "../../../server/adapters/openclaw.adapter.js";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/benchmark/ifeval/instruction_following_eval/data/input_data.jsonl");
const output = path.resolve(readArg("output") || "experiments/skill-evolution/results/ifeval-mini2/openclaw-output.jsonl");
const keys = (readArg("keys") || "1001,3757").split(",").map((item) => Number(item.trim())).filter(Number.isFinite);
const timeoutSeconds = Number(readArg("timeout") || 180);
const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const selected = keys.map((key) => {
  const row = rows.find((item) => item.key === key);
  if (!row) throw new Error(`IFEval key not found: ${key}`);
  return row;
});
const wallStarted = performance.now();
const records = [];
for (let index = 0; index < selected.length; index += 1) {
  const record = await runItem(selected[index], index);
  records.push(record);
}
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${records.map(JSON.stringify).join("\n")}\n`);
const instructionTotal = records.reduce((sum, record) => sum + record.eval.instruction_total, 0);
const instructionPassed = records.reduce((sum, record) => sum + record.eval.instruction_passed, 0);
console.log(JSON.stringify({
  benchmark: "IFEval official data mini smoke",
  tasks: records.length,
  output,
  keys,
  execution_successes: records.filter((record) => record.metadata.execution_success).length,
  fallbacks: records.filter((record) => record.metadata.fallback_used).length,
  prompt_level_accuracy: round(records.filter((record) => record.eval.follow_all_instructions).length / records.length),
  instruction_level_accuracy: instructionTotal ? round(instructionPassed / instructionTotal) : null,
  wall_seconds: roundSeconds(performance.now() - wallStarted),
  official_full_ifeval_score: false,
}, null, 2));

async function runItem(item, index) {
  const prompt = [
    "This is an evaluation-only IFEval instruction-following task.",
    "Follow every instruction in the USER prompt exactly.",
    "Return only the answer to the prompt. Do not mention the benchmark.",
    "",
    "<USER_PROMPT>",
    item.prompt,
    "</USER_PROMPT>",
  ].join("\n");
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: timeoutSeconds * 1000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey: `agent:main:ifeval-mini:v1:${item.key}`,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds,
    },
  });
  const started = performance.now();
  const result = await adapter.execute({
    task: { id: `ifeval-${item.key}`, question: prompt },
    subtask: { id: `ifeval-${item.key}-eval`, goal: "Follow all user-visible formatting and content instructions exactly." },
    skill: {
      id: "ifeval_instruction_following",
      name: "Instruction Following Contract",
      description: "Prioritize explicit format, punctuation, length, and constrained-response instructions.",
      tags: ["instruction_following", "format", "constraints"],
      content: [
        "# Instruction Following Contract",
        "",
        "description: Follow explicit user constraints exactly.",
        "activation_condition: Use for prompts with detectable output constraints such as punctuation bans, constrained answers, placeholders, casing, or length.",
        "",
        "## Workflow",
        "",
        "- Identify every explicit constraint before answering.",
        "- Satisfy content and format constraints simultaneously.",
        "- If constrained to one of several phrases, output one allowed phrase directly.",
        "",
        "## Constraints",
        "",
        "- Do not add extra explanation when the prompt asks for a direct constrained answer.",
        "- Respect punctuation bans over stylistic flourish.",
        "",
        "## Verification",
        "",
        "- Re-check the final answer against every explicit instruction.",
        "",
        "## Examples",
        "",
        "- If asked to avoid commas, ensure the final answer contains no comma characters.",
      ].join("\n"),
    },
  });
  const modelOutput = String(result.result || "");
  const evalResult = evaluate(item, modelOutput);
  const record = {
    key: item.key,
    prompt: item.prompt,
    instruction_id_list: item.instruction_id_list,
    kwargs: item.kwargs,
    model_output: modelOutput,
    eval: evalResult,
    metadata: {
      evaluation_only: true,
      source: "google-research IFEval input_data.jsonl",
      mini_validation_index: index,
      openclaw_provider: result.traces?.[0]?.payload?.provider || result.raw?.provider || null,
      openclaw_model: result.traces?.[0]?.payload?.model || result.raw?.model || null,
      usage: result.traces?.[0]?.payload?.usage || null,
      runtime_seconds: roundSeconds(performance.now() - started),
      fallback_used: Boolean(result.fallback_used),
      execution_success: Boolean(result.used_openclaw_cli && result.result && !result.fallback_used && !result.error),
      execution_error: result.error || null,
    },
  };
  console.error(`[${index + 1}/${selected.length}] key=${item.key} success=${record.metadata.execution_success} follow_all=${evalResult.follow_all_instructions} runtime=${record.metadata.runtime_seconds}s`);
  return record;
}

function evaluate(item, output) {
  const checks = item.instruction_id_list.map((instructionId) => ({
    instruction_id: instructionId,
    pass: checkInstruction(instructionId, output),
  }));
  return {
    evaluator: "minimal IFEval-compatible checker for selected instruction ids",
    official_full_ifeval_score: false,
    instruction_total: checks.length,
    instruction_passed: checks.filter((check) => check.pass).length,
    follow_instruction_list: checks,
    follow_all_instructions: checks.every((check) => check.pass),
  };
}

function checkInstruction(instructionId, output) {
  const text = String(output || "").trim();
  if (instructionId === "punctuation:no_comma") return !/,/.test(text);
  if (instructionId === "detectable_format:constrained_response") {
    return ["My answer is yes.", "My answer is no.", "My answer is maybe."].some((option) => text.includes(option));
  }
  throw new Error(`Unsupported mini evaluator instruction: ${instructionId}`);
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

function round(value) {
  return Math.round(Number(value) * 1000) / 1000;
}

function roundSeconds(milliseconds) {
  return round(milliseconds / 1000);
}
