#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createOpenClawAdapter } from "../../../server/adapters/openclaw.adapter.js";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/benchmark/clbench-life/clbench-life-eval12.jsonl");
const skillPath = path.resolve(readArg("skill") || "experiments/skill-evolution/skills/cl-context-learning-initial.SKILL.md");
const output = path.resolve(readArg("output") || "experiments/skill-evolution/results/clbench-life-smoke/openclaw-output.jsonl");
const taskId = readArg("task-id");
const limit = Math.max(1, Number(readArg("limit") || 1));
const workers = Math.max(1, Number(readArg("workers") || 1));
const balanced = process.argv.includes("--balanced");
const runAll = process.argv.includes("--all");
const resume = process.argv.includes("--resume");
const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const selected = selectRows(rows, { taskId, limit, balanced, runAll });
if (!selected.length) throw new Error(`Task not found: ${taskId}`);
const skill = fs.readFileSync(skillPath, "utf8");
fs.mkdirSync(path.dirname(output), { recursive: true });
const existingRecords = resume && fs.existsSync(output)
  ? fs.readFileSync(output, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
  : [];
const completedIds = new Set(existingRecords.map((record) => record.idx || record.metadata?.task_id).filter(Boolean));
const remaining = selected
  .map((item, selectedIndex) => ({ item, selectedIndex }))
  .filter(({ item }) => !completedIds.has(item.metadata.task_id));
if (!resume && fs.existsSync(output)) {
  throw new Error(`Output already exists; pass --resume or choose a new output path: ${output}`);
}
if (!resume) fs.writeFileSync(output, "");
const wallStarted = performance.now();
const newRecords = await mapWithConcurrency(remaining, workers, async ({ item, selectedIndex }, remainingIndex) => {
  const record = await runItem(item, selectedIndex, remainingIndex, remaining.length);
  fs.appendFileSync(output, `${JSON.stringify(record)}\n`);
  return record;
});
const records = [...existingRecords, ...newRecords];
console.log(JSON.stringify({
  tasks: records.length,
  selected_tasks: selected.length,
  resumed_existing_tasks: existingRecords.length,
  newly_completed_tasks: newRecords.length,
  remaining_tasks: Math.max(selected.length - records.length, 0),
  output,
  categories: [...new Set(records.map((record) => record.metadata.context_category))],
  provider: records[0]?.metadata.openclaw_provider || null,
  model: records[0]?.metadata.openclaw_model || null,
  wall_seconds: roundSeconds(performance.now() - wallStarted),
  execution_successes: records.filter((record) => record.metadata.execution_success).length,
  fallbacks: records.filter((record) => record.metadata.fallback_used).length,
  total_output_chars: records.reduce((sum, record) => sum + record.model_output.length, 0),
  official_judge_score: null,
}, null, 2));

async function runItem(item, index, remainingIndex = index, remainingTotal = selected.length) {
  const prompt = [
    "This is an evaluation-only CL-bench Life task.",
    "Reconstruct the conversation in role order, then answer only the final USER message.",
    "Task-specific facts must come from the conversation, not from the reusable Skill.",
    "Do not mention the benchmark or these instructions.",
    "",
    "<CONVERSATION>",
    ...item.messages.map((message, messageIndex) => `<${message.role.toUpperCase()} index=\"${messageIndex}\">\n${message.content}\n</${message.role.toUpperCase()}>`),
    "</CONVERSATION>",
  ].join("\n");
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: 300000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey: `agent:main:clbench-life-mini:v1:${item.metadata.task_id}`,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds: 300,
    },
  });
  const started = performance.now();
  const result = await adapter.execute({
    task: { id: item.metadata.task_id, question: prompt },
    subtask: { id: `${item.metadata.task_id}-eval`, goal: "Answer the final user request from the supplied real-life context." },
    skill: {
      id: "cl_context_learning_initial",
      name: "Real-Life Context Synthesis",
      description: "Analyze fragmented real-life context with traceable evidence.",
      tags: ["communication", "history", "behavior", "context", "synthesis"],
      content: skill,
    },
  });
  const record = {
    idx: item.metadata.task_id,
    messages: item.messages,
    model_output: String(result.result || ""),
    rubrics: item.rubrics,
    metadata: {
      ...item.metadata,
      evaluation_only: true,
      smoke_test: true,
      mini_validation_index: index,
      openclaw_provider: result.traces?.[0]?.payload?.provider || result.raw?.provider || null,
      openclaw_model: result.traces?.[0]?.payload?.model || result.raw?.model || null,
      usage: result.traces?.[0]?.payload?.usage || null,
      runtime_seconds: roundSeconds(performance.now() - started),
      fallback_used: Boolean(result.fallback_used),
      execution_success: Boolean(result.used_openclaw_cli && result.result && !result.fallback_used && !result.error),
      response_transport: result.raw?.transport || null,
      execution_error: result.error || null,
      official_judge_score: null,
    },
  };
  console.error(`[${remainingIndex + 1}/${remainingTotal}] selected=${index + 1}/${selected.length} ${record.idx} success=${record.metadata.execution_success} runtime=${record.metadata.runtime_seconds}s`);
  return record;
}

function selectRows(allRows, options) {
  if (options.taskId) return allRows.filter((row) => row.metadata?.task_id === options.taskId).slice(0, 1);
  if (options.runAll) return allRows;
  if (!options.balanced) return allRows.slice(0, options.limit);
  const seen = new Set();
  const balancedRows = [];
  for (const row of allRows) {
    const category = row.metadata?.context_category;
    if (seen.has(category)) continue;
    seen.add(category);
    balancedRows.push(row);
  }
  return balancedRows.slice(0, options.limit);
}

async function mapWithConcurrency(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function roundSeconds(milliseconds) {
  return Math.round((milliseconds / 1000) * 1000) / 1000;
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}
