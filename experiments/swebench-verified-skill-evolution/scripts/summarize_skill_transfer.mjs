#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const manifestPath = path.resolve(arg("--manifest") || path.join(ROOT, "manifests", "swebench_skill_transfer_v1.json"));
const manifest = readJson(manifestPath);
const baseRunDir = path.resolve(required("--base-run-dir"));
const s1RunDir = path.resolve(required("--s1-run-dir"));
const s5RunDir = path.resolve(required("--s5-run-dir"));
const outputDir = path.resolve(required("--output-dir"));
const dryRun = flag("--dry-run");

if (dryRun) {
  console.log("DRY RUN summarize base=" + baseRunDir + " s1=" + s1RunDir + " s5=" + s5RunDir + " output=" + outputDir);
  process.exit(0);
}

const ids = manifest.test_instances || [];
const arms = {
  base: latestByInstance(readRunRows(baseRunDir)),
  s1: latestByInstance(readRunRows(s1RunDir)),
  s5: latestByInstance(readRunRows(s5RunDir)),
};
fs.mkdirSync(outputDir, { recursive: true });

const paired = ids.map((instanceId) => pairedRow(instanceId, arms));
const summary = buildSummary(paired);
const mcnemar = buildMcnemarData(paired);
const wilcoxon = buildWilcoxonData(paired);

fs.writeFileSync(path.join(outputDir, "paired_results.csv"), toCsv(paired), "utf8");
fs.writeFileSync(path.join(outputDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
fs.writeFileSync(path.join(outputDir, "mcnemar_pairs.csv"), toCsv(mcnemar), "utf8");
fs.writeFileSync(path.join(outputDir, "wilcoxon_pairs.csv"), toCsv(wilcoxon), "utf8");
fs.writeFileSync(path.join(outputDir, "report.md"), renderReport(summary), "utf8");
console.log("Wrote " + path.join(outputDir, "paired_results.csv"));
console.log("Wrote " + path.join(outputDir, "summary.json"));

function pairedRow(instanceId, arms) {
  const base = arms.base.get(instanceId) || null;
  const s1 = arms.s1.get(instanceId) || null;
  const s5 = arms.s5.get(instanceId) || null;
  return {
    instance_id: instanceId,
    repo: repoFromInstanceId(instanceId),
    base_Q: q(base),
    s1_Q: q(s1),
    s5_Q: q(s5),
    s1_minus_base_Q: nullableDiff(q(s1), q(base)),
    s5_minus_base_Q: nullableDiff(q(s5), q(base)),
    base_round: base?.round ?? null,
    s1_round: s1?.round ?? null,
    s5_round: s5?.round ?? null,
    base_agent_seconds: numberOrNull(base?.agent_execution_time_seconds),
    s1_agent_seconds: numberOrNull(s1?.agent_execution_time_seconds),
    s5_agent_seconds: numberOrNull(s5?.agent_execution_time_seconds),
    base_tokens: numberOrNull(base?.agent_execution_token_count),
    s1_tokens: numberOrNull(s1?.agent_execution_token_count),
    s5_tokens: numberOrNull(s5?.agent_execution_token_count),
    s1_minus_base_tokens: nullableDiff(numberOrNull(s1?.agent_execution_token_count), numberOrNull(base?.agent_execution_token_count)),
    s5_minus_base_tokens: nullableDiff(numberOrNull(s5?.agent_execution_token_count), numberOrNull(base?.agent_execution_token_count)),
    base_final_decision: base?.final_decision ?? null,
    s1_final_decision: s1?.final_decision ?? null,
    s5_final_decision: s5?.final_decision ?? null,
    base_child_run_dir: base?.__source_file ? path.dirname(base.__source_file) : null,
    s1_child_run_dir: s1?.__source_file ? path.dirname(s1.__source_file) : null,
    s5_child_run_dir: s5?.__source_file ? path.dirname(s5.__source_file) : null,
  };
}

function buildSummary(rows) {
  return {
    schema_version: "swebench_skill_transfer_summary_v1",
    manifest: manifestPath,
    instance_count: rows.length,
    arms: {
      base: armStats(rows, "base"),
      s1: armStats(rows, "s1"),
      s5: armStats(rows, "s5"),
    },
    paired_deltas: {
      s1_vs_base: deltaStats(rows, "s1", "base"),
      s5_vs_base: deltaStats(rows, "s5", "base"),
      s5_vs_s1: deltaStats(rows, "s5", "s1"),
    },
    repository_breakdown: repoBreakdown(rows),
    output_files: {
      paired_results_csv: path.join(outputDir, "paired_results.csv"),
      mcnemar_pairs_csv: path.join(outputDir, "mcnemar_pairs.csv"),
      wilcoxon_pairs_csv: path.join(outputDir, "wilcoxon_pairs.csv"),
      report_md: path.join(outputDir, "report.md"),
    },
  };
}

function armStats(rows, arm) {
  const qs = rows.map((row) => row[arm + "_Q"]).filter((value) => value !== null && value !== undefined);
  return {
    observed_instances: qs.length,
    resolved_count: qs.filter((value) => Number(value) === 1).length,
    pass_rate: qs.length ? qs.filter((value) => Number(value) === 1).length / qs.length : null,
    total_agent_seconds: sum(rows, arm + "_agent_seconds"),
    total_tokens: sum(rows, arm + "_tokens"),
    mean_agent_seconds: mean(rows, arm + "_agent_seconds"),
    mean_tokens: mean(rows, arm + "_tokens"),
  };
}

function deltaStats(rows, left, right) {
  let both = 0;
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const row of rows) {
    const l = row[left + "_Q"];
    const r = row[right + "_Q"];
    if (l === null || l === undefined || r === null || r === undefined) continue;
    both += 1;
    if (l > r) wins += 1;
    else if (l < r) losses += 1;
    else ties += 1;
  }
  return { comparable_instances: both, wins, losses, ties, net_wins: wins - losses };
}

function repoBreakdown(rows) {
  const byRepo = new Map();
  for (const row of rows) {
    if (!byRepo.has(row.repo)) byRepo.set(row.repo, []);
    byRepo.get(row.repo).push(row);
  }
  return Object.fromEntries([...byRepo.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([repo, group]) => [repo, {
    count: group.length,
    base: armStats(group, "base"),
    s1: armStats(group, "s1"),
    s5: armStats(group, "s5"),
    s1_vs_base: deltaStats(group, "s1", "base"),
    s5_vs_base: deltaStats(group, "s5", "base"),
  }]));
}

function buildMcnemarData(rows) {
  const pairs = [];
  for (const row of rows) {
    for (const [left, right] of [["s1", "base"], ["s5", "base"], ["s5", "s1"]]) {
      if (row[left + "_Q"] === null || row[right + "_Q"] === null) continue;
      pairs.push({ instance_id: row.instance_id, repo: row.repo, comparison: left + "_vs_" + right, left_Q: row[left + "_Q"], right_Q: row[right + "_Q"] });
    }
  }
  return pairs;
}

function buildWilcoxonData(rows) {
  const pairs = [];
  for (const row of rows) {
    for (const [left, right] of [["s1", "base"], ["s5", "base"], ["s5", "s1"]]) {
      const leftTokens = row[left + "_tokens"];
      const rightTokens = row[right + "_tokens"];
      const leftSeconds = row[left + "_agent_seconds"];
      const rightSeconds = row[right + "_agent_seconds"];
      if (leftTokens !== null && rightTokens !== null) pairs.push({ instance_id: row.instance_id, repo: row.repo, comparison: left + "_vs_" + right, metric: "tokens", left_value: leftTokens, right_value: rightTokens, diff: leftTokens - rightTokens });
      if (leftSeconds !== null && rightSeconds !== null) pairs.push({ instance_id: row.instance_id, repo: row.repo, comparison: left + "_vs_" + right, metric: "agent_seconds", left_value: leftSeconds, right_value: rightSeconds, diff: leftSeconds - rightSeconds });
    }
  }
  return pairs;
}

function readRunRows(runDir) {
  const files = [];
  const stack = [runDir];
  while (stack.length) {
    const dir = stack.pop();
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === "rounds.jsonl") files.push(full);
    }
  }
  const rows = [];
  for (const file of files.sort()) {
    for (const row of readJsonl(file)) rows.push({ ...row, __source_file: file });
  }
  return rows;
}

function latestByInstance(rows) {
  const byId = new Map();
  for (const row of rows) {
    const old = byId.get(row.instance_id);
    if (!old || Number(row.round || 0) >= Number(old.round || 0)) byId.set(row.instance_id, row);
  }
  return byId;
}

function renderReport(summary) {
  const lines = [
    "# SWE-bench Skill Transfer Summary",
    "",
    "| Arm | Observed | Resolved | Pass Rate | Tokens | Agent Seconds |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const arm of ["base", "s1", "s5"]) {
    const stats = summary.arms[arm];
    lines.push("| " + arm + " | " + stats.observed_instances + " | " + stats.resolved_count + " | " + percent(stats.pass_rate) + " | " + stats.total_tokens + " | " + round(stats.total_agent_seconds) + " |");
  }
  lines.push("", "## Paired Deltas", "");
  for (const [name, stats] of Object.entries(summary.paired_deltas)) lines.push("- " + name + ": wins=" + stats.wins + ", losses=" + stats.losses + ", ties=" + stats.ties + ", net=" + stats.net_wins);
  return lines.join("\n") + "\n";
}

function toCsv(rows) {
  if (!rows.length) return "";
  const keys = Object.keys(rows[0]);
  return keys.join(",") + "\n" + rows.map((row) => keys.map((key) => csvCell(row[key])).join(",")).join("\n") + "\n";
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function repoFromInstanceId(id) {
  if (id.startsWith("pytest-dev__pytest-")) return "pytest-dev/pytest";
  if (id.startsWith("scikit-learn__scikit-learn-")) return "scikit-learn/scikit-learn";
  const match = id.match(/^([^_]+)__([^-]+)-\d+$/);
  if (!match) return "unknown";
  return match[1] + "/" + match[2];
}

function q(row) { if (!row) return null; if (row.resolved === true) return 1; if (row.resolved === false) return 0; const value = Number(row.Q); return Number.isFinite(value) ? value : null; }
function nullableDiff(left, right) { return left === null || left === undefined || right === null || right === undefined ? null : Number(left) - Number(right); }
function numberOrNull(value) { const number = Number(value); return Number.isFinite(number) ? number : null; }
function sum(rows, key) { return rows.reduce((total, row) => total + Number(row[key] || 0), 0); }
function mean(rows, key) { const values = rows.map((row) => numberOrNull(row[key])).filter((value) => value !== null); return values.length ? sum(values.map((value) => ({ value })), "value") / values.length : null; }
function percent(value) { return value === null || value === undefined ? "n/a" : (100 * value).toFixed(1) + "%"; }
function round(value) { return Number(value || 0).toFixed(2); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function readJsonl(file) { return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)); }
function flag(name) { return process.argv.includes(name); }
function arg(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
function required(name) { const value = arg(name); if (!value) throw new Error("Missing " + name); return value; }
