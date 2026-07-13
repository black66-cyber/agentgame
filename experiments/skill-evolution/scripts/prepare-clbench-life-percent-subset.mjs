#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const input = path.resolve(readArg("input") || "experiments/skill-evolution/benchmark/clbench-life/CL-bench-Life.jsonl");
const output = path.resolve(readArg("output") || "experiments/skill-evolution/benchmark/clbench-life/clbench-life-10pct-per-category.jsonl");
const manifestOutput = path.resolve(readArg("manifest") || output.replace(/\.jsonl$/, ".manifest.json"));
const percent = Number(readArg("percent") || 0.1);
const seed = readArg("seed") || "clbench-life-10pct-per-category-v1";

const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const byCategory = groupBy(rows, (row) => row.metadata.context_category);
const selected = [];
const manifestCategories = [];

for (const [category, categoryRows] of [...byCategory.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const target = Math.ceil(categoryRows.length * percent);
  const bySubcategory = groupBy(categoryRows, (row) => row.metadata.context_subcategory);
  const subcategories = [...bySubcategory.entries()].sort(([a], [b]) => a.localeCompare(b));
  const quotas = allocateQuotas(target, subcategories.map(([, values]) => values.length));
  const categorySelected = [];
  for (let index = 0; index < subcategories.length; index += 1) {
    const [subcategory, values] = subcategories[index];
    const picked = [...values]
      .sort((left, right) => stableHash(seed, left.metadata.task_id).localeCompare(stableHash(seed, right.metadata.task_id)))
      .slice(0, quotas[index]);
    categorySelected.push(...picked);
    manifestCategories.push({
      category,
      subcategory,
      available: values.length,
      selected: picked.length,
      task_ids: picked.map((row) => row.metadata.task_id),
    });
  }
  if (categorySelected.length !== target) {
    throw new Error(`Quota mismatch for ${category}: got ${categorySelected.length}, expected ${target}`);
  }
  selected.push(...categorySelected);
}

selected.sort((left, right) => stableHash(seed, left.metadata.task_id).localeCompare(stableHash(seed, right.metadata.task_id)));
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${selected.map(JSON.stringify).join("\n")}\n`);
fs.writeFileSync(manifestOutput, `${JSON.stringify({
  source: input,
  output,
  seed,
  percent,
  source_rows: rows.length,
  selected_rows: selected.length,
  category_targets: Object.fromEntries([...byCategory.entries()].map(([category, values]) => [category, Math.ceil(values.length * percent)])),
  category_counts: countBy(selected, (row) => row.metadata.context_category),
  subcategory_counts: manifestCategories,
  selected_task_ids: selected.map((row) => row.metadata.task_id),
  sha256: sha256(selected.map(JSON.stringify).join("\n") + "\n"),
}, null, 2)}\n`);

console.log(JSON.stringify({
  output,
  manifest: manifestOutput,
  source_rows: rows.length,
  selected_rows: selected.length,
  category_counts: countBy(selected, (row) => row.metadata.context_category),
  sha256: sha256(selected.map(JSON.stringify).join("\n") + "\n"),
}, null, 2));

function allocateQuotas(target, sizes) {
  const total = sizes.reduce((sum, value) => sum + value, 0);
  const raw = sizes.map((size) => (size / total) * target);
  const floors = raw.map(Math.floor);
  let remaining = target - floors.reduce((sum, value) => sum + value, 0);
  const order = raw.map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((left, right) => right.remainder - left.remainder || left.index - right.index);
  for (let cursor = 0; remaining > 0; cursor += 1, remaining -= 1) floors[order[cursor].index] += 1;
  return floors;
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
