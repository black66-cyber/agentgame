#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { createOpenClawAdapter } from "../../../server/adapters/openclaw.adapter.js";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/results/clbench-life-mini3/openclaw-output.jsonl");
const output = path.resolve(readArg("output") || "experiments/skill-evolution/results/clbench-life-mini3/openclaw-proxy-graded.jsonl");
const workers = Math.max(1, Number(readArg("workers") || 1));
const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const wallStarted = performance.now();
const graded = await mapWithConcurrency(rows, workers, gradeOne);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${graded.map(JSON.stringify).join("\n")}\n`);

const valid = graded.filter((row) => row.proxy_grade.valid);
const rubricTotal = valid.reduce((sum, row) => sum + row.proxy_grade.rubric_total, 0);
const rubricPassed = valid.reduce((sum, row) => sum + row.proxy_grade.rubric_passed, 0);
console.log(JSON.stringify({
  tasks: graded.length,
  valid_grades: valid.length,
  proxy_solved_tasks: valid.filter((row) => row.proxy_grade.all_pass).length,
  proxy_solve_rate: valid.length ? round(valid.filter((row) => row.proxy_grade.all_pass).length / valid.length) : null,
  proxy_rubric_pass_rate: rubricTotal ? round(rubricPassed / rubricTotal) : null,
  wall_seconds: roundSeconds(performance.now() - wallStarted),
  output,
  warning: "Same-model proxy grade for pipeline validation only; not an official CL-bench Life score.",
}, null, 2));

async function gradeOne(row, index) {
  const prompt = [
    "You are an evaluation-only rubric judge.",
    "Evaluate MODEL_OUTPUT against every rubric using the supplied conversation as evidence.",
    "Do not repair the answer. Do not add requirements beyond the rubrics.",
    "Return JSON only with this exact shape:",
    '{"requirements":[{"index":0,"pass":true,"reason":"brief evidence"}],"all_pass":true}',
    "There must be exactly one requirements item per rubric, in the same order.",
    "all_pass is true only when every rubric passes.",
    "",
    "<CONVERSATION>",
    ...row.messages.map((message, messageIndex) => `<${message.role.toUpperCase()} index=\"${messageIndex}\">\n${message.content}\n</${message.role.toUpperCase()}>`),
    "</CONVERSATION>",
    "",
    "<MODEL_OUTPUT>",
    row.model_output,
    "</MODEL_OUTPUT>",
    "",
    "<RUBRICS>",
    ...row.rubrics.map((rubric, rubricIndex) => `${rubricIndex}. ${rubric}`),
    "</RUBRICS>",
  ].join("\n");
  const adapter = createOpenClawAdapter({
    llmAdapter: null,
    executeUrl: "",
    timeoutMs: 300000,
    cli: {
      enabled: true,
      path: process.env.OPENCLAW_CLI_PATH || "openclaw",
      agent: process.env.OPENCLAW_AGENT || "main",
      sessionKey: `agent:main:clbench-life-proxy-grader:v2:${row.idx}`,
      model: process.env.OPENCLAW_MODEL || "",
      timeoutSeconds: 300,
    },
  });
  const started = performance.now();
  const result = await adapter.execute({
    task: { id: `${row.idx}-proxy-grade`, question: prompt },
    subtask: { id: `${row.idx}-proxy-grade`, goal: "Return the rubric evaluation JSON only." },
    skill: { is_no_skill: true },
  });
  const parsed = parseJsonObject(result.result);
  const requirements = Array.isArray(parsed?.requirements) ? parsed.requirements : [];
  const valid = requirements.length === row.rubrics.length && requirements.every((item) => typeof item.pass === "boolean");
  const rubricPassed = valid ? requirements.filter((item) => item.pass).length : 0;
  const proxyGrade = {
    valid,
    grader_provider: result.traces?.[0]?.payload?.provider || result.raw?.provider || null,
    grader_model: result.traces?.[0]?.payload?.model || result.raw?.model || null,
    same_model_as_executor: (result.traces?.[0]?.payload?.model || result.raw?.model || null) === row.metadata.openclaw_model,
    rubric_total: row.rubrics.length,
    rubric_passed: rubricPassed,
    rubric_score: valid ? round(rubricPassed / row.rubrics.length) : null,
    all_pass: valid ? rubricPassed === row.rubrics.length && parsed.all_pass === true : false,
    requirements,
    runtime_seconds: roundSeconds(performance.now() - started),
    fallback_used: Boolean(result.fallback_used),
    execution_error: result.error || result.llm_error || null,
    parse_error: valid ? null : "Proxy grader did not return one boolean decision per rubric.",
    raw_output: String(result.result || ""),
    official: false,
    evaluation_only: true,
  };
  console.error(`[${index + 1}/${rows.length}] ${row.idx} valid=${valid} rubric_score=${proxyGrade.rubric_score}`);
  return { ...row, proxy_grade: proxyGrade };
}

function parseJsonObject(value) {
  const text = String(value || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
  }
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
