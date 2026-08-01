#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const VENV_PY = path.join(ROOT, ".venv", "bin", "python");
const DOCKER_BIN = "/Applications/Docker.app/Contents/Resources/bin";
const manifestPath = path.resolve(arg("--manifest") || path.join(ROOT, "manifests", "swebench_skill_transfer_stable_20x20.json"));
const manifest = readJson(manifestPath);
const split = arg("--split") || "all";
const runId = arg("--run-id") || `prebuild_eval_images_${timestamp()}`;
const maxWorkers = Math.max(1, Number(arg("--max-workers") || 1));
const timeoutSeconds = Math.max(1, Number(arg("--timeout") || 900));
const maxAttempts = Math.max(1, Number(arg("--max-attempts") || 2));
const retryDelaySeconds = Math.max(0, Number(arg("--retry-delay-seconds") || 30));
const cacheLevel = arg("--cache-level") || "env";
const stopOnFailure = flag("--stop-on-failure");
const dryRun = flag("--dry-run");
const instanceIds = selectedInstanceIds();
const runDir = path.join(ROOT, "runs", runId);
const predictionsDir = path.join(runDir, "predictions");
const logsDir = path.join(runDir, "logs");
const reportsDir = path.join(runDir, "reports");
const resultsFile = path.join(runDir, "prebuild_results.jsonl");

if (!instanceIds.length) throw new Error("No instances selected. Use --split train|test|all or --instance-ids id1,id2.");
fs.mkdirSync(predictionsDir, { recursive: true });
fs.mkdirSync(logsDir, { recursive: true });
fs.mkdirSync(reportsDir, { recursive: true });
writeText(path.join(runDir, "prebuild_manifest.json"), JSON.stringify({
  schema_version: "swebench_eval_image_prebuild_v1",
  source_manifest: manifestPath,
  run_id: runId,
  split,
  instance_count: instanceIds.length,
  max_workers: maxWorkers,
  timeout_seconds: timeoutSeconds,
  max_attempts: maxAttempts,
  retry_delay_seconds: retryDelaySeconds,
  cache_level: cacheLevel,
  probe_patch_policy: "Use a deterministic invalid unified diff against a nonexistent file. This forces SWE-bench to build the eval image and then fail cheaply at patch application; patch failure is expected and considered prebuild success if no infrastructure/build error is detected.",
  instances: instanceIds,
}, null, 2) + "\n");

console.log(`[prebuild] run_id=${runId} split=${split} instances=${instanceIds.length} attempts=${maxAttempts} timeout=${timeoutSeconds}s`);
const rows = [];
for (let i = 0; i < instanceIds.length; i += 1) {
  const instanceId = instanceIds[i];
  console.log(`[prebuild] ${new Date().toISOString()} ${i + 1}/${instanceIds.length} start ${instanceId}`);
  let finalRow = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const row = await runPrebuildAttempt({ instanceId, attempt });
    finalRow = row;
    appendJsonl(resultsFile, row);
    console.log(`[prebuild] ${new Date().toISOString()} ${instanceId} attempt=${attempt}/${maxAttempts} success=${row.prebuild_success} reason=${row.reason} seconds=${row.seconds}`);
    if (row.prebuild_success || !row.retryable || attempt >= maxAttempts) break;
    console.error(`[prebuild] retry ${instanceId} reason=${row.reason} delay=${retryDelaySeconds}s`);
    await delay(retryDelaySeconds * 1000);
  }
  rows.push(finalRow);
  if (!finalRow.prebuild_success && stopOnFailure) {
    console.error(`[prebuild] stop-on-failure ${instanceId} reason=${finalRow.reason}`);
    break;
  }
}
const summary = summarize(rows, instanceIds.length);
writeText(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
writeText(path.join(runDir, "report.md"), renderReport(summary, rows), "utf8");
console.log(`[prebuild] summary ${JSON.stringify(summary)}`);
console.log(`[prebuild] wrote ${path.join(runDir, "summary.json")}`);
process.exit(summary.failed_count === 0 ? 0 : 1);

async function runPrebuildAttempt({ instanceId, attempt }) {
  const label = `${safe(instanceId)}__attempt_${pad(attempt)}`;
  const predictionPath = path.join(predictionsDir, `${label}.jsonl`);
  writeText(predictionPath, JSON.stringify({
    instance_id: instanceId,
    model_name_or_path: `swebench-eval-image-prebuild-${pad(attempt)}`,
    model_patch: prebuildProbePatch(),
  }) + "\n");
  const sweRunId = safeVerifierRunId(`${runId}_${label}`);
  const logFile = path.join(logsDir, `${label}.log`);
  const args = [
    "-m", "swebench.harness.run_evaluation",
    "--dataset_name", "SWE-bench/SWE-bench_Verified",
    "--predictions_path", path.relative(ROOT, predictionPath),
    "--instance_ids", instanceId,
    "--max_workers", String(maxWorkers),
    "--timeout", String(timeoutSeconds),
    "--cache_level", cacheLevel,
    "--run_id", sweRunId,
    "--namespace", "none",
    "--report_dir", path.relative(ROOT, path.join(reportsDir, `attempt_${pad(attempt)}`)),
  ];
  if (dryRun) {
    console.log(`[prebuild:dry-run] ${VENV_PY} ${args.map(shellQuote).join(" ")}`);
    return { instance_id: instanceId, attempt, prebuild_success: true, retryable: false, reason: "dry_run", seconds: 0, swebench_run_id: sweRunId, log_file: path.relative(runDir, logFile) };
  }
  const started = Date.now();
  const result = await runStreaming(VENV_PY, args, {
    cwd: ROOT,
    env: { ...hfOfflineEnv(), PATH: `${DOCKER_BIN}:${process.env.PATH}` },
  }, logFile);
  const seconds = round2((Date.now() - started) / 1000);
  const text = `${result.stdout || ""}\n${result.stderr || ""}`;
  const report = findSummaryReport(sweRunId, attempt);
  const classification = classifyPrebuildOutcome({ status: result.status, text, report });
  return {
    instance_id: instanceId,
    attempt,
    prebuild_success: classification.success,
    retryable: classification.retryable,
    reason: classification.reason,
    seconds,
    status: result.status,
    swebench_run_id: sweRunId,
    log_file: path.relative(runDir, logFile),
    report_file: report?.file ? path.relative(runDir, report.file) : null,
    completed_instances: report?.data?.completed_instances ?? null,
    error_instances: report?.data?.error_instances ?? null,
    empty_patch_instances: report?.data?.empty_patch_instances ?? null,
    resolved_instances: report?.data?.resolved_instances ?? null,
    unresolved_instances: report?.data?.unresolved_instances ?? null,
    last_stdout: String(result.stdout || "").slice(-2000),
    last_stderr: String(result.stderr || "").slice(-2000),
  };
}

function classifyPrebuildOutcome({ status, text, report }) {
  const infra = /Error building image|docker\.errors\.BuildError|CondaHTTPError|gnutls_handshake|TLS connection|Could not resolve host|Connection failed|timed out|HTTP 000|Cannot connect to the Docker daemon|fatal: unable to access|returned a non-zero code: 128/i.test(text);
  const expectedPatchFailure = /Patch Apply Failed|Hunk #\d+ FAILED|saving rejects to file|patch does not apply|malformed patch|corrupt patch/i.test(text);
  if (infra) return { success: false, retryable: true, reason: firstMatchReason(text) };
  if (Number(status) !== 0) return { success: false, retryable: true, reason: `nonzero_status_${status}` };
  if (expectedPatchFailure) return { success: true, retryable: false, reason: "eval_image_built_patch_apply_failed_expected" };
  if (Number(report?.data?.error_instances || 0) > 0) return { success: false, retryable: true, reason: "error_instances_without_patch_apply_signal" };
  if (report?.data) return { success: true, retryable: false, reason: "swebench_completed" };
  return { success: false, retryable: true, reason: "missing_report_and_no_expected_patch_failure" };
}

function firstMatchReason(text) {
  const checks = [
    ["docker_build_error", /Error building image|docker\.errors\.BuildError/i],
    ["conda_http_error", /CondaHTTPError|HTTP 000/i],
    ["git_or_tls_error", /gnutls_handshake|TLS connection|fatal: unable to access/i],
    ["dns_or_connection_error", /Could not resolve host|Connection failed|timed out/i],
    ["docker_daemon_error", /Cannot connect to the Docker daemon/i],
    ["setup_repo_exit_128", /returned a non-zero code: 128/i],
  ];
  return checks.find(([, pattern]) => pattern.test(text))?.[0] || "retryable_infrastructure_log_signal";
}

function selectedInstanceIds() {
  const explicit = csv(arg("--instance-ids"));
  if (explicit.length) return explicit;
  if (split === "train") return manifest.train_instances || [];
  if (split === "test") return manifest.test_instances || [];
  if (split === "all") return [...(manifest.train_instances || []), ...(manifest.test_instances || [])];
  throw new Error(`Unknown --split ${split}; expected train, test, or all.`);
}

function prebuildProbePatch() {
  return [
    "diff --git a/__swebench_prebuild_probe__.txt b/__swebench_prebuild_probe__.txt",
    "--- a/__swebench_prebuild_probe__.txt",
    "+++ b/__swebench_prebuild_probe__.txt",
    "@@ -1 +1 @@",
    "-this file should not exist",
    "+this file should not exist",
    "",
  ].join("\n");
}

function findSummaryReport(sweRunId, attempt) {
  const candidates = [
    path.join(ROOT, `swebench-eval-image-prebuild-${pad(attempt)}.${sweRunId}.json`),
    path.join(ROOT, `swebench-eval-image-prebuild.${sweRunId}.json`),
  ];
  const found = candidates.find((file) => fs.existsSync(file));
  if (!found) return null;
  const copied = path.join(reportsDir, path.basename(found));
  fs.copyFileSync(found, copied);
  return { file: copied, data: readJson(found) };
}

function runStreaming(cmd, args, options = {}, logFile = null) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    const stdoutChunks = [];
    const stderrChunks = [];
    const log = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;
    if (log) log.write(`[command] ${cmd} ${args.map(shellQuote).join(" ")}\n`);
    child.stdout.on("data", (chunk) => { stdoutChunks.push(chunk); process.stdout.write(chunk); if (log) log.write(chunk); });
    child.stderr.on("data", (chunk) => { stderrChunks.push(chunk); process.stderr.write(chunk); if (log) log.write(chunk); });
    child.on("error", (error) => {
      const chunk = Buffer.from(String(error?.stack || error || "unknown spawn error"));
      stderrChunks.push(chunk);
      process.stderr.write(chunk);
      if (log) log.write(chunk);
    });
    child.on("close", (code) => {
      if (log) log.end();
      resolve({ status: code ?? 1, stdout: Buffer.concat(stdoutChunks).toString("utf8"), stderr: Buffer.concat(stderrChunks).toString("utf8") });
    });
  });
}

function summarize(rows, intendedCount) {
  const successes = rows.filter((row) => row?.prebuild_success);
  const failures = rows.filter((row) => row && !row.prebuild_success);
  return {
    schema_version: "swebench_eval_image_prebuild_summary_v1",
    run_id: runId,
    intended_count: intendedCount,
    attempted_count: rows.length,
    success_count: successes.length,
    failed_count: failures.length,
    success_rate: rows.length ? successes.length / rows.length : 0,
    failed_instances: failures.map((row) => ({ instance_id: row.instance_id, reason: row.reason, attempts: row.attempt })),
    total_seconds: round2(rows.reduce((total, row) => total + Number(row?.seconds || 0), 0)),
  };
}

function renderReport(summary, rows) {
  return [
    `# SWE-bench Eval Image Prebuild Report`,
    ``,
    `- Run id: ${summary.run_id}`,
    `- Attempted: ${summary.attempted_count}/${summary.intended_count}`,
    `- Success: ${summary.success_count}`,
    `- Failed: ${summary.failed_count}`,
    `- Total seconds: ${summary.total_seconds}`,
    ``,
    `## Failed instances`,
    ``,
    ...(summary.failed_instances.length ? summary.failed_instances.map((item) => `- ${item.instance_id}: ${item.reason} after ${item.attempts} attempt(s)`) : ["- None"]),
    ``,
    `## All attempts`,
    ``,
    ...rows.map((row) => `- ${row.instance_id}: success=${row.prebuild_success} reason=${row.reason} seconds=${row.seconds} attempts_seen=${row.attempt}`),
    ``,
  ].join("\n");
}

function hfOfflineEnv() {
  return { ...process.env, HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1", HF_DATASETS_OFFLINE: process.env.HF_DATASETS_OFFLINE || "1" };
}
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function writeText(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value, "utf8"); }
function appendJsonl(file, value) { writeText(file, (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "") + JSON.stringify(value) + "\n"); }
function csv(value) { return String(value || "").split(",").map((item) => item.trim()).filter(Boolean); }
function arg(name) { const idx = process.argv.indexOf(name); return idx >= 0 ? process.argv[idx + 1] : null; }
function flag(name) { return process.argv.includes(name); }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function safe(value) { return String(value).replace(/[^A-Za-z0-9_.-]/g, "_"); }
function pad(value) { return String(value).padStart(2, "0"); }
function round2(value) { return Math.round(Number(value || 0) * 100) / 100; }
function timestamp() { const d = new Date(); const z = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`; }
function safeVerifierRunId(value) { return safe(value).slice(0, 180); }
function shellQuote(value) { return /[^A-Za-z0-9_./:=,-]/.test(value) ? JSON.stringify(value) : value; }
