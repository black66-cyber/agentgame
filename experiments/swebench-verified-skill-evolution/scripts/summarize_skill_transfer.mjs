#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const manifestPath = path.resolve(arg("--manifest") || path.join(ROOT, "manifests", "swebench_skill_transfer_v1.json"));
const manifest = readJson(manifestPath);
const baseRunDir = path.resolve(required("--base-run-dir"));
const transferRunDirs = parseTransferRunDirs(arg("--transfer-run-dirs"));
const outputDir = path.resolve(required("--output-dir"));
const dryRun = flag("--dry-run");

if (dryRun) {
  console.log("DRY RUN summarize base=" + baseRunDir + " transfers=" + transferRunDirs.map((item) => item.label + "=" + item.dir).join(",") + " output=" + outputDir);
  process.exit(0);
}

const ids = manifest.test_instances || [];
const transferLabels = transferRunDirs.map((item) => item.label);
const arms = {
  base: latestByInstance(readRunRows(baseRunDir)),
  ...Object.fromEntries(transferRunDirs.map((item) => [item.label, latestByInstance(readRunRows(item.dir))])),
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
  const row = {
    instance_id: instanceId,
    repo: repoFromInstanceId(instanceId),
    base_Q: q(base),
    base_round: base?.round ?? null,
    base_agent_seconds: numberOrNull(base?.agent_execution_time_seconds),
    base_tokens: numberOrNull(base?.agent_execution_token_count),
    base_final_decision: base?.final_decision ?? null,
    base_child_run_dir: base?.__source_file ? path.dirname(base.__source_file) : null,
  };
  for (const label of transferLabels) {
    const transfer = arms[label].get(instanceId) || null;
    row[label + "_Q"] = q(transfer);
    row[label + "_minus_base_Q"] = nullableDiff(q(transfer), q(base));
    row[label + "_round"] = transfer?.round ?? null;
    row[label + "_agent_seconds"] = numberOrNull(transfer?.agent_execution_time_seconds);
    row[label + "_tokens"] = numberOrNull(transfer?.agent_execution_token_count);
    row[label + "_minus_base_tokens"] = nullableDiff(numberOrNull(transfer?.agent_execution_token_count), numberOrNull(base?.agent_execution_token_count));
    row[label + "_final_decision"] = transfer?.final_decision ?? null;
    row[label + "_child_run_dir"] = transfer?.__source_file ? path.dirname(transfer.__source_file) : null;
  }
  return row;
}

function buildSummary(rows) {
  const armLabels = ["base", ...transferLabels];
  const pairedDeltas = {};
  for (const label of transferLabels) pairedDeltas[label + "_vs_base"] = deltaStats(rows, label, "base");
  if (transferLabels.length >= 2) {
    const first = transferLabels[0];
    const last = transferLabels[transferLabels.length - 1];
    pairedDeltas[last + "_vs_" + first] = deltaStats(rows, last, first);
  }
  return {
    schema_version: "swebench_skill_transfer_summary_v2",
    manifest: manifestPath,
    instance_count: rows.length,
    arms: Object.fromEntries(armLabels.map((arm) => [arm, armStats(rows, arm)])),
    paired_deltas: pairedDeltas,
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
  return Object.fromEntries([...byRepo.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([repo, group]) => {
    const entry = { count: group.length, base: armStats(group, "base") };
    for (const label of transferLabels) {
      entry[label] = armStats(group, label);
      entry[label + "_vs_base"] = deltaStats(group, label, "base");
    }
    return [repo, entry];
  }));
}

function buildMcnemarData(rows) {
  const pairs = [];
  for (const row of rows) {
    for (const [left, right] of comparisonPairs()) {
      if (row[left + "_Q"] === null || row[right + "_Q"] === null) continue;
      pairs.push({ instance_id: row.instance_id, repo: row.repo, comparison: left + "_vs_" + right, left_Q: row[left + "_Q"], right_Q: row[right + "_Q"] });
    }
  }
  return pairs;
}

function buildWilcoxonData(rows) {
  const pairs = [];
  for (const row of rows) {
    for (const [left, right] of comparisonPairs()) {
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
  for (const arm of Object.keys(summary.arms)) {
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


function parseTransferRunDirs(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    const s1 = arg("--s1-run-dir");
    const s5 = arg("--s5-run-dir");
    if (!s1 || !s5) throw new Error("Missing --transfer-run-dirs label=dir[,label=dir]. Legacy mode requires --s1-run-dir and --s5-run-dir.");
    return [{ label: "s1", dir: path.resolve(s1) }, { label: "s5", dir: path.resolve(s5) }];
  }
  return raw.split(",").map((item) => {
    const [label, ...dirParts] = item.split("=");
    const dir = dirParts.join("=");
    if (!/^s\d+(?:-[a-z0-9-]+)?$/.test(label || "") || !dir) throw new Error("Invalid --transfer-run-dirs entry: " + item);
    return { label, dir: path.resolve(dir) };
  });
}

function comparisonPairs() {
  const pairs = transferLabels.map((label) => [label, "base"]);
  if (transferLabels.length >= 2) pairs.push([transferLabels[transferLabels.length - 1], transferLabels[0]]);
  return pairs;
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
