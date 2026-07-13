#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/benchmark/clbench-life/CL-bench-Life.jsonl");
const outputDir = path.resolve(readArg("output-dir") || "experiments/skill-evolution/benchmark/clbench-life/splits-10pct");
const percent = Number(readArg("percent") || 0.1);
const seed = readArg("seed") || "clbench-life-train-test-10pct-v1";

const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const byCategory = groupBy(rows, (row) => row.metadata.context_category);
const trainRows = [];
const testRows = [];
const manifestRows = [];

for (const [category, categoryRows] of [...byCategory.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const target = Math.ceil(categoryRows.length * percent);
  const bySubcategory = groupBy(categoryRows, (row) => row.metadata.context_subcategory);
  const subcategories = [...bySubcategory.entries()].sort(([a], [b]) => a.localeCompare(b));
  const quotas = allocateQuotas(target, subcategories.map(([, values]) => values.length));
  for (let index = 0; index < subcategories.length; index += 1) {
    const [subcategory, values] = subcategories[index];
    const ordered = [...values].sort((left, right) => stableHash(seed, left.metadata.task_id).localeCompare(stableHash(seed, right.metadata.task_id)));
    const quota = quotas[index];
    const trainPicked = ordered.slice(0, quota);
    const testPicked = ordered.slice(quota, quota * 2);
    if (testPicked.length !== quota) throw new Error(`Not enough rows for ${category}/${subcategory}`);
    trainRows.push(...trainPicked);
    testRows.push(...testPicked);
    manifestRows.push({
      category,
      subcategory,
      available: values.length,
      train_selected: trainPicked.length,
      test_selected: testPicked.length,
      train_task_ids: trainPicked.map((row) => row.metadata.task_id),
      test_task_ids: testPicked.map((row) => row.metadata.task_id),
    });
  }
}

sortRows(trainRows);
sortRows(testRows);
const overlap = new Set(trainRows.map((row) => row.metadata.task_id));
const overlapIds = testRows.map((row) => row.metadata.task_id).filter((id) => overlap.has(id));
if (overlapIds.length) throw new Error(`Train/test overlap: ${overlapIds.join(", ")}`);

fs.mkdirSync(outputDir, { recursive: true });
const trainPath = path.join(outputDir, "clbench-life-train10.jsonl");
const testPath = path.join(outputDir, "clbench-life-test10.jsonl");
const manifestPath = path.join(outputDir, "manifest.json");
writeJsonl(trainPath, trainRows);
writeJsonl(testPath, testRows);
fs.writeFileSync(manifestPath, `${JSON.stringify({
  source: input,
  seed,
  percent,
  source_rows: rows.length,
  train_rows: trainRows.length,
  test_rows: testRows.length,
  train_counts: countBy(trainRows, (row) => row.metadata.context_category),
  test_counts: countBy(testRows, (row) => row.metadata.context_category),
  subcategory_splits: manifestRows,
  train_sha256: sha256(trainRows.map(JSON.stringify).join("\n") + "\n"),
  test_sha256: sha256(testRows.map(JSON.stringify).join("\n") + "\n"),
}, null, 2)}\n`);

console.log(JSON.stringify({
  trainPath,
  testPath,
  manifestPath,
  train_rows: trainRows.length,
  test_rows: testRows.length,
  train_counts: countBy(trainRows, (row) => row.metadata.context_category),
  test_counts: countBy(testRows, (row) => row.metadata.context_category),
}, null, 2));

function allocateQuotas(target, sizes) {
  const total = sizes.reduce((sum, value) => sum + value, 0);
  const raw = sizes.map((size) => (size / total) * target);
  const quotas = raw.map(Math.floor);
  let remaining = target - quotas.reduce((sum, value) => sum + value, 0);
  const order = raw.map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (let cursor = 0; remaining > 0; cursor += 1, remaining -= 1) quotas[order[cursor].index] += 1;
  return quotas;
}

function groupBy(values, keyFn) {
  const groups = new Map();
  for (const value of values) {
    const key = keyFn(value);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(value);
  }
  return groups;
}

function countBy(values, keyFn) {
  const counts = {};
  for (const value of values) counts[keyFn(value)] = (counts[keyFn(value)] || 0) + 1;
  return counts;
}

function sortRows(values) {
  values.sort((left, right) => stableHash(seed, left.metadata.task_id).localeCompare(stableHash(seed, right.metadata.task_id)));
}

function writeJsonl(filePath, values) {
  fs.writeFileSync(filePath, `${values.map(JSON.stringify).join("\n")}\n`);
}

function stableHash(seedValue, value) {
  return crypto.createHash("sha256").update(`${seedValue}:${value}`).digest("hex");
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}
