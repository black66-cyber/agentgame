#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const VENV_PY = path.join(ROOT, ".venv", "bin", "python");
const DRIVER = path.join(ROOT, "scripts", "run_real_llm_patch_generation.mjs");
const INSTANCE_COUNT = Number(arg("--instance-count") || 2);
const INSTANCE_IDS = (arg("--instance-ids") || "").split(",").map((item) => item.trim()).filter(Boolean);
const ROUNDS = Number(arg("--rounds") || 5);
const PARALLEL_INSTANCES = Number(arg("--parallel-instances") || 2);
const PATCH_GATE_MAX_ATTEMPTS = Number(arg("--patch-gate-max-attempts") || process.env.PATCH_GATE_MAX_ATTEMPTS || 1);
const VALUE_GATE_MAX_ATTEMPTS = Number(arg("--value-gate-max-attempts") || process.env.VALUE_GATE_MAX_ATTEMPTS || 1);
const AGENT_TIMEOUT_SECONDS = Number(arg("--agent-timeout") || process.env.SWEBENCH_AGENT_TIMEOUT_SECONDS || 0);
const ARMS = (arg("--arms") || process.env.SWEBENCH_SKILL_ARMS || "no_skill,frozen_skill,evolving_skill")
  .split(",")
  .map((item) => normalizeArm(item))
  .filter(Boolean);
const RUN_ID = arg("--run-id") || `real_llm_parallel_${INSTANCE_COUNT}task_${ROUNDS}round_${timestamp()}`;
const RUN_DIR = path.join(ROOT, "runs", RUN_ID);

fs.mkdirSync(RUN_DIR, { recursive: true });

const instances = loadInstanceIds();
fs.writeFileSync(path.join(RUN_DIR, "manifest.json"), JSON.stringify({
  benchmark: "SWE-bench Verified",
  run_id: RUN_ID,
  mode: "parallel_case_runner",
  instance_count: instances.length,
  rounds: ROUNDS,
  arms: ARMS,
  parallel_instances: PARALLEL_INSTANCES,
  retry_policy: {
    patch_gate_max_attempts: PATCH_GATE_MAX_ATTEMPTS,
    patch_gate_attempts_count_toward_value_gate: false,
    value_gate_max_attempts: VALUE_GATE_MAX_ATTEMPTS,
    agent_timeout_seconds: AGENT_TIMEOUT_SECONDS,
    failure_policy: "Failed candidates carry forward the previous accepted result for the current round, while their failure analysis is passed into the next round for a fresh candidate patch.",
  },
  instance_ids: instances,
  child_run_policy: "Each instance runs in an isolated child run directory; combined summary aggregates the child summaries.",
}, null, 2));

const jobs = [];
for (const instanceId of instances) {
  for (const arm of ARMS) jobs.push({ instanceId, arm });
}
const queue = [...jobs];
const running = new Set();
const results = [];

await new Promise((resolve) => {
  const pump = () => {
    while (running.size < PARALLEL_INSTANCES && queue.length) {
      const job = queue.shift();
      const childRunId = `${RUN_ID}__${safeId(job.instanceId)}__${job.arm}`;
      const child = runChild(job.instanceId, job.arm, childRunId);
      running.add(child);
      child.finally(() => {
        running.delete(child);
        pump();
      });
      results.push(child);
    }
    if (!queue.length && running.size === 0) resolve();
  };
  pump();
});

const settled = await Promise.allSettled(results);
const childRuns = settled.map((entry, index) => ({
  instance_id: jobs[index].instanceId,
  arm: jobs[index].arm,
  ok: entry.status === "fulfilled" && entry.value.status === 0,
  ...(entry.status === "fulfilled" ? entry.value : { status: 1, error: String(entry.reason) }),
}));
const summary = combineSummaries(childRuns);
fs.writeFileSync(path.join(RUN_DIR, "combined_summary.json"), JSON.stringify(summary, null, 2));
fs.writeFileSync(path.join(RUN_DIR, "combined_report.md"), renderReport(summary), "utf8");

console.log(`\nWrote ${path.join(RUN_DIR, "combined_summary.json")}`);
console.log(`Wrote ${path.join(RUN_DIR, "combined_report.md")}`);
if (childRuns.some((run) => !run.ok)) process.exitCode = 1;

function runChild(instanceId, arm, childRunId) {
  return new Promise((resolve) => {
    const args = [
      DRIVER,
      "--instance-count",
      "1",
      "--instance-ids",
      instanceId,
      "--rounds",
      String(ROUNDS),
      "--patch-gate-max-attempts",
      String(PATCH_GATE_MAX_ATTEMPTS),
      "--value-gate-max-attempts",
      String(VALUE_GATE_MAX_ATTEMPTS),
      "--agent-timeout",
      String(AGENT_TIMEOUT_SECONDS),
      "--arm",
      arm,
      "--run-id",
      childRunId,
    ];
    console.log(`\n[parallel] start ${instanceId} arm=${arm}: node ${args.join(" ")}`);
    const child = spawn(process.execPath, args, {
      cwd: path.resolve("."),
      env: hfOfflineEnv(),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const logFile = path.join(RUN_DIR, `${safeId(instanceId)}__${arm}.log`);
    const log = fs.createWriteStream(logFile, { flags: "a" });
    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      process.stdout.write(prefixLines(`${instanceId}/${arm}`, text));
      log.write(text);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      process.stderr.write(prefixLines(`${instanceId}/${arm}`, text));
      log.write(text);
    });
    child.on("close", (status) => {
      log.end();
      console.log(`[parallel] done ${instanceId} arm=${arm}: status=${status}`);
      resolve({
        instance_id: instanceId,
        arm,
        child_run_id: childRunId,
        child_run_dir: path.join(ROOT, "runs", childRunId),
        log_file: logFile,
        status,
      });
    });
  });
}

function loadInstanceIds() {
  if (INSTANCE_IDS.length) return INSTANCE_IDS.slice(0, INSTANCE_COUNT);
  const script = `
from datasets import load_dataset
import json
ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
items = []
for ex in ds:
    patch = ex.get("patch") or ""
    if len(patch) <= 1200:
        items.append((ex.get("difficulty") or "", len(patch), ex["instance_id"]))
items = sorted(items)[:${INSTANCE_COUNT}]
print(json.dumps([x[2] for x in items]))
`;
  const result = spawnSync(VENV_PY, ["-c", script], {
    cwd: path.resolve("."),
    encoding: "utf8",
    env: hfOfflineEnv(),
  });
  if (result.status !== 0) throw new Error(`load instance ids failed:\n${result.stderr}\n${result.stdout}`);
  return JSON.parse(result.stdout.slice(result.stdout.indexOf("[")));
}

function combineSummaries(childRuns) {
  const rows = [];
  const children = childRuns.map((run) => {
    const summaryPath = path.join(run.child_run_dir, "summary.json");
    const summary = fs.existsSync(summaryPath) ? JSON.parse(fs.readFileSync(summaryPath, "utf8")) : null;
    if (summary?.rows?.length) rows.push(...summary.rows.map((row) => ({
      ...row,
      arm: row.arm || run.arm,
      child_run_id: run.child_run_id,
    })));
    return {
      ...run,
      summary_file: summaryPath,
      report_file: path.join(run.child_run_dir, "report.md"),
      rounds_recorded: summary?.rows?.length || 0,
    };
  });
  const byRound = [];
  for (let round = 1; round <= ROUNDS; round += 1) {
    const group = rows.filter((row) => row.round === round);
    byRound.push({
      round,
      n: group.length,
      Q_mean: mean(group.map((row) => row.Q)),
      Q_std: std(group.map((row) => row.Q)),
      pass_rate: mean(group.map((row) => row.Q)),
      agent_execution_time_mean: mean(group.map((row) => row.agent_execution_time_seconds)),
      agent_execution_time_std: std(group.map((row) => row.agent_execution_time_seconds)),
      agent_execution_token_mean: mean(group.map((row) => row.agent_execution_token_count)),
      agent_execution_token_std: std(group.map((row) => row.agent_execution_token_count)),
      patch_apply_success_rate: mean(group.map((row) => row.patch_apply_success === true ? 1 : row.patch_apply_success === false ? 0 : null)),
      fail_to_pass_passed_mean: mean(group.map((row) => row.fail_to_pass_passed_count)),
      pass_to_pass_regression_mean: mean(group.map((row) => row.pass_to_pass_regression_count)),
    });
  }
  const byArmRound = [];
  for (const arm of ARMS) {
    for (let round = 1; round <= ROUNDS; round += 1) {
      const group = rows.filter((row) => row.arm === arm && row.round === round);
      byArmRound.push(metricRow({ arm, round, group }));
    }
  }
  const byArm = ARMS.map((arm) => metricRow({
    arm,
    round: "all",
    group: rows.filter((row) => row.arm === arm),
  }));
  return {
    benchmark: "SWE-bench Verified",
    run_id: RUN_ID,
    arms: ARMS,
    q_definition: "Q = 1 if official SWE-bench instance report has resolved=true else 0",
    value_gate_definition: "Candidate skill update passes only when post-execution DeltaV > 0.",
    cost_scope: "agent execution only; verifier and skill-evolution overhead are excluded from value gate.",
    child_runs: children,
    rows,
    by_round: byRound,
    by_arm_round: byArmRound,
    by_arm: byArm,
  };
}

function metricRow({ arm = null, round, group }) {
  return {
    ...(arm ? { arm } : {}),
    round,
    n: group.length,
    Q_mean: mean(group.map((row) => row.Q)),
    Q_std: std(group.map((row) => row.Q)),
    pass_rate: mean(group.map((row) => row.Q)),
    agent_execution_time_mean: mean(group.map((row) => row.agent_execution_time_seconds)),
    agent_execution_time_std: std(group.map((row) => row.agent_execution_time_seconds)),
    agent_execution_token_mean: mean(group.map((row) => row.agent_execution_token_count)),
    agent_execution_token_std: std(group.map((row) => row.agent_execution_token_count)),
    patch_apply_success_rate: mean(group.map((row) => row.patch_apply_success === true ? 1 : row.patch_apply_success === false ? 0 : null)),
    fail_to_pass_passed_mean: mean(group.map((row) => row.fail_to_pass_passed_count)),
    pass_to_pass_regression_mean: mean(group.map((row) => row.pass_to_pass_regression_count)),
    skill_update_commit_rate: mean(group.map((row) => row.skill_update_committed === true ? 1 : row.skill_update_committed === false ? 0 : null)),
  };
}

function renderReport(summary) {
  const lines = [
    "# Parallel Real LLM SWE-bench Verified Skill Evolution",
    "",
    `- Run: \`${RUN_ID}\``,
    `- Instances: ${summary.child_runs.map((run) => `\`${run.instance_id}\``).join(", ")}`,
    `- Arms: ${summary.arms.map((arm) => `\`${arm}\``).join(", ")}`,
    "- Q: `1 if official SWE-bench resolved=true else 0`",
    "- ValueGate: candidate skill update passes only when `DeltaV > 0`.",
    "- Default gates: one PatchGate attempt and one ValueGate attempt; failures carry forward the previous accepted row for the current round and feed failure analysis into the next round.",
    "",
    "## By Arm",
    "",
    "| Arm | N | Q mean | Pass rate | Agent time mean | Agent token mean | Patch apply rate | Skill update commit rate |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of summary.by_arm) {
    lines.push(`| ${row.arm} | ${row.n} | ${row.Q_mean} | ${row.pass_rate} | ${row.agent_execution_time_mean} | ${row.agent_execution_token_mean} | ${row.patch_apply_success_rate} | ${row.skill_update_commit_rate} |`);
  }
  lines.push(
    "",
    "## By Round",
    "",
    "| Round | N | Q mean | Q std | Pass rate | Agent time mean | Agent time std | Agent token mean | Agent token std | Patch apply rate | FTP passed mean | PTP regression mean |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const row of summary.by_round) {
    lines.push(`| ${row.round} | ${row.n} | ${row.Q_mean} | ${row.Q_std} | ${row.pass_rate} | ${row.agent_execution_time_mean} | ${row.agent_execution_time_std} | ${row.agent_execution_token_mean} | ${row.agent_execution_token_std} | ${row.patch_apply_success_rate} | ${row.fail_to_pass_passed_mean} | ${row.pass_to_pass_regression_mean} |`);
  }
  lines.push(
    "",
    "## By Arm And Round",
    "",
    "| Arm | Round | N | Q mean | Pass rate | Agent time mean | Agent token mean | Skill update commit rate |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const row of summary.by_arm_round) {
    lines.push(`| ${row.arm} | ${row.round} | ${row.n} | ${row.Q_mean} | ${row.pass_rate} | ${row.agent_execution_time_mean} | ${row.agent_execution_token_mean} | ${row.skill_update_commit_rate} |`);
  }
  return `${lines.join("\n")}\n`;
}

function arg(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : null;
}

function timestamp() {
  const d = new Date();
  const z = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}_${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}`;
}

function safeId(value) {
  return String(value || "").replace(/[^a-zA-Z0-9_.-]+/g, "_");
}

function normalizeArm(value) {
  const arm = String(value || "").trim().replace(/-/g, "_");
  const aliases = {
    empty: "no_skill",
    noskill: "no_skill",
    no_skill_empty: "no_skill",
    static_skill: "frozen_skill",
    frozen: "frozen_skill",
    skill_frozen: "frozen_skill",
    evolving: "evolving_skill",
    skill_evolution: "evolving_skill",
  };
  const normalized = aliases[arm] || arm;
  if (!["no_skill", "frozen_skill", "evolving_skill"].includes(normalized)) {
    throw new Error(`Unknown arm "${value}". Use one of: no_skill, frozen_skill, evolving_skill.`);
  }
  return normalized;
}

function prefixLines(prefix, text) {
  return String(text).split(/(\r?\n)/).map((part) => {
    if (part === "\n" || part === "\r\n" || part === "") return part;
    return `[${prefix}] ${part}`;
  }).join("");
}

function mean(values) {
  const xs = values.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  return xs.length ? round4(xs.reduce((a, b) => a + b, 0) / xs.length) : null;
}

function std(values) {
  const xs = values.filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  if (xs.length <= 1) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return round4(Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)));
}

function round4(n) {
  return Math.round(Number(n) * 10000) / 10000;
}

function hfOfflineEnv() {
  return {
    ...process.env,
    HF_HOME: path.join(path.resolve(ROOT), "cache", "hf"),
    HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1",
    HF_DATASETS_OFFLINE: process.env.HF_DATASETS_OFFLINE || "1",
  };
}
