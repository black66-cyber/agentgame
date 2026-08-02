#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const runner = path.join(ROOT, "scripts", "run_real_llm_patch_generation.mjs");
const instanceIds = csv(required("--instance-ids"));
const arm = required("--arm");
const rounds = required("--rounds");
const runId = arg("--run-id") || "parallel_" + timestamp();
const parallelInstances = Math.max(1, Number(arg("--parallel-instances") || 1));
const patchBackend = arg("--patch-backend");
const seedSkillFile = arg("--seed-skill-file");
const seedSkillFileMap = readOptionalJson(arg("--seed-skill-file-map"));
const armMap = readOptionalJson(arg("--arm-map"));
const skillSelectionJsonMap = readOptionalJson(arg("--skill-selection-json-map"));
const exportSkillRounds = arg("--export-skill-rounds");
const patchGateMaxAttempts = arg("--patch-gate-max-attempts");
const valueGateMaxAttempts = arg("--value-gate-max-attempts");
const agentTimeout = arg("--agent-timeout");
const verifierMaxAttempts = arg("--verifier-max-attempts");
const verifierRetryDelaySeconds = arg("--verifier-retry-delay-seconds");
const jobMaxAttempts = Math.max(1, Number(arg("--job-max-attempts") || process.env.SWEBENCH_JOB_MAX_ATTEMPTS || 1));
const jobRetryDelaySeconds = Math.max(0, Number(arg("--job-retry-delay-seconds") || process.env.SWEBENCH_JOB_RETRY_DELAY_SECONDS || 30));
const abortOnFailure = flag("--abort-on-failure") || parseBoolean(process.env.SWEBENCH_ABORT_ON_FAILURE || "false");
const dryRun = flag("--dry-run");
const resume = flag("--resume");

if (!instanceIds.length) throw new Error("--instance-ids must not be empty");
const parentDir = path.join(ROOT, "runs", runId);
const childBase = path.join(parentDir, "children");
fs.mkdirSync(childBase, { recursive: true });

const jobs = instanceIds.map((instanceId) => {
  const jobArm = armMap?.[instanceId] || arm;
  const jobSeedSkillFile = seedSkillFileMap?.[instanceId] || seedSkillFile;
  const jobSkillSelectionJson = skillSelectionJsonMap?.[instanceId] || null;
  const childRunId = runId + "/children/" + safe(instanceId) + "__" + safe(jobArm);
  const childRunDir = path.join(ROOT, "runs", childRunId);
  const args = [
    runner,
    "--instance-ids", instanceId,
    "--instance-count", "1",
    "--rounds", rounds,
    "--arm", jobArm,
    "--run-id", childRunId,
  ];
  addPair(args, "--patch-backend", patchBackend);
  addPair(args, "--seed-skill-file", jobSeedSkillFile);
  addPair(args, "--skill-selection-json", jobSkillSelectionJson);
  addPair(args, "--export-skill-rounds", exportSkillRounds);
  addPair(args, "--patch-gate-max-attempts", patchGateMaxAttempts);
  addPair(args, "--value-gate-max-attempts", valueGateMaxAttempts);
  addPair(args, "--agent-timeout", agentTimeout);
  addPair(args, "--verifier-max-attempts", verifierMaxAttempts);
  addPair(args, "--verifier-retry-delay-seconds", verifierRetryDelaySeconds);
  if (resume) args.push("--resume");
  return { instance_id: instanceId, child_run_id: childRunId, child_run_dir: childRunDir, args };
});

fs.writeFileSync(path.join(parentDir, "parallel_manifest.json"), JSON.stringify({
  schema_version: "swebench_parallel_runner_v1",
  run_id: runId,
  arm,
  rounds: Number(rounds),
  parallel_instances: parallelInstances,
  job_max_attempts: jobMaxAttempts,
  job_retry_delay_seconds: jobRetryDelaySeconds,
  abort_on_failure: abortOnFailure,
  verifier_max_attempts: verifierMaxAttempts ? Number(verifierMaxAttempts) : null,
  verifier_retry_delay_seconds: verifierRetryDelaySeconds ? Number(verifierRetryDelaySeconds) : null,
  patch_backend: patchBackend || null,
  seed_skill_file: seedSkillFile ? path.resolve(seedSkillFile) : null,
  seed_skill_file_map: seedSkillFileMap,
  arm_map: armMap,
  skill_selection_json_map: skillSelectionJsonMap,
  export_skill_rounds: exportSkillRounds || null,
  child_runs: jobs.map((job) => ({ instance_id: job.instance_id, child_run_id: job.child_run_id, child_run_dir: job.child_run_dir, arm: armMap?.[job.instance_id] || arm, seed_skill_file: seedSkillFileMap?.[job.instance_id] || seedSkillFile || null, skill_selection_json: skillSelectionJsonMap?.[job.instance_id] || null })),
}, null, 2) + "\n", "utf8");

if (dryRun) {
  for (const job of jobs) console.log("DRY RUN node " + job.args.map(shellQuote).join(" "));
  process.exit(0);
}

let nextIndex = 0;
let failures = 0;
let abortRequested = false;
const activeChildren = new Map();
await Promise.all(Array.from({ length: Math.min(parallelInstances, jobs.length) }, () => worker()));
const summary = summarizeChildren(jobs);
summary.failed_jobs = failures;
fs.writeFileSync(path.join(parentDir, "parallel_summary.json"), JSON.stringify(summary, null, 2) + "\n", "utf8");
if (failures > 0 && abortOnFailure) process.exit(1);

async function worker() {
  while (!abortRequested && nextIndex < jobs.length) {
    const job = jobs[nextIndex++];
    if (resume && fs.existsSync(path.join(job.child_run_dir, "summary.json"))) {
      console.log("[parallel] skip completed " + job.instance_id);
      continue;
    }
    const code = await runJob(job);
    if (code !== 0) {
      failures += 1;
      if (abortOnFailure) {
        requestAbortAfterFailure(job, code);
        break;
      }
      console.error("[parallel] child failed after retries " + job.instance_id + " exit=" + code + "; continuing with remaining jobs");
    }
  }
}

function requestAbortAfterFailure(failedJob, code) {
  if (abortRequested) return;
  abortRequested = true;
  nextIndex = jobs.length;
  console.error("[parallel] abort after failed child " + failedJob.instance_id + " exit=" + code + "; no further jobs will be started");
  for (const [instanceId, child] of activeChildren) {
    if (instanceId === failedJob.instance_id || child.killed) continue;
    console.error("[parallel] terminating active child " + instanceId + " because another child failed");
    child.kill("SIGTERM");
  }
}

async function runJob(job) {
  let lastCode = 1;
  for (let attempt = 1; attempt <= jobMaxAttempts; attempt += 1) {
    lastCode = await runJobAttempt(job, attempt);
    if (lastCode === 0) return 0;
    if (attempt < jobMaxAttempts) {
      console.error("[parallel] retry " + job.instance_id + " attempt=" + attempt + "/" + jobMaxAttempts + " exit=" + lastCode + " delay=" + jobRetryDelaySeconds + "s");
      await delay(jobRetryDelaySeconds * 1000);
    }
  }
  return lastCode;
}

function runJobAttempt(job, attempt) {
  return new Promise((resolve) => {
    console.log("[parallel] start " + job.instance_id + " attempt=" + attempt + "/" + jobMaxAttempts + " child_run_id=" + job.child_run_id + " dir=" + job.child_run_dir);
    console.log("[parallel] command node " + job.args.map(shellQuote).join(" "));
    const child = spawn(process.execPath, job.args, { cwd: path.resolve("."), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    activeChildren.set(job.instance_id, child);
    const logDir = path.join(parentDir, "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const log = fs.createWriteStream(path.join(logDir, safe(job.instance_id) + `.attempt_${String(attempt).padStart(2, "0")}.log`), { flags: "a" });
    log.write("[parallel] start " + new Date().toISOString() + " attempt=" + attempt + "/" + jobMaxAttempts + "\n");
    child.stdout.on("data", (chunk) => { process.stdout.write(chunk); log.write(chunk); });
    child.stderr.on("data", (chunk) => { process.stderr.write(chunk); log.write(chunk); });
    child.on("close", (code) => {
      activeChildren.delete(job.instance_id);
      log.write("[parallel] finish " + new Date().toISOString() + " exit=" + (code || 0) + "\n");
      log.end();
      console.log("[parallel] finish " + job.instance_id + " attempt=" + attempt + "/" + jobMaxAttempts + " exit=" + code);
      resolve(code || 0);
    });
  });
}

function summarizeChildren(jobs) {
  const rows = [];
  for (const job of jobs) {
    const file = path.join(job.child_run_dir, "rounds.jsonl");
    if (!fs.existsSync(file)) continue;
    for (const row of readJsonl(file)) rows.push(row);
  }
  const finalRows = latestRows(rows);
  return {
    schema_version: "swebench_parallel_summary_v1",
    run_id: runId,
    child_count: jobs.length,
    observed_child_count: new Set(rows.map((row) => row.instance_id)).size,
    row_count: rows.length,
    final_resolved_count: finalRows.filter((row) => row.resolved === true || Number(row.Q) === 1).length,
    final_pass_rate: finalRows.length ? finalRows.filter((row) => row.resolved === true || Number(row.Q) === 1).length / finalRows.length : 0,
    total_agent_execution_time_seconds: sum(rows, "agent_execution_time_seconds"),
    total_agent_execution_token_count: sum(rows, "agent_execution_token_count"),
    child_runs: jobs.map((job) => ({ instance_id: job.instance_id, child_run_id: job.child_run_id, child_run_dir: job.child_run_dir, arm: armMap?.[job.instance_id] || arm, seed_skill_file: seedSkillFileMap?.[job.instance_id] || seedSkillFile || null, skill_selection_json: skillSelectionJsonMap?.[job.instance_id] || null })),
  };
}

function latestRows(rows) {
  const byId = new Map();
  for (const row of rows) {
    const old = byId.get(row.instance_id);
    if (!old || Number(row.round || 0) >= Number(old.round || 0)) byId.set(row.instance_id, row);
  }
  return [...byId.values()];
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function parseBoolean(value) { return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase()); }
function readOptionalJson(file) { return file ? JSON.parse(fs.readFileSync(path.resolve(file), "utf8")) : null; }
function addPair(args, name, value) { if (value !== null && value !== undefined && String(value) !== "") args.push(name, String(value)); }
function readJsonl(file) { return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line)); }
function sum(rows, key) { return rows.reduce((total, row) => total + Number(row[key] || 0), 0); }
function safe(value) { return String(value).replace(/[^A-Za-z0-9_.-]/g, "_"); }
function csv(value) { return String(value || "").split(",").map((item) => item.trim()).filter(Boolean); }
function shellQuote(value) { return /[^A-Za-z0-9_./:=,-]/.test(value) ? JSON.stringify(value) : value; }
function timestamp() { const d = new Date(); const z = (n) => String(n).padStart(2, "0"); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + "_" + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); }
function flag(name) { return process.argv.includes(name); }
function arg(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
function required(name) { const value = arg(name); if (!value) throw new Error("Missing " + name); return value; }
