#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const manifestPath = path.resolve(arg("--manifest") || path.join(ROOT, "manifests", "swebench_skill_transfer_v1.json"));
const manifest = readJson(manifestPath);
const stage = arg("--stage") || "all";
const runId = arg("--run-id") || "skill_transfer_" + timestamp();
const parallelInstances = Number(arg("--parallel-instances") || manifest.runtime?.parallel_instances || 2);
const verifierMaxAttempts = Number(arg("--verifier-max-attempts") || manifest.runtime?.verifier_max_attempts || process.env.SWEBENCH_VERIFIER_MAX_ATTEMPTS || 3);
const verifierRetryDelaySeconds = Number(arg("--verifier-retry-delay-seconds") || manifest.runtime?.verifier_retry_delay_seconds || process.env.SWEBENCH_VERIFIER_RETRY_DELAY_SECONDS || 30);
const jobMaxAttempts = Number(arg("--job-max-attempts") || manifest.runtime?.job_max_attempts || process.env.SWEBENCH_JOB_MAX_ATTEMPTS || 2);
const jobRetryDelaySeconds = Number(arg("--job-retry-delay-seconds") || manifest.runtime?.job_retry_delay_seconds || process.env.SWEBENCH_JOB_RETRY_DELAY_SECONDS || 30);
const dryRun = flag("--dry-run");
const resume = flag("--resume");
const exportSkillRounds = (manifest.runtime.export_skill_rounds || [1, 5]).map(Number);
const transferLabels = exportSkillRounds.map((round) => "s" + round);
const smokeTest = flag("--smoke-test");
const rootRunDir = path.join(ROOT, "runs", runId);
const skillSetDir = path.join(rootRunDir, "skill_sets");
const summaryDir = path.join(rootRunDir, "transfer_summary");

const stages = stage === "all" ? ["train", "build", "test-base", ...transferLabels.map((label) => "test-" + label), "summarize"] : [stage];
for (const item of stages) {
  const known = new Set(["train", "build", "test-base", "summarize", ...transferLabels.map((label) => "test-" + label)]);
  if (!known.has(item)) throw new Error("Unknown --stage " + item + "; expected one of " + [...known].join(","));
}

validateManifest(manifest);
fs.mkdirSync(rootRunDir, { recursive: true });
writeExperimentManifest();

for (const item of stages) {
  if (item === "train") runTrain();
  else if (item === "build") runBuild();
  else if (item === "test-base") runTestBase();
  else if (item.startsWith("test-s")) {
    const label = item.slice("test-".length);
    runTestTransfer(label, path.join(skillSetDir, label.toUpperCase() + ".SKILL.md"));
  }
  else if (item === "summarize") runSummarize();
}

function runTrain() {
  const ids = selectedIds("train_instances");
  const runPath = path.join(ROOT, "runs", runId, "train");
  if (skipTrainCompleted(runPath, ids, manifest.runtime.export_skill_rounds || [1, 5])) return;
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), [
    "--instance-ids", ids.join(","),
    "--rounds", String(manifest.runtime.train_rounds || 5),
    "--arm", manifest.runtime.train_arm || "evolving_skill",
    "--run-id", runId + "/train",
    "--parallel-instances", String(parallelInstances),
    "--patch-backend", manifest.runtime.patch_backend || "direct_llm",
    "--export-skill-rounds", exportSkillRounds.join(","),
    "--patch-gate-max-attempts", String(manifest.runtime.patch_gate_max_attempts || 1),
    "--value-gate-max-attempts", String(manifest.runtime.value_gate_max_attempts || 1),
    "--agent-timeout", String(manifest.runtime.agent_timeout_seconds || 0),
    "--verifier-max-attempts", String(verifierMaxAttempts),
    "--verifier-retry-delay-seconds", String(verifierRetryDelaySeconds),
    "--job-max-attempts", String(jobMaxAttempts),
    "--job-retry-delay-seconds", String(jobRetryDelaySeconds),
    ...(resume ? ["--resume"] : []),
    ...(dryRun ? ["--dry-run"] : []),
  ], "train");
}

function runBuild() {
  if (skipCompleted(path.join(skillSetDir, "transfer_skill_sets.manifest.json"), "build")) return;
  if (!dryRun) ensureExists(path.join(ROOT, "runs", runId, "train"), "train run directory is required before build");
  runNode(script("build_transfer_skill_sets.mjs"), [
    "--manifest", manifestPath,
    "--source-run-dir", path.join(ROOT, "runs", runId, "train"),
    "--output-dir", skillSetDir,
    "--rounds", exportSkillRounds.join(","),
    "--max-rules", String(manifest.skill_budget?.max_rules || 60),
    "--max-chars", String(manifest.skill_budget?.max_chars || 12000),
  ], "build");
}

function runTestBase() {
  const ids = selectedIds("test_instances");
  const runPath = path.join(ROOT, "runs", runId, "test-base");
  if (skipCompleted(runPath, "test-base")) return;
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), [
    "--instance-ids", ids.join(","),
    "--rounds", String(manifest.runtime.test_rounds || 1),
    "--arm", manifest.runtime.test_base_arm || "no_skill",
    "--run-id", runId + "/test-base",
    "--parallel-instances", String(parallelInstances),
    "--patch-backend", manifest.runtime.patch_backend || "direct_llm",
    "--patch-gate-max-attempts", String(manifest.runtime.patch_gate_max_attempts || 1),
    "--value-gate-max-attempts", String(manifest.runtime.value_gate_max_attempts || 1),
    "--agent-timeout", String(manifest.runtime.agent_timeout_seconds || 0),
    "--verifier-max-attempts", String(verifierMaxAttempts),
    "--verifier-retry-delay-seconds", String(verifierRetryDelaySeconds),
    "--job-max-attempts", String(jobMaxAttempts),
    "--job-retry-delay-seconds", String(jobRetryDelaySeconds),
    ...(resume ? ["--resume"] : []),
    ...(dryRun ? ["--dry-run"] : []),
  ], "test-base");
}

function runTestTransfer(label, seedSkillFile) {
  const ids = selectedIds("test_instances");
  const runPath = path.join(ROOT, "runs", runId, "test-" + label);
  if (skipCompleted(runPath, "test-" + label)) return;
  if (!dryRun) ensureExists(seedSkillFile, label.toUpperCase() + " skill file is required before test-" + label);
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), [
    "--instance-ids", ids.join(","),
    "--rounds", String(manifest.runtime.test_rounds || 1),
    "--arm", manifest.runtime.test_transfer_arm || "frozen_skill",
    "--run-id", runId + "/test-" + label,
    "--parallel-instances", String(parallelInstances),
    "--patch-backend", manifest.runtime.patch_backend || "direct_llm",
    "--seed-skill-file", seedSkillFile,
    "--patch-gate-max-attempts", String(manifest.runtime.patch_gate_max_attempts || 1),
    "--value-gate-max-attempts", String(manifest.runtime.value_gate_max_attempts || 1),
    "--agent-timeout", String(manifest.runtime.agent_timeout_seconds || 0),
    "--verifier-max-attempts", String(verifierMaxAttempts),
    "--verifier-retry-delay-seconds", String(verifierRetryDelaySeconds),
    "--job-max-attempts", String(jobMaxAttempts),
    "--job-retry-delay-seconds", String(jobRetryDelaySeconds),
    ...(resume ? ["--resume"] : []),
    ...(dryRun ? ["--dry-run"] : []),
  ], "test-" + label);
}

function runSummarize() {
  if (skipCompleted(path.join(summaryDir, "paired_results.csv"), "summarize")) return;
  if (!dryRun) {
    ensureExists(path.join(ROOT, "runs", runId, "test-base"), "test-base run directory is required before summarize");
    for (const label of transferLabels) ensureExists(path.join(ROOT, "runs", runId, "test-" + label), "test-" + label + " run directory is required before summarize");
  }
  runNode(script("summarize_skill_transfer.mjs"), [
    "--manifest", manifestPath,
    "--base-run-dir", path.join(ROOT, "runs", runId, "test-base"),
    "--transfer-run-dirs", transferLabels.map((label) => label + "=" + path.join(ROOT, "runs", runId, "test-" + label)).join(","),
    "--output-dir", summaryDir,
    ...(dryRun ? ["--dry-run"] : []),
  ], "summarize");
}

function runNode(file, args, label) {
  if (dryRun) {
    console.log("[" + label + "] node " + [file, ...args].map(shellQuote).join(" "));
    return;
  }
  console.log("[stage] " + new Date().toISOString() + " start " + label);
  console.log("[stage] command node " + [file, ...args].map(shellQuote).join(" "));
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, [file, ...args], { cwd: path.resolve("."), env: process.env, stdio: ["ignore", "inherit", "inherit"] });
  const seconds = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log("[stage] " + new Date().toISOString() + " finish " + label + " exit=" + result.status + " seconds=" + seconds);
  if (result.status !== 0) throw new Error(label + " failed with exit code " + result.status);
}

function selectedIds(key) {
  const ids = manifest[key] || [];
  return smokeTest ? ids.slice(0, 2) : ids;
}

function skipCompleted(target, label) {
  if (!resume || dryRun) return false;
  if (fs.existsSync(target)) {
    const summary = fs.statSync(target).isDirectory() ? path.join(target, "parallel_summary.json") : target;
    if (fs.existsSync(summary)) {
      if (fs.statSync(summary).isFile() && path.basename(summary) === "parallel_summary.json") {
        const data = readJson(summary);
        if (Number(data.failed_jobs || 0) > 0) {
          console.log("[resume] rerun incomplete " + label + " because parallel_summary.json has failed_jobs=" + data.failed_jobs);
          return false;
        }
      }
      console.log("[resume] skip completed " + label);
      return true;
    }
  }
  return false;
}

function skipTrainCompleted(target, ids, exportRounds) {
  if (!skipCompleted(target, "train")) return false;
  const missing = [];
  for (const instanceId of ids) {
    for (const round of exportRounds) {
      const fileName = instanceId + "__after_round_" + String(round).padStart(2, "0") + ".SKILL.md";
      if (!hasFileNamed(target, fileName)) missing.push(fileName);
    }
  }
  if (missing.length) {
    console.log("[resume] rerun incomplete train because exported Skill snapshots are missing: " + missing.slice(0, 5).join(",") + (missing.length > 5 ? ",..." : ""));
    return false;
  }
  return true;
}

function hasFileNamed(rootDir, fileName) {
  if (!fs.existsSync(rootDir)) return false;
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name === fileName) return true;
    }
  }
  return false;
}

function validateManifest(data) {
  const train = data.train_instances || [];
  const test = data.test_instances || [];
  const expectedTrainCount = Number(data.selection_policy?.train_count || train.length);
  const expectedTestCount = Number(data.selection_policy?.test_count || test.length);
  if (train.length !== expectedTrainCount) throw new Error("manifest train_instances must contain " + expectedTrainCount + " ids, got " + train.length);
  if (test.length !== expectedTestCount) throw new Error("manifest test_instances must contain " + expectedTestCount + " ids, got " + test.length);
  assertUnique(train, "train_instances");
  assertUnique(test, "test_instances");
  const overlap = train.filter((id) => new Set(test).has(id));
  if (overlap.length) throw new Error("manifest train/test overlap: " + overlap.join(","));
  const repositoryCounts = data.selection_policy?.repository_counts || {};
  assertCounts(repoCounts(train), repositoryCountExpectation(repositoryCounts, "train"), "train_instances");
  assertCounts(repoCounts(test), repositoryCountExpectation(repositoryCounts, "test"), "test_instances");
}

function repositoryCountExpectation(repositoryCounts, split) {
  if (repositoryCounts && typeof repositoryCounts === "object" && repositoryCounts[split]) return repositoryCounts[split];
  return repositoryCounts || {};
}

function writeExperimentManifest() {
  fs.writeFileSync(path.join(rootRunDir, "skill_transfer_experiment.json"), JSON.stringify({
    schema_version: "swebench_skill_transfer_experiment_run_v1",
    run_id: runId,
    manifest: manifestPath,
    requested_stage: stage,
    stages,
    dry_run: dryRun,
    smoke_test: smokeTest,
    resume,
    parallel_instances: parallelInstances,
    verifier_max_attempts: verifierMaxAttempts,
    verifier_retry_delay_seconds: verifierRetryDelaySeconds,
    job_max_attempts: jobMaxAttempts,
    job_retry_delay_seconds: jobRetryDelaySeconds,
    run_dirs: {
      train: path.join(ROOT, "runs", runId, "train"),
      test_base: path.join(ROOT, "runs", runId, "test-base"),
      test_s1: path.join(ROOT, "runs", runId, "test-s1"),
      transfer: Object.fromEntries(transferLabels.map((label) => [label, path.join(ROOT, "runs", runId, "test-" + label)])),
      skill_sets: skillSetDir,
      summary: summaryDir,
    },
  }, null, 2) + "\n", "utf8");
}

function repoCounts(ids) {
  const counts = {};
  for (const id of ids) {
    const repo = repoFromInstanceId(id);
    counts[repo] = (counts[repo] || 0) + 1;
  }
  return counts;
}

function repoFromInstanceId(id) {
  if (id.startsWith("pytest-dev__pytest-")) return "pytest-dev/pytest";
  if (id.startsWith("scikit-learn__scikit-learn-")) return "scikit-learn/scikit-learn";
  const match = id.match(/^([^_]+)__([^-]+)-\d+$/);
  if (!match) throw new Error("Cannot infer repo from instance_id: " + id);
  return match[1] + "/" + match[2];
}

function assertUnique(ids, label) {
  const repeated = ids.filter((id, index) => ids.indexOf(id) !== index);
  if (repeated.length) throw new Error(label + " contains duplicates: " + [...new Set(repeated)].join(","));
}

function assertCounts(actual, expected, label) {
  const actualJson = JSON.stringify(sortObject(actual));
  const expectedJson = JSON.stringify(sortObject(expected));
  if (actualJson !== expectedJson) throw new Error(label + " repository counts mismatch: expected " + expectedJson + " got " + actualJson);
}

function ensureExists(target, message) { if (!fs.existsSync(target)) throw new Error(message + ": " + target); }
function script(name) { return path.join(ROOT, "scripts", name); }
function sortObject(value) { return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))); }
function shellQuote(value) { return /[^A-Za-z0-9_./:=,-]/.test(value) ? JSON.stringify(value) : value; }
function timestamp() { const d = new Date(); const z = (n) => String(n).padStart(2, "0"); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + "_" + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function flag(name) { return process.argv.includes(name); }
function arg(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
