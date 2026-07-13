#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { buildPersonaFeedback } from "./lib/persona.mjs";

const benchmarkPath = path.resolve(readArg("benchmark") || "experiments/skill-evolution/benchmark/productivity_flow.json");
const graderPath = readArg("grader");
const taskId = readArg("task-id");
if (!graderPath || !taskId) {
  console.error("Usage: node persona-feedback.mjs --task-id TASK_ID --grader grader.json [--benchmark manifest.json] [--evaluation-only true]");
  process.exit(2);
}

const benchmark = JSON.parse(fs.readFileSync(benchmarkPath, "utf8"));
const task = benchmark.tasks.find((item) => item.id === taskId);
if (!task) throw new Error(`benchmark task not found: ${taskId}`);
const persona = benchmark.personas[task.persona];
if (!persona) throw new Error(`persona not found: ${task.persona}`);
const grader = JSON.parse(fs.readFileSync(path.resolve(graderPath), "utf8"));
const feedback = buildPersonaFeedback({
  persona,
  grader,
  evaluationOnly: String(readArg("evaluation-only") || "false").toLowerCase() === "true",
});

console.log(JSON.stringify({ task_id: task.id, persona: task.persona, ...feedback }, null, 2));

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}

