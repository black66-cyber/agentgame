#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const DEFAULT_ROOT = path.resolve("experiments/swebench-verified-skill-evolution");
const manifestPath = path.resolve(arg("--manifest") || path.join(DEFAULT_ROOT, "manifests", "swebench_skill_transfer_v1.json"));
const manifest = readJson(manifestPath);
const sourceRunDir = path.resolve(required("--source-run-dir"));
const outputDir = path.resolve(required("--output-dir"));
const rounds = csv(arg("--rounds") || (manifest.runtime?.export_skill_rounds || [1, 5]).join(",")).map(Number);
const maxRules = Number(arg("--max-rules") || manifest.skill_budget?.max_rules || 60);
const maxChars = Number(arg("--max-chars") || manifest.skill_budget?.max_chars || 12000);

if (!rounds.length || rounds.some((round) => !Number.isInteger(round) || round <= 0)) throw new Error("--rounds must contain positive integers");
if (!Number.isInteger(maxRules) || maxRules <= 0) throw new Error("--max-rules must be positive");
if (!Number.isInteger(maxChars) || maxChars <= 0) throw new Error("--max-chars must be positive");

fs.mkdirSync(outputDir, { recursive: true });
const sourceFiles = findSkillSnapshots(sourceRunDir);
if (!sourceFiles.length) throw new Error("No exported Skill snapshots found under " + sourceRunDir);

const results = [];
for (const round of rounds) {
  const result = buildRoundSkillSet({ round, sourceFiles });
  const label = "S" + round;
  const skillPath = path.join(outputDir, label + ".SKILL.md");
  const auditPath = path.join(outputDir, label + ".audit.json");
  fs.writeFileSync(skillPath, renderSkill({ label, round, rules: result.kept }), "utf8");
  fs.writeFileSync(auditPath, JSON.stringify({
    schema_version: "swebench_transfer_skill_audit_v1",
    manifest: manifestPath,
    source_run_dir: sourceRunDir,
    round,
    output_skill_file: skillPath,
    snapshot_count: result.snapshotCount,
    train_instance_count: manifest.train_instances?.length || null,
    max_rules: maxRules,
    max_chars: maxChars,
    candidate_rule_count: result.candidateRuleCount,
    kept_rule_count: result.kept.length,
    dropped_rule_count: result.dropped.length,
    kept_rules: result.kept.map(auditRule),
    dropped_rules: result.dropped.map(auditRule),
  }, null, 2) + "\n", "utf8");
  results.push({ label, skillPath, auditPath, keptRuleCount: result.kept.length, droppedRuleCount: result.dropped.length });
  console.log("Wrote " + skillPath + " with " + result.kept.length + " rules");
}

fs.writeFileSync(path.join(outputDir, "transfer_skill_sets.manifest.json"), JSON.stringify({
  schema_version: "swebench_transfer_skill_sets_v1",
  manifest: manifestPath,
  source_run_dir: sourceRunDir,
  max_rules: maxRules,
  max_chars: maxChars,
  skill_sets: results,
}, null, 2) + "\n", "utf8");

function buildRoundSkillSet({ round, sourceFiles }) {
  const suffix = "__after_round_" + pad(round) + ".SKILL.md";
  const snapshots = sourceFiles.filter((file) => path.basename(file).endsWith(suffix));
  if (!snapshots.length) throw new Error("No exported Skill snapshots for round " + round + " under " + sourceRunDir);
  const trainSet = new Set(manifest.train_instances || []);
  const byKey = new Map();
  const dropped = [];

  for (const file of snapshots.sort()) {
    const instanceId = path.basename(file).slice(0, -suffix.length);
    const sourceOrder = (manifest.train_instances || []).indexOf(instanceId);
    const sourceRank = sourceOrder < 0 ? Number.MAX_SAFE_INTEGER : sourceOrder;
    if (trainSet.size && !trainSet.has(instanceId)) {
      dropped.push(ruleRecord({ rule: "snapshot:" + instanceId, sources: [source(instanceId, file, sourceRank)], reason: "not_in_train_manifest" }));
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    for (const item of extractCandidateRules(text)) {
      const sanitized = sanitizeRule(item.rule, instanceId);
      const sources = [source(instanceId, file, sourceRank, item.section)];
      if (!sanitized.trim()) {
        dropped.push(ruleRecord({ rule: item.rule, sources, reason: "empty_after_task_specific_stripping" }));
        continue;
      }
      if (looksTaskSpecific(sanitized)) {
        dropped.push(ruleRecord({ rule: item.rule, sanitized_rule: sanitized, sources, reason: "task_specific_reference" }));
        continue;
      }
      const key = normalizeRule(sanitized);
      if (!key) {
        dropped.push(ruleRecord({ rule: item.rule, sanitized_rule: sanitized, sources, reason: "empty_normalized_rule" }));
        continue;
      }
      const existing = byKey.get(key);
      if (existing) {
        existing.sources.push(...sources);
        existing.support = new Set(existing.sources.map((entry) => entry.instance_id)).size;
        existing.source_rank = Math.min(existing.source_rank, sourceRank);
      } else {
        byKey.set(key, ruleRecord({
          rule: sanitized,
          sources,
          reason: "kept_candidate",
          support: 1,
          source_rank: sourceRank,
        }));
      }
    }
  }

  const candidates = [...byKey.values()].sort((a, b) => {
    if (b.support !== a.support) return b.support - a.support;
    if (a.source_rank !== b.source_rank) return a.source_rank - b.source_rank;
    return a.rule.localeCompare(b.rule);
  });
  const kept = [];
  let usedChars = skillHeader(round).length;
  for (const candidate of candidates) {
    if (kept.length >= maxRules) {
      dropped.push({ ...candidate, reason: "dropped_by_max_rules_budget" });
      continue;
    }
    const lineChars = candidate.rule.length + 3;
    if (usedChars + lineChars > maxChars) {
      dropped.push({ ...candidate, reason: "dropped_by_max_chars_budget" });
      continue;
    }
    kept.push({ ...candidate, reason: "kept" });
    usedChars += lineChars;
  }
  if (!kept.length) throw new Error("No reusable rules remained for round " + round);
  return { kept, dropped, snapshotCount: snapshots.length, candidateRuleCount: candidates.length };
}

function findSkillSnapshots(rootDir) {
  const result = [];
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && /__after_round_\d+\.SKILL\.md$/.test(entry.name)) result.push(full);
    }
  }
  return result.sort();
}

function extractCandidateRules(text) {
  const result = [];
  let section = null;
  for (const line of String(text).split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+)$/);
    if (heading) {
      section = heading[1].trim();
      continue;
    }
    if (/^-\s+/.test(line) && reusableSection(section)) result.push({ section, rule: line.replace(/^-\s+/, "").trim() });
  }
  return result;
}

function reusableSection(section) {
  return ["Execution Rules", "Efficient Trace Rules", "Steps", "Pre-Checks", "Pitfalls", "Transfer Rules"].includes(section);
}

function repositoryCountRepos(repositoryCounts) {
  if (!repositoryCounts || typeof repositoryCounts !== "object") return [];
  const nested = [repositoryCounts.train, repositoryCounts.test].filter((value) => value && typeof value === "object");
  const source = nested.length ? Object.assign({}, ...nested) : repositoryCounts;
  return Object.keys(source);
}

function sanitizeRule(rule, instanceId) {
  let value = String(rule || "");
  value = value.replace(new RegExp(escapeRegExp(instanceId), "g"), "this instance");
  for (const repo of repositoryCountRepos(manifest.selection_policy?.repository_counts || {})) {
    const shortName = repo.split("/").pop();
    value = value.replace(new RegExp(escapeRegExp(repo), "gi"), "the target repository");
    value = value.replace(new RegExp("\\b" + escapeRegExp(shortName) + "\\b", "gi"), "the target package");
  }
  value = value.replace(/\b[\w.-]+\.(py|js|json|md|rst|toml|yaml|yml|txt)\b/g, "a relevant source file");
  value = value.replace(/\b(?:FAIL_TO_PASS|PASS_TO_PASS)\b/g, "verifier tests");
  return value.replace(/\s+/g, " ").trim();
}

function looksTaskSpecific(value) {
  return /[\w-]+__[\w-]+-\d+|\b[\w./-]+\.(?:py|js|json|md|rst|toml|yaml|yml|txt)\b|diff --git|@@\s+-\d+/i.test(value);
}

function renderSkill({ label, round, rules }) {
  return skillHeader(round).replace("TRANSFER_LABEL", label) + rules.map((entry) => "- " + entry.rule).join("\n") + "\n";
}

function skillHeader(round) {
  return [
    "# SWE-bench Transfer Code Repair",
    "",
    "id: swebench_transfer_code_repair_r" + round,
    "name: SWE-bench Transfer Code Repair Round " + round,
    "tags: swebench, code-repair, transferable-skill",
    "skill_type: user_task",
    "recommended_for_user_tasks: true",
    "activation_condition: Use for a new SWE-bench Verified code repair task.",
    "",
    "## Purpose",
    "",
    "- Reuse verifier-grounded repair rules distilled from the fixed SWE-bench transfer training set.",
    "",
    "## Transfer Rules",
    "",
  ].join("\n");
}

function auditRule(entry) {
  return {
    rule: entry.rule,
    sanitized_rule: entry.sanitized_rule || undefined,
    reason: entry.reason,
    support_count: entry.support || new Set((entry.sources || []).map((source) => source.instance_id)).size,
    source_instance_ids: [...new Set((entry.sources || []).map((source) => source.instance_id))].sort(),
    sources: entry.sources || [],
  };
}

function source(instanceId, file, sourceRank, section = null) { return { instance_id: instanceId, file, source_rank: sourceRank, section }; }
function ruleRecord(fields) { return { support: fields.support || new Set((fields.sources || []).map((entry) => entry.instance_id)).size, source_rank: fields.source_rank ?? Math.min(...(fields.sources || []).map((entry) => entry.source_rank || 0)), ...fields }; }
function normalizeRule(value) { return String(value || "").toLowerCase().replace(/\s+/g, " ").trim(); }
function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
function pad(value) { return String(value).padStart(2, "0"); }
function csv(value) { return String(value || "").split(",").map((item) => item.trim()).filter(Boolean); }
function readJson(file) { return JSON.parse(fs.readFileSync(file, "utf8")); }
function arg(name) { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; }
function required(name) { const value = arg(name); if (!value) throw new Error("Missing " + name); return value; }
