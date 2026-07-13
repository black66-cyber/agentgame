#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/benchmark/clbench-life/CL-bench-Life.jsonl");
const output = path.resolve(readArg("output") || "experiments/skill-evolution/benchmark/clbench-life/clbench-life-eval12.jsonl");
const manifestPath = path.resolve(readArg("manifest") || "experiments/skill-evolution/benchmark/clbench-life/clbench-life-eval12.manifest.json");
const perSubcategory = Number(readArg("per-subcategory") || 4);
const maxChars = Number(readArg("max-chars") || 60000);
const seed = readArg("seed") || "skill-evolution-clbench-life-eval-v1";
const subcategories = [
  "Group Conversations & Meeting Transcripts",
  "Personal Information Fragments",
  "Self-Tracking Trajectories",
];

const sourceBytes = fs.readFileSync(input);
const rows = sourceBytes.toString("utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const selected = [];
for (const subcategory of subcategories) {
  const candidates = rows
    .filter((row) => row.metadata?.context_subcategory === subcategory)
    .map((row) => ({ row, context_chars: messageChars(row), rank: sha256(`${seed}:${row.metadata.task_id}`) }))
    .filter((item) => item.context_chars <= maxChars)
    .sort((left, right) => left.rank.localeCompare(right.rank));
  if (candidates.length < perSubcategory) {
    throw new Error(`Not enough cases for ${subcategory}: ${candidates.length} < ${perSubcategory}`);
  }
  selected.push(...candidates.slice(0, perSubcategory));
}

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${selected.map((item) => JSON.stringify(item.row)).join("\n")}\n`);
const manifest = {
  benchmark: "CL-bench Life",
  source_dataset: "tencent/CL-bench-Life",
  source_sha256: sha256(sourceBytes),
  selection_seed: seed,
  selection_policy: "For each preregistered subcategory, keep contexts <= max_chars, sort by SHA-256(seed:task_id), and select the first N.",
  subcategories,
  per_subcategory: perSubcategory,
  max_context_chars: maxChars,
  total: selected.length,
  evaluation_only: true,
  license_guard: "CL-bench Life rows and rubric feedback must not be used to train, distill, calibrate, adapt, or update model parameters/Skill content without separate permission from the dataset owner.",
  tasks: selected.map((item) => ({
    task_id: item.row.metadata.task_id,
    context_category: item.row.metadata.context_category,
    context_subcategory: item.row.metadata.context_subcategory,
    context_chars: item.context_chars,
    rubric_count: item.row.rubrics?.length || 0,
    selection_rank_hash: item.rank,
  })),
};
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(JSON.stringify({ output, manifest: manifestPath, total: selected.length, source_sha256: manifest.source_sha256 }, null, 2));

function messageChars(row) {
  return (row.messages || []).reduce((sum, message) => sum + String(message.content || "").length, 0);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}
