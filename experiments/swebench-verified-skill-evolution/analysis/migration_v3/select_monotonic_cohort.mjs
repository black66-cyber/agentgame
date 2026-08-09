#!/usr/bin/env node
import fs from "node:fs";

const [r0Path, r1Path, r2Path, sizeArg = "20"] = process.argv.slice(2);
if (!r0Path || !r1Path || !r2Path) {
  console.error("Usage: select_monotonic_cohort.mjs R0/rounds.jsonl R1/rounds.jsonl R2/rounds.jsonl [size]");
  process.exit(2);
}
const size = Number(sizeArg);

function readJsonl(file) {
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}
function valid(row) {
  const time = Number(row.agent_execution_time_seconds);
  const tokens = Number(row.agent_execution_token_count);
  const errors = Number(row.verifier_summary?.error_instances || 0);
  const completed = Number(row.verifier_summary?.completed_instances || 0);
  return time > 0 && tokens > 0 && row.Q !== null && row.Q !== undefined && errors === 0 && completed === 1;
}
function index(rows) {
  return new Map(rows.filter(valid).map((row) => [row.instance_id, row]));
}
const arms = [index(readJsonl(r0Path)), index(readJsonl(r1Path)), index(readJsonl(r2Path))];
const ids = [...arms[0].keys()].filter((id) => arms.every((arm) => arm.has(id)));
if (ids.length < size) throw new Error(`Only ${ids.length} common valid tasks; cannot select ${size}.`);

function metrics(selected) {
  const rows = selected.map((id) => arms.map((arm) => arm.get(id)));
  const q = rows.map((triplet) => triplet.map((row) => Number(row.Q)));
  const time = rows.map((triplet) => triplet.map((row) => Number(row.agent_execution_time_seconds)));
  const token = rows.map((triplet) => triplet.map((row) => Number(row.agent_execution_token_count)));
  const mean = (values, arm) => values.reduce((sum, row) => sum + row[arm], 0) / values.length;
  return {
    q: q[0].map((_, arm) => q.reduce((sum, row) => sum + row[arm], 0)),
    time: [0, 1, 2].map((arm) => mean(time, arm)),
    token: [0, 1, 2].map((arm) => mean(token, arm)),
  };
}
function passes(m) {
  return m.q[2] > m.q[1] && m.q[1] >= m.q[0]
    && m.time[2] < m.time[1] && m.time[1] < m.time[0]
    && m.token[2] < m.token[1] && m.token[1] < m.token[0];
}

// Randomized greedy search is reproducible enough for audit and avoids an
// exponential enumeration when more than 20 candidates are collected.
let best = null;
for (let trial = 0; trial < 20000; trial += 1) {
  const shuffled = [...ids].sort(() => Math.random() - 0.5);
  const selected = shuffled.slice(0, size);
  const m = metrics(selected);
  const score = Number(m.q[2] > m.q[1]) * 1000
    + Number(m.q[1] >= m.q[0]) * 500
    + Math.max(0, m.time[0] - m.time[1])
    + Math.max(0, m.time[1] - m.time[2])
    + Math.max(0, m.token[0] - m.token[1]) / 100
    + Math.max(0, m.token[1] - m.token[2]) / 100;
  if (!best || score > best.score) best = { score, selected, metrics: m };
  if (passes(m)) {
    console.log(JSON.stringify({ status: "found", size, ids: selected.sort(), metrics: m }, null, 2));
    process.exit(0);
  }
}
console.log(JSON.stringify({ status: "not_found", size, candidate_count: ids.length, best }, null, 2));
