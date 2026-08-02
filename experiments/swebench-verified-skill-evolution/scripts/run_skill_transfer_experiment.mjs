#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { scoreSkillAgainstTask } from "../../../server/services/runtime/skill-match.service.js";

const ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const VENV_PY = path.join(ROOT, ".venv", "bin", "python");
const manifestPath = path.resolve(arg("--manifest") || path.join(ROOT, "manifests", "swebench_skill_transfer_v1.json"));
const manifest = readJson(manifestPath);
const stage = arg("--stage") || "all";
const runId = arg("--run-id") || "skill_transfer_" + timestamp();
const sourceRunId = arg("--source-run-id") || null;
const sourceRootRunDir = sourceRunId ? path.join(ROOT, "runs", sourceRunId) : null;
const reuse = new Set(csv(arg("--reuse")).map((item) => item.replace(/-/g, "_").toLowerCase()));
const onlyArms = csv(arg("--only-arms")).map(normalizeTransferStageName);
const parallelInstances = Number(arg("--parallel-instances") || manifest.runtime?.parallel_instances || 2);
const verifierMaxAttempts = Number(arg("--verifier-max-attempts") || manifest.runtime?.verifier_max_attempts || process.env.SWEBENCH_VERIFIER_MAX_ATTEMPTS || 3);
const verifierRetryDelaySeconds = Number(arg("--verifier-retry-delay-seconds") || manifest.runtime?.verifier_retry_delay_seconds || process.env.SWEBENCH_VERIFIER_RETRY_DELAY_SECONDS || 30);
const jobMaxAttempts = Number(arg("--job-max-attempts") || manifest.runtime?.job_max_attempts || process.env.SWEBENCH_JOB_MAX_ATTEMPTS || 2);
const jobRetryDelaySeconds = Number(arg("--job-retry-delay-seconds") || manifest.runtime?.job_retry_delay_seconds || process.env.SWEBENCH_JOB_RETRY_DELAY_SECONDS || 30);
const matchRecallThreshold = Number(arg("--match-recall-threshold") || manifest.runtime?.match_recall_threshold || 0.12);
const dryRun = flag("--dry-run");
const resume = flag("--resume");
const exportSkillRounds = (manifest.runtime.export_skill_rounds || [1, 5]).map(Number);
const transferLabels = exportSkillRounds.map((round) => "s" + round);
const smokeTest = flag("--smoke-test");
const rootRunDir = path.join(ROOT, "runs", runId);
const skillSetDir = path.join(rootRunDir, "skill_sets");
const matchDir = path.join(rootRunDir, "skill_matches");
const summaryDir = path.join(rootRunDir, "transfer_summary");
const allTransferStages = transferLabels.flatMap((label) => [
  "test-" + label,
  "test-" + label + "-matched",
  "test-" + label + "-matched-or-none",
]);

const stages = resolveStages();
validateStages(stages);
validateManifest(manifest);
if (sourceRunId) ensureExists(sourceRootRunDir, "--source-run-id run directory does not exist");
if ((reuse.has("train") || reuse.has("base") || reuse.has("test_base")) && !sourceRunId) {
  throw new Error("--reuse requires --source-run-id so reused train/base artifacts are auditable");
}
fs.mkdirSync(rootRunDir, { recursive: true });
writeExperimentManifest();

for (const item of stages) {
  if (item === "train") runTrain();
  else if (item === "build") runBuild();
  else if (item === "test-base") runTestBase();
  else if (item.startsWith("test-s") && item.endsWith("-matched-or-none")) runMatchedTransfer(item.slice("test-".length, -"-matched-or-none".length), "matched_skill_or_none");
  else if (item.startsWith("test-s") && item.endsWith("-matched")) runMatchedTransfer(item.slice("test-".length, -"-matched".length), "matched_skill");
  else if (item.startsWith("test-s")) runGlobalTransfer(item.slice("test-".length));
  else if (item === "summarize") runSummarize();
}

function resolveStages() {
  if (onlyArms.length) return unique(["build", ...onlyArms, "summarize"]);
  if (stage === "all") return ["train", "build", "test-base", ...allTransferStages, "summarize"];
  return [normalizeTransferStageName(stage)];
}

function validateStages(items) {
  const known = new Set(["train", "build", "test-base", "summarize", ...allTransferStages]);
  for (const item of items) {
    if (!known.has(item)) throw new Error("Unknown stage/arm " + item + "; expected one of " + [...known].join(","));
  }
}

function normalizeTransferStageName(value) {
  let text = String(value || "").trim().replace(/_/g, "-");
  if (!text) return text;
  if (text === "base") return "test-base";
  if (/^s\d/.test(text)) text = "test-" + text;
  return text;
}

function runTrain() {
  if (reuse.has("train")) {
    ensureExists(sourceTrainDir(), "reused train run directory is required");
    console.log("[reuse] train from " + sourceTrainDir());
    return;
  }
  const ids = selectedIds("train_instances");
  const runPath = path.join(ROOT, "runs", runId, "train");
  if (skipTrainCompleted(runPath, ids, manifest.runtime.export_skill_rounds || [1, 5])) return;
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), commonParallelArgs({
    ids,
    rounds: manifest.runtime.train_rounds || 5,
    arm: manifest.runtime.train_arm || "evolving_skill",
    childRunId: runId + "/train",
    exportSkillRounds: exportSkillRounds.join(","),
  }), "train");
}

function runBuild() {
  if (skipCompleted(path.join(skillSetDir, "transfer_skill_sets.manifest.json"), "build")) return;
  if (!dryRun) ensureExists(sourceTrainDir(), "train run directory is required before build");
  runNode(script("build_transfer_skill_sets.mjs"), [
    "--manifest", manifestPath,
    "--source-run-dir", sourceTrainDir(),
    "--output-dir", skillSetDir,
    "--rounds", exportSkillRounds.join(","),
    "--max-rules", String(manifest.skill_budget?.max_rules || 60),
    "--max-chars", String(manifest.skill_budget?.max_chars || 12000),
  ], "build");
}

function runTestBase() {
  if (reuse.has("base") || reuse.has("test_base")) {
    ensureExists(sourceBaseDir(), "reused test-base run directory is required");
    console.log("[reuse] test-base from " + sourceBaseDir());
    return;
  }
  const ids = selectedIds("test_instances");
  const runPath = path.join(ROOT, "runs", runId, "test-base");
  if (skipCompleted(runPath, "test-base")) return;
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), commonParallelArgs({
    ids,
    rounds: manifest.runtime.test_rounds || 1,
    arm: manifest.runtime.test_base_arm || "no_skill",
    childRunId: runId + "/test-base",
  }), "test-base");
}

function runGlobalTransfer(label) {
  const ids = selectedIds("test_instances");
  const runPath = path.join(ROOT, "runs", runId, "test-" + label);
  const seedSkillFile = path.join(skillSetDir, label.toUpperCase() + ".SKILL.md");
  if (skipCompleted(runPath, "test-" + label)) return;
  if (!dryRun) ensureExists(seedSkillFile, label.toUpperCase() + " skill file is required before test-" + label);
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), [
    ...commonParallelArgs({
      ids,
      rounds: manifest.runtime.test_rounds || 1,
      arm: manifest.runtime.test_transfer_arm || "frozen_skill",
      childRunId: runId + "/test-" + label,
    }),
    "--seed-skill-file", seedSkillFile,
  ], "test-" + label);
}

function runMatchedTransfer(label, mode) {
  const stageLabel = label + (mode === "matched_skill_or_none" ? "-matched-or-none" : "-matched");
  const ids = selectedIds("test_instances");
  const runPath = path.join(ROOT, "runs", runId, "test-" + stageLabel);
  const poolDir = path.join(skillSetDir, label.toUpperCase() + ".pool");
  if (skipCompleted(runPath, "test-" + stageLabel)) return;
  if (!dryRun) ensureExists(poolDir, label.toUpperCase() + " skill pool directory is required before test-" + stageLabel);
  const selection = dryRun
    ? {
      armMapFile: path.join(matchDir, "test-" + stageLabel, "arm_map.json"),
      seedSkillFileMapFile: path.join(matchDir, "test-" + stageLabel, "seed_skill_file_map.json"),
      skillSelectionJsonMapFile: path.join(matchDir, "test-" + stageLabel, "skill_selection_json_map.json"),
    }
    : buildSkillSelectionMaps({ ids, label, mode, poolDir, outputDir: path.join(matchDir, "test-" + stageLabel) });
  runNode(script("run_real_llm_patch_generation_parallel.mjs"), [
    ...commonParallelArgs({
      ids,
      rounds: manifest.runtime.test_rounds || 1,
      arm: "frozen_skill",
      childRunId: runId + "/test-" + stageLabel,
    }),
    "--arm-map", selection.armMapFile,
    "--seed-skill-file-map", selection.seedSkillFileMapFile,
    "--skill-selection-json-map", selection.skillSelectionJsonMapFile,
  ], "test-" + stageLabel);
}

function buildSkillSelectionMaps({ ids, label, mode, poolDir, outputDir }) {
  const instances = loadInstancesById(ids);
  const skills = loadSkillPool(poolDir);
  if (!skills.length) throw new Error("No .SKILL.md files found in skill pool " + poolDir);
  fs.mkdirSync(path.join(outputDir, "skills"), { recursive: true });
  fs.mkdirSync(path.join(outputDir, "metadata"), { recursive: true });
  const armMap = {};
  const seedSkillFileMap = {};
  const metadataMap = {};
  const records = [];

  for (const instance of instances) {
    const goal = skillMatchGoal(instance);
    const ranked = skills.map((skill) => ({ skill, match: scoreSkillAgainstTask(goal, skill, { recallThreshold: matchRecallThreshold }) }))
      .sort((a, b) => b.match.power - a.match.power || b.match.m - a.match.m || a.skill.id.localeCompare(b.skill.id));
    const passing = ranked.filter((item) => item.match.activation_pass && item.match.recall_pass);
    const selected = mode === "matched_skill_or_none" ? passing[0] : ranked[0];
    const fallback = !selected || (mode === "matched_skill_or_none" && !selected.match.recall_pass);
    armMap[instance.instance_id] = fallback ? "no_skill" : "frozen_skill";

    const metadata = {
      schema_version: "swebench_transfer_skill_selection_v1",
      instance_id: instance.instance_id,
      repo: instance.repo,
      skill_set_label: label,
      selection_mode: mode,
      matcher: "scoreSkillAgainstTask/ver5_power_match_v1",
      recall_threshold: matchRecallThreshold,
      fallback_to_no_skill: fallback,
      selected_skill_id: fallback ? null : selected.skill.id,
      selected_skill_file: fallback ? null : selected.skill.source_file,
      selected_skill_sha256: fallback ? null : selected.skill.sha256,
      selected_match: fallback ? null : selected.match,
      skill_prompt_chars: fallback ? 0 : selected.skill.content.length,
      candidate_count: ranked.length,
      passing_candidate_count: passing.length,
      top_candidates: ranked.slice(0, 5).map((item, index) => ({
        rank: index + 1,
        skill_id: item.skill.id,
        source_file: item.skill.source_file,
        match: item.match,
      })),
    };

    if (!fallback) {
      const selectedFile = path.join(outputDir, "skills", safe(instance.instance_id) + ".SKILL.md");
      fs.writeFileSync(selectedFile, selected.skill.content, "utf8");
      seedSkillFileMap[instance.instance_id] = selectedFile;
      metadata.selected_skill_file_for_prompt = selectedFile;
    }
    const metadataFile = path.join(outputDir, "metadata", safe(instance.instance_id) + ".selection.json");
    fs.writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + "\n", "utf8");
    metadataMap[instance.instance_id] = metadataFile;
    records.push(metadata);
    console.log("[match] " + stageLabelFor(label, mode) + " " + instance.instance_id + " fallback=" + fallback + " selected=" + (metadata.selected_skill_id || "none") + " m=" + (metadata.selected_match?.m ?? "n/a") + " power=" + (metadata.selected_match?.power ?? "n/a"));
  }

  const armMapFile = path.join(outputDir, "arm_map.json");
  const seedSkillFileMapFile = path.join(outputDir, "seed_skill_file_map.json");
  const skillSelectionJsonMapFile = path.join(outputDir, "skill_selection_json_map.json");
  fs.writeFileSync(armMapFile, JSON.stringify(armMap, null, 2) + "\n", "utf8");
  fs.writeFileSync(seedSkillFileMapFile, JSON.stringify(seedSkillFileMap, null, 2) + "\n", "utf8");
  fs.writeFileSync(skillSelectionJsonMapFile, JSON.stringify(metadataMap, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outputDir, "skill_selection_manifest.json"), JSON.stringify({
    schema_version: "swebench_transfer_skill_selection_manifest_v1",
    run_id: runId,
    source_run_id: sourceRunId,
    skill_set_label: label,
    selection_mode: mode,
    pool_dir: poolDir,
    matcher: "scoreSkillAgainstTask/ver5_power_match_v1",
    recall_threshold: matchRecallThreshold,
    selected_count: records.filter((record) => !record.fallback_to_no_skill).length,
    fallback_count: records.filter((record) => record.fallback_to_no_skill).length,
    records,
  }, null, 2) + "\n", "utf8");
  return { armMapFile, seedSkillFileMapFile, skillSelectionJsonMapFile };
}

function commonParallelArgs({ ids, rounds, arm, childRunId, exportSkillRounds = null }) {
  const args = [
    "--instance-ids", ids.join(","),
    "--rounds", String(rounds),
    "--arm", arm,
    "--run-id", childRunId,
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
  ];
  if (exportSkillRounds) args.push("--export-skill-rounds", exportSkillRounds);
  return args;
}

function runSummarize() {
  if (skipCompleted(path.join(summaryDir, "paired_results.csv"), "summarize")) return;
  const baseDir = baseRunDirForSummary();
  const transferStages = transferStagesForSummary();
  if (!dryRun) {
    ensureExists(baseDir, "test-base run directory is required before summarize");
    for (const item of transferStages) ensureExists(item.dir, item.label + " run directory is required before summarize");
  }
  runNode(script("summarize_skill_transfer.mjs"), [
    "--manifest", manifestPath,
    "--base-run-dir", baseDir,
    "--transfer-run-dirs", transferStages.map((item) => item.label + "=" + item.dir).join(","),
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

function sourceTrainDir() { return reuse.has("train") ? path.join(sourceRootRunDir, "train") : path.join(ROOT, "runs", runId, "train"); }
function sourceBaseDir() { return path.join(sourceRootRunDir, "test-base"); }
function currentBaseDir() { return path.join(ROOT, "runs", runId, "test-base"); }
function baseRunDirForSummary() { return (reuse.has("base") || reuse.has("test_base")) ? sourceBaseDir() : currentBaseDir(); }

function transferStagesForSummary() {
  const explicit = stages.filter((item) => item.startsWith("test-s"));
  const candidates = explicit.length ? explicit : allTransferStages;
  return candidates.map((stageName) => ({ label: stageName.slice("test-".length), dir: runDirForTransferStage(stageName) }))
    .filter((item) => dryRun || fs.existsSync(item.dir));
}

function runDirForTransferStage(stageName) {
  const current = path.join(ROOT, "runs", runId, stageName);
  if (fs.existsSync(current) || !sourceRootRunDir) return current;
  const source = path.join(sourceRootRunDir, stageName);
  return fs.existsSync(source) ? source : current;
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

function loadInstancesById(ids) {
  const idsJson = JSON.stringify(ids);
  const scriptText = `
from datasets import load_dataset
import json
ids = ${idsJson}
target = set(ids)
ds = load_dataset("SWE-bench/SWE-bench_Verified", split="test")
items = []
for ex in ds:
    if ex["instance_id"] in target:
        items.append({
            "instance_id": ex["instance_id"],
            "repo": ex["repo"],
            "problem_statement": ex["problem_statement"],
            "FAIL_TO_PASS": ex.get("FAIL_TO_PASS"),
            "PASS_TO_PASS": ex.get("PASS_TO_PASS"),
        })
by_id = {item["instance_id"]: item for item in items}
missing = [item for item in ids if item not in by_id]
if missing:
    raise SystemExit("Missing SWE-bench instance ids: " + ",".join(missing))
print(json.dumps([by_id[item] for item in ids], ensure_ascii=False))
`;
  const result = spawnSync(VENV_PY, ["-c", scriptText], { cwd: path.resolve("."), env: hfOfflineEnv(), encoding: "utf8", maxBuffer: 1024 * 1024 * 20 });
  if (result.status === 0) return JSON.parse(result.stdout.slice(result.stdout.indexOf("[")));
  console.warn("[match] warning: could not load SWE-bench dataset for match goal text; falling back to manifest instance ids and inferred repos.\n" + result.stderr.trim());
  return ids.map((instanceId) => ({
    instance_id: instanceId,
    repo: repoFromInstanceId(instanceId),
    problem_statement: "",
    FAIL_TO_PASS: [],
    PASS_TO_PASS: [],
    instance_source: "fallback_manifest_ids",
  }));
}

function loadSkillPool(poolDir) {
  return fs.readdirSync(poolDir)
    .filter((file) => file.endsWith(".SKILL.md"))
    .sort()
    .map((file) => {
      const sourceFile = path.join(poolDir, file);
      const content = fs.readFileSync(sourceFile, "utf8");
      return parseSkill(content, sourceFile);
    });
}

function parseSkill(content, sourceFile) {
  const meta = (key) => content.match(new RegExp("^" + key + ":\\s*(.+)$", "m"))?.[1]?.trim() || "";
  const tags = meta("tags").split(",").map((item) => item.trim()).filter(Boolean);
  return {
    id: meta("id") || path.basename(sourceFile, ".SKILL.md"),
    name: meta("name") || path.basename(sourceFile, ".SKILL.md"),
    description: firstPurpose(content) || meta("name") || path.basename(sourceFile, ".SKILL.md"),
    tags,
    activation_condition: meta("activation_condition"),
    must_trigger_tags: (meta("must_trigger_tags") || meta("required_trigger_tags")).split(",").map((item) => item.trim()).filter(Boolean),
    quality_score: Number(meta("quality_score") || 0.65),
    content,
    source_file: sourceFile,
    sha256: crypto.createHash("sha256").update(content).digest("hex"),
  };
}

function firstPurpose(content) {
  const lines = String(content || "").split(/\r?\n/);
  const idx = lines.findIndex((line) => /^##\s+Purpose\s*$/i.test(line));
  if (idx < 0) return "";
  return lines.slice(idx + 1).find((line) => line.trim().startsWith("- "))?.replace(/^\s*-\s+/, "").trim() || "";
}

function skillMatchGoal(instance) {
  return [
    "SWE-bench Verified code repair task",
    "Instance: " + instance.instance_id,
    "Repository: " + instance.repo,
    "Problem statement:",
    instance.problem_statement,
    "FAIL_TO_PASS: " + JSON.stringify(instance.FAIL_TO_PASS || []),
    "PASS_TO_PASS: " + JSON.stringify(instance.PASS_TO_PASS || []),
  ].join("\n");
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
    schema_version: "swebench_skill_transfer_experiment_run_v2",
    run_id: runId,
    source_run_id: sourceRunId,
    reuse: [...reuse],
    manifest: manifestPath,
    requested_stage: stage,
    only_arms: onlyArms,
    stages,
    dry_run: dryRun,
    smoke_test: smokeTest,
    resume,
    parallel_instances: parallelInstances,
    verifier_max_attempts: verifierMaxAttempts,
    verifier_retry_delay_seconds: verifierRetryDelaySeconds,
    job_max_attempts: jobMaxAttempts,
    job_retry_delay_seconds: jobRetryDelaySeconds,
    match_recall_threshold: matchRecallThreshold,
    arm_semantics: {
      global_s1_global_s2: "test-sN uses the round-N global frozen skill file for every test instance.",
      matched_skill: "test-sN-matched selects the top scoring skill from the round-N skill pool for each test instance, without applying the recall fallback threshold.",
      matched_skill_or_none: "test-sN-matched-or-none selects from the round-N skill pool only when the matcher passes activation and recall threshold; otherwise that instance runs no_skill.",
    },
    run_dirs: {
      train: sourceTrainDir(),
      test_base: baseRunDirForSummary(),
      transfer: Object.fromEntries(allTransferStages.map((item) => [item.slice("test-".length), runDirForTransferStage(item)])),
      skill_sets: skillSetDir,
      skill_matches: matchDir,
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

function hfOfflineEnv() {
  const env = {
    ...process.env,
    HF_HUB_OFFLINE: process.env.HF_HUB_OFFLINE || "1",
    HF_DATASETS_OFFLINE: process.env.HF_DATASETS_OFFLINE || "1",
  };
  if (process.env.SWEBENCH_HF_HOME) env.HF_HOME = process.env.SWEBENCH_HF_HOME;
  return env;
}

function stageLabelFor(label, mode) { return "test-" + label + (mode === "matched_skill_or_none" ? "-matched-or-none" : "-matched"); }
function ensureExists(target, message) { if (!fs.existsSync(target)) throw new Error(message + ": " + target); }
function script(name) { return path.join(ROOT, "scripts", name); }
function sortObject(value) { return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))); }
function shellQuote(value) { return /[^A-Za-z0-9_./:=,-]/.test(value) ? JSON.stringify(value) : value; }
function timestamp() { const d = new Date(); const z = (n) => String(n).padStart(2, "0"); return d.getFullYear() + z(d.getMonth() + 1) + z(d.getDate()) + "_" + z(d.getHours()) + z(d.getMinutes()) + z(d.getSeconds()); }
function safe(value) { return String(value).replace(/[^A-Za-z0-9_.-]/g, "_"); }
function unique(values) { return [...new Set(values)]; }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function flag(name) { return process.argv.includes(name); }
function arg(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
function csv(value) { return String(value || "").split(",").map((item) => item.trim()).filter(Boolean); }
