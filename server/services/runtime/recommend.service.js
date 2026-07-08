import fs from "node:fs";
import path from "node:path";
import { createSkill, createSkillSnapshot } from "../../models/skill.model.js";
import { newId, nowIso } from "../../utils/ids.js";
import { optimizeSkillPrompt, traceToSkillPrompt } from "../../prompts/index.js";

const SIMILARITY_THRESHOLD = 6;
export const NO_SKILL_ID = "__no_skill__";

export class RecommendService {
  constructor({ repo, skillsDir, cacheDir, llmAdapter = null, auditLog = null }) {
    this.repo = repo;
    this.skillsDir = skillsDir;
    this.cacheDir = cacheDir;
    this.llmAdapter = llmAdapter;
    this.auditLog = auditLog;
  }

  readFileIfExists(filePath) {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  }

  writeSkillFile(filePath, content, metadata = {}) {
    const beforeContent = this.readFileIfExists(filePath);
    fs.writeFileSync(filePath, content);
    this.auditLog?.recordSkillFileChange({
      filePath,
      beforeContent,
      afterContent: content || "",
      ...metadata,
    });
  }

  syncSeedSkills() {
    fs.mkdirSync(this.skillsDir, { recursive: true });
    const files = fs.readdirSync(this.skillsDir).filter((file) => file.endsWith(".SKILL.md")).sort();
    const discovered = files.map((file) => {
      const sourcePath = path.join(this.skillsDir, file);
      const content = fs.readFileSync(sourcePath, "utf8");
      const parsed = this.parseSkill(content, sourcePath);
      const existing = this.repo.get("skills", parsed.id);
      const skill = existing ? { ...parsed, version: existing.version || 1, created_at: existing.created_at } : parsed;
      return { skill, mtimeMs: fs.statSync(sourcePath).mtimeMs };
    });
    const byFamily = new Map();
    for (const item of discovered) {
      const key = skillFamilyKey(item.skill);
      const previous = byFamily.get(key);
      if (!previous || item.mtimeMs > previous.mtimeMs) byFamily.set(key, item);
    }
    const loaded = [...byFamily.values()].map((item) => this.repo.upsert("skills", item.skill));
    this.pruneMissingGlobalSeedSkills(new Set(loaded.map((skill) => skill.id)));
    this.ensureNoSkill();
    this.localizeExistingSkills();
    return loaded;
  }

  pruneMissingGlobalSeedSkills(loadedIds) {
    const skills = this.repo.list("skills");
    const next = skills.filter((skill) => {
      if (skill.scope === "task" && skill.origin === "seed_snapshot" && skill.parent_skill_id && !loadedIds.has(skill.parent_skill_id)) return false;
      if (skill.scope !== "global_seed") return true;
      return loadedIds.has(skill.id);
    });
    if (next.length !== skills.length) this.repo.write("skills", next);
  }

  localizeExistingSkills() {
    for (const skill of this.repo.list("skills")) {
      const next = localizeSkillRecord(skill);
      if (next !== skill) this.repo.upsert("skills", next);
    }
  }

  parseSkill(content, sourcePath) {
    const meta = (key) => {
      const match = content.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
      return match ? match[1].trim() : null;
    };
    const id = meta("id") || path.basename(sourcePath).replace(".SKILL.md", "");
    const name = meta("name") || id.replaceAll("_", " ");
    const tags = (meta("tags") || "").split(",").map((tag) => tag.trim()).filter(Boolean);
    const skillType = meta("skill_type") || inferSkillType(tags);
    const recommendedForUserTasks = parseBoolean(meta("recommended_for_user_tasks"), skillType !== "system_algorithm");
    return createSkill({
      id,
      name,
      description: firstPurpose(content) || name,
      tags,
      scope: "global_seed",
      origin: "seed",
      sourcePath,
      content,
      activationCondition: meta("activation_condition") || "",
      location: meta("location") || sourcePath,
      skillType,
      recommendedForUserTasks,
    });
  }

  ensureNoSkill() {
    const existing = this.repo.get("skills", NO_SKILL_ID);
    const noSkill = {
      id: NO_SKILL_ID,
      name: "无匹配技能",
      description: "没有检索到足够匹配的用户任务技能。Agent 会先无技能执行，再用 trace 和反馈沉淀新技能。",
      tags: ["no_skill", "bootstrap", "trace"],
      version: 1,
      scope: "system",
      task_id: null,
      subtask_id: null,
      parent_skill_id: null,
      origin: "system_fallback",
      status: "locked",
      quality_score: 0,
      usage_count: existing?.usage_count || 0,
      success_rate: existing?.success_rate || 0,
      stability: existing?.stability || 0,
      avg_runtime: existing?.avg_runtime || 0,
      activation_condition: "Use only when no retrieved skill passes the value threshold.",
      location: "system://no-skill",
      source_path: null,
      content: "",
      algorithm_metadata: { algorithm: "no_skill_bootstrap_v0" },
      skill_type: "system_fallback",
      recommended_for_user_tasks: true,
      created_at: existing?.created_at || nowIso(),
      updated_at: nowIso(),
    };
    return this.repo.upsert("skills", noSkill);
  }

  allSkills() {
    const skills = this.repo.list("skills");
    return skills.length ? skills : this.syncSeedSkills();
  }

  taskSkills(taskId) {
    const task = this.repo.get("tasks", taskId);
    return this.allSkills().filter((skill) => (
      skill.scope === "task"
      && skill.task_id === taskId
      && skill.status === "active"
      && isRecommendableUserTaskSkill(skill)
      && isSeedRelevantToTask(task?.question || "", skill)
    ));
  }

  prepareTaskWorkspace(taskId, question) {
    const seeds = this.allSkills().filter((skill) => (
      skill.scope === "global_seed"
      && isRecommendableUserTaskSkill(skill)
      && isSeedRelevantToTask(question, skill)
    ));
    for (const seed of seeds) {
      const existing = this.taskSkills(taskId).find((skill) => skill.parent_skill_id === seed.id && skill.origin === "seed_snapshot");
      if (existing) continue;
      const taskSkill = createSkill({
        id: newId("taskskill"),
        name: seed.name,
        description: seed.description,
        tags: seed.tags,
        version: seed.version || 1,
        scope: "task",
        taskId,
        parentSkillId: seed.id,
        origin: "seed_snapshot",
        sourcePath: seed.source_path,
        content: seed.content,
        skillType: seed.skill_type || "user_task",
        recommendedForUserTasks: seed.recommended_for_user_tasks !== false,
        algorithmMetadata: { algorithm: "task_skill_workspace_v0", source: "global_seed_skill", question_preview: question.slice(0, 180) },
      });
      this.repo.upsert("skills", taskSkill);
    }
    return this.snapshotTaskSkills(taskId);
  }

  snapshotTaskSkills(taskId) {
    const dir = path.join(this.cacheDir, "tasks", taskId, "skills");
    fs.mkdirSync(dir, { recursive: true });
    return this.taskSkills(taskId).map((skill) => {
      const cachePath = path.join(dir, `${skill.id}.SKILL.md`);
      this.writeSkillFile(cachePath, skill.content || "", {
        action: "task_skill_snapshot_written",
        task_id: taskId,
        skill_id: skill.id,
        skill_name: skill.name,
        skill_scope: skill.scope,
        skill_origin: skill.origin,
      });
      const existing = this.repo.allBy("skill_snapshots", "task_id", taskId).find((snapshot) => snapshot.skill_id === skill.id);
      const snapshot = createSkillSnapshot({ taskId, skill, cachePath });
      return this.repo.upsert("skill_snapshots", existing ? { ...snapshot, id: existing.id } : snapshot);
    });
  }

  snapshotSelectedSkill({ taskId, subtaskId, skillId, recommendationScore = null }) {
    if (!skillId || skillId === NO_SKILL_ID) return null;
    const skill = this.repo.get("skills", skillId);
    if (!skill) return null;
    const dir = path.join(this.cacheDir, "tasks", taskId, "skills");
    fs.mkdirSync(dir, { recursive: true });
    const cachePath = path.join(dir, `${skill.id}.selected.SKILL.md`);
    this.writeSkillFile(cachePath, skill.content || "", {
      action: "selected_skill_snapshot_written",
      task_id: taskId,
      subtask_id: subtaskId,
      skill_id: skill.id,
      skill_name: skill.name,
      recommendation_score: recommendationScore,
    });
    const snapshot = {
      ...createSkillSnapshot({ taskId, skill: { ...skill, subtask_id: subtaskId }, cachePath, snapshotType: "recommendation", recommendationScore }),
      subtask_id: subtaskId,
    };
    return this.repo.upsert("skill_snapshots", snapshot);
  }

  buildSkillIndex(taskId = null) {
    const candidates = taskId ? this.taskSkills(taskId) : this.allSkills().filter((skill) => skill.scope === "global_seed" && isRecommendableUserTaskSkill(skill));
    return candidates.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      tags: skill.tags || [],
      activation_condition: skill.activation_condition || "",
      location: skill.location || skill.source_path || "",
      scope: skill.scope,
      origin: skill.origin,
      success_rate: skill.success_rate || 0,
      stability: skill.stability || 0,
      avg_runtime: skill.avg_runtime || 0,
      usage_count: skill.usage_count || 0,
    }));
  }

  recommend(goal, { taskId = null, limit = 3, allowCreate = false } = {}) {
    const candidates = taskId ? this.taskSkills(taskId) : this.allSkills().filter((skill) => skill.scope === "global_seed" && isRecommendableUserTaskSkill(skill));
    const ranked = dedupeRankedSkills(candidates.map((skill) => [scoreSkill(goal, skill), skill]).sort((a, b) => b[0] - a[0] || a[1].id.localeCompare(b[1].id)));
    const bestScore = ranked[0]?.[0] || 0;
    const noSkill = this.ensureNoSkill();
    const noSkillCard = {
      ...noSkill,
      recommendation_score: bestScore,
      recommendation_similarity: similarityForScore(bestScore),
      recommendation_reason: `无匹配技能兜底项：如果当前推荐都不合适，可选择 s=∅ 执行，再用 trace + feedback 生成或修复 skill。`,
      skill_value: skillValueForRecommendation(bestScore, noSkill),
      is_no_skill: true,
      skill_index: this.buildSkillIndex(taskId),
    };
    if (!ranked.length || bestScore < SIMILARITY_THRESHOLD) {
      return [
        {
          ...noSkillCard,
          recommendation_reason: `没有 skill 通过阈值 ${SIMILARITY_THRESHOLD}，先执行 s=∅，再用 trace + feedback 生成或修复 skill。`,
        },
        ...ranked.slice(0, Math.max(0, limit - 1)).map(([score, skill]) => ({
          ...skill,
          recommendation_score: score,
          recommendation_similarity: similarityForScore(score),
          recommendation_reason: recommendationReason(skill, score, goal),
          skill_value: skillValueForRecommendation(score, skill),
          skill_index: this.buildSkillIndex(taskId),
        })),
      ];
    }
    if (allowCreate && taskId && false) {
      this.createTaskSkillFromGap(taskId, goal, bestScore);
    }
    return [
      ...ranked.slice(0, limit).map(([score, skill]) => ({
      ...skill,
      recommendation_score: score,
      recommendation_similarity: similarityForScore(score),
      recommendation_reason: recommendationReason(skill, score, goal),
      skill_value: skillValueForRecommendation(score, skill),
      skill_index: this.buildSkillIndex(taskId),
      })),
      noSkillCard,
    ];
  }

  findGeneratedSkill(taskId, goal) {
    return this.taskSkills(taskId).find((skill) => skill.origin === "generated_for_task" && skill.algorithm_metadata?.goal === goal);
  }

  createTaskSkillFromGap(taskId, goal, bestScore) {
    const skillId = newId("taskskill");
    const name = `任务技能：${goal.slice(0, 28)}`;
    const content = generatedSkillContent(skillId, name, goal, "new_task_skill", "keyword_similarity_threshold_v0");
    const skill = createSkill({
      id: skillId,
      name,
      description: `为当前任务生成的任务级技能：${goal}`,
      tags: inferTags(goal),
      scope: "task",
      taskId,
      origin: "generated_for_task",
      content,
      skillType: "user_task",
      recommendedForUserTasks: true,
      algorithmMetadata: { algorithm: "keyword_similarity_threshold_v0", similarity_threshold: SIMILARITY_THRESHOLD, best_existing_score: bestScore, created_reason: "no_relevant_skill", goal },
    });
    this.repo.upsert("skills", skill);
    this.snapshotTaskSkills(taskId);
    return skill;
  }

  createBootstrapSkillAfterNoSkillExecution({ taskId, subtaskId, goal, traceSummary, output }) {
    const existing = this.taskSkills(taskId).find((skill) => (
      skill.subtask_id === subtaskId
      && skill.origin === "no_skill_bootstrap"
      && skill.algorithm_metadata?.goal === goal
    ));
    const content = existing?.content || generatedBootstrapSkillContent(existing?.id || newId("taskskill"), goal, traceSummary, output);
    const skill = existing ? this.repo.upsert("skills", {
      ...existing,
      content,
      updated_at: nowIso(),
    }) : this.repo.upsert("skills", createSkill({
      id: content.match(/^id:\s*(.+)$/m)?.[1]?.trim() || newId("taskskill"),
      name: `草稿技能：${goal.slice(0, 24)}`,
      description: `无匹配技能执行后，为当前子任务生成的初始 skill：${goal}`,
      tags: [...new Set([...inferTags(goal), "bootstrap", "draft"])].slice(0, 8),
      scope: "task",
      taskId,
      subtaskId,
      origin: "no_skill_bootstrap",
      content,
      skillType: "user_task",
      recommendedForUserTasks: true,
      algorithmMetadata: {
        algorithm: "no_skill_execution_bootstrap_v1",
        goal,
        source_trace_summary: traceSummary,
        source_output_preview: String(output || "").slice(0, 1000),
        created_after_execution: true,
      },
    }));
    this.snapshotTaskSkills(taskId);
    return {
      skill_id: skill.id,
      candidate_skill_ids: nextCandidateSkillIdsForBootstrap(this.repo.get("subtasks", subtaskId)?.candidate_skill_ids || [], skill.id),
    };
  }

  async createSkillFromTrace({ taskId, subtaskId, goal, traceSummary, output, feedbackSummary, accepted, valueGate, enhancementTags }) {
    const skillId = newId("taskskill");
    const llm = await this.generateSkillFromTrace({ goal, traceSummary, output, feedbackSummary, accepted, valueGate, enhancementTags });
    const name = llm.data.name || (accepted ? `轨迹沉淀技能：${goal.slice(0, 28)}` : `修复草稿技能：${goal.slice(0, 24)}`);
    const fallbackContent = accepted
      ? generatedSkillContent(skillId, name, `${goal}\n\nTrace: ${traceSummary}\n\nOutput: ${output}\n\nFeedback: ${feedbackSummary}`, "trace_positive_bootstrap", "trace_feedback_distillation_v0")
      : applySkillPatchContent(
        generatedBootstrapSkillContent(skillId, goal, traceSummary, output),
        buildSkillRepairPatch({
          feedbackSummary,
          enhancementTags,
          repairState: {
            q_t: goal,
            o_t: output,
            tau_t: traceSummary,
            f_t: feedbackSummary,
            valueGate,
          },
        }),
      );
    const content = ensureSkillIdentity(
      llm.data.content || fallbackContent,
      skillId,
      name,
    );
    const skill = createSkill({
      id: skillId,
      name,
      description: accepted ? "从用户接受的无技能执行轨迹中沉淀出的技能。" : "从失败的无技能执行轨迹和用户反馈中生成的修复草稿技能。",
      tags: [...new Set([...(llm.data.tags || inferTags(goal)), "trace", accepted ? "accepted" : "repair"])].slice(0, 8),
      scope: "task",
      taskId,
      subtaskId,
      origin: accepted ? "trace_distilled" : "trace_bootstrap_draft",
      content,
      skillType: "user_task",
      recommendedForUserTasks: true,
      algorithmMetadata: {
        algorithm: "trace_feedback_distillation_v0",
        source_execution_trace_summary: traceSummary,
        output,
        feedback_summary: feedbackSummary,
        accepted,
        value_gate: valueGate,
        llm_used: llm.used_llm,
        llm_error: llm.error || null,
      },
    });
    this.repo.upsert("skills", skill);
    this.snapshotTaskSkills(taskId);
    return {
      mode: accepted ? "trace_to_skill_create" : "trace_to_skill_draft",
      skill_id: skillId,
      new_skill_id: skillId,
      enhancement_tags: llm.data.enhancement_tags || enhancementTags,
      before_summary: "s=∅，本轮没有可用 skill。",
      after_summary: summarizeSkill(content),
      reason: llm.data.reason || (accepted ? "无技能执行被用户接受，因此将本轮 trace 沉淀为可复用技能。" : "无技能执行未通过，trace 和反馈先进入修复草稿。"),
      upgrade_details: buildTraceSkillDetails({ name, content, goal, traceSummary, feedbackSummary, accepted, valueGate }),
      llm_used: llm.used_llm,
      llm_error: llm.error || null,
      value_gate: valueGate,
    };
  }

  updateSkillStats(skillId, { accepted, execution }) {
    if (!skillId || skillId === NO_SKILL_ID) return null;
    const skill = this.repo.get("skills", skillId);
    if (!skill) return null;
    const usageCount = (skill.usage_count || 0) + 1;
    const previousSuccesses = Math.round(((skill.success_rate || 0) / 100) * (skill.usage_count || 0));
    const successCount = previousSuccesses + (accepted ? 1 : 0);
    const runtime = runtimeSeconds(execution?.started_at, execution?.ended_at);
    const previousAvg = skill.avg_runtime || 0;
    const avgRuntime = runtime == null ? previousAvg : Math.round((((previousAvg * (usageCount - 1)) + runtime) / usageCount) * 100) / 100;
    const successRate = Math.round((successCount / usageCount) * 10000) / 100;
    const stability = Math.round((Math.max(0, successRate - Math.min(25, avgRuntime * 2))) * 100) / 100;
    return this.repo.upsert("skills", {
      ...skill,
      usage_count: usageCount,
      success_rate: successRate,
      stability,
      avg_runtime: avgRuntime,
      updated_at: nowIso(),
      algorithm_metadata: {
        ...(skill.algorithm_metadata || {}),
        last_stats_update: nowIso(),
      },
    });
  }

  finalizeAcceptedSkill({ taskId, skillId, feedbackId }) {
    if (!skillId || skillId === NO_SKILL_ID) return null;
    const skill = this.repo.get("skills", skillId);
    if (!skill) return null;
    const content = finalizeAcceptedSkillContent(skill.content || "");
    if (content === `${String(skill.content || "").trim()}\n`) return skill;
    if (skill.source_path && fs.existsSync(skill.source_path)) {
      this.writeSkillFile(skill.source_path, content, {
        action: "accepted_skill_source_finalized",
        task_id: taskId,
        skill_id: skillId,
        skill_name: skill.name,
        feedback_id: feedbackId,
      });
    }
    const updated = this.repo.upsert("skills", {
      ...skill,
      content,
      version: (skill.version || 1) + 1,
      updated_at: nowIso(),
      algorithm_metadata: {
        ...(skill.algorithm_metadata || {}),
        pending_patch_merged_at: nowIso(),
        accepted_feedback_id: feedbackId,
      },
    });
    if (taskId) this.snapshotTaskSkills(taskId);
    return updated;
  }

  async optimizeCachedSkill({ taskId, skillId, feedbackSummary, enhancementTags, repairState = {} }) {
    const skill = this.repo.get("skills", skillId);
    if (!skill) throw new Error(`Skill not found: ${skillId}`);
    const beforeSummary = summarizeSkillBeforeUpgrade(skill.content || "");
    const llm = await this.generateSkillRepair({ skill, feedbackSummary, enhancementTags, repairState });
    const fallbackPatch = buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState });
    const patch = chooseFeedbackGroundedPatch(llm.data.patch, fallbackPatch, repairState.f_t || feedbackSummary);
    const updatedContent = applySkillPatchContent(skill.content || "", patch);
    const updated = { ...skill, content: updatedContent, version: (skill.version || 1) + 1, origin: "feedback_optimized", updated_at: nowIso() };
    this.repo.upsert("skills", updated);
    this.snapshotTaskSkills(taskId);
    const directTags = inferEnhancementTagsFromFeedback(repairState.f_t || feedbackSummary);
    const nextTags = directTags.length ? directTags : mergeEnhancementTags(llm.data.enhancement_tags || enhancementTags);
    return {
      mode: "skill_optimize",
      skill_id: skillId,
      enhancement_tags: nextTags,
      before_summary: beforeSummary,
      after_summary: summarizeSkillPatch(patch),
      reason: `根据用户反馈进行最小化 skill 修正：${repairState.f_t || feedbackSummary}`,
      patch,
      upgrade_details: buildPatchUpgradeDetails({
        skill,
        patch,
        feedbackSummary,
        enhancementTags: nextTags,
        repairState,
        beforeSummary,
        afterSummary: llm.data.after_summary || summarizeSkillPatch(patch),
        valueGate: repairState.valueGate || null,
      }),
      llm_used: llm.used_llm,
      llm_error: llm.error || null,
      value_gate: repairState.valueGate || null,
    };
  }

  traceToSkillPatch({ taskId, skillId, traceSummary, enhancementTags }) {
    const source = this.repo.get("skills", skillId);
    if (!source) throw new Error(`Skill not found: ${skillId}`);
    const distilledId = newId("taskskill");
    const content = generatedSkillContent(distilledId, `Distilled ${source.name}`, traceSummary, "trace_distilled_skill", "trace_distillation_prompt_v0");
    const skill = createSkill({
      id: distilledId,
      name: `沉淀版：${source.name}`,
      description: "从优秀执行轨迹中沉淀出的任务级技能。",
      tags: [...new Set([...(source.tags || []), "trace", "distilled"])].slice(0, 8),
      scope: "task",
      taskId,
      parentSkillId: skillId,
      origin: "trace_distilled",
      content,
      skillType: "user_task",
      recommendedForUserTasks: true,
      algorithmMetadata: { algorithm: "trace_distillation_prompt_v0", source_execution_trace_summary: traceSummary, enhancement_tags: enhancementTags },
    });
    this.repo.upsert("skills", skill);
    this.snapshotTaskSkills(taskId);
    return {
      mode: "trace_to_skill",
      skill_id: skillId,
      new_skill_id: distilledId,
      enhancement_tags: enhancementTags,
      before_summary: summarizeSkillBeforeUpgrade(source.content || ""),
      after_summary: summarizeSkill(content),
      reason: "用户正向反馈证明本轮 trace 有复用价值，因此沉淀为新技能。",
      upgrade_details: buildTraceSkillDetails({
        name: `沉淀版：${source.name}`,
        content,
        goal: source.description || source.name,
        traceSummary,
        feedbackSummary: "用户正向反馈",
        accepted: true,
        valueGate: null,
      }),
    };
  }

  promoteSkillToSeed({ skillId, taskId, subtaskId, feedbackId, valueGate, threshold }) {
    const source = this.repo.get("skills", skillId);
    if (!source) return null;
    if (!isRecommendableUserTaskSkill(source)) {
      return {
        promoted: false,
        reason: "该 skill 属于后端系统算法或不可推荐 skill，不会晋升到用户任务种子库。",
        source_skill_id: skillId,
        value_gate: valueGate,
      };
    }
    const existingByFeedback = this.repo.list("skills").find((skill) => (
      skill.scope === "global_seed"
      && skill.algorithm_metadata?.source_feedback_id === feedbackId
    ));
    if (existingByFeedback) {
      return {
        promoted: false,
        reason: "该反馈对应的 seed skill 已存在。",
        seed_skill_id: existingByFeedback.id,
        seed_skill_name: existingByFeedback.name,
        source_skill_id: skillId,
        value_gate: valueGate,
      };
    }

    const targetSeed = this.findSeedForPromotion(source);
    if (targetSeed) {
      const sourceContent = finalizeAcceptedSkillContent(source.content || generatedSkillContent(targetSeed.id, targetSeed.name, source.description || targetSeed.name, "seed_skill_update", "accept_value_gate_promotion_v1"));
      const content = ensureSeedSkillMetadata(
        ensureSkillIdentity(
          localizeSkillContent(sourceContent),
          targetSeed.id,
          targetSeed.name,
        ),
      );
      if (targetSeed.source_path) {
        this.writeSkillFile(targetSeed.source_path, content, {
          action: "seed_skill_updated_from_accepted_task_skill",
          task_id: taskId,
          subtask_id: subtaskId,
          source_skill_id: skillId,
          seed_skill_id: targetSeed.id,
          seed_skill_name: targetSeed.name,
          feedback_id: feedbackId,
          value_gate: valueGate,
        });
      }
      const updatedSeed = this.repo.upsert("skills", {
        ...targetSeed,
        description: source.description || targetSeed.description || summarizeSkill(content),
        tags: mergeSeedTags(targetSeed.tags || [], source.tags || []),
        version: (targetSeed.version || 1) + 1,
        content,
        origin: targetSeed.origin || "seed",
        updated_at: nowIso(),
        algorithm_metadata: {
          ...(targetSeed.algorithm_metadata || {}),
          algorithm: "accept_value_gate_seed_update_v1",
          source_task_skill_id: skillId,
          source_task_id: taskId,
          source_subtask_id: subtaskId,
          source_feedback_id: feedbackId,
          value_gate: valueGate,
          promotion_threshold: threshold,
          updated_seed_at: nowIso(),
        },
      });
      if (source.id !== updatedSeed.id) {
        this.repo.upsert("skills", {
          ...source,
          content: finalizeAcceptedSkillContent(source.content || ""),
          updated_at: nowIso(),
          algorithm_metadata: {
            ...(source.algorithm_metadata || {}),
            pending_patch_merged_at: nowIso(),
            accepted_feedback_id: feedbackId,
          },
        });
        this.snapshotTaskSkills(taskId);
      }
      return {
        promoted: true,
        updated_existing_seed: true,
        seed_skill_id: updatedSeed.id,
        seed_skill_name: updatedSeed.name,
        seed_skill_path: updatedSeed.source_path,
        source_skill_id: skillId,
        value_gate: valueGate,
        reason: `用户 Accept 且 V=${valueGate.V} > δ=${threshold}，已回写原始 seed skill，不再新建同类 seed。`,
      };
    }

    const seedId = newId("seedskill");
    const seedName = source.name || "轨迹沉淀技能";
    const sourceContent = finalizeAcceptedSkillContent(source.content || generatedSkillContent(seedId, seedName, source.description || seedName, "new_seed_skill", "accept_value_gate_new_seed_v1"));
    const content = ensureSeedSkillMetadata(
      ensureSkillIdentity(localizeSkillContent(sourceContent), seedId, seedName),
    );
    const fileName = `${seedId}_${safeFileName(seedName)}.SKILL.md`;
    const sourcePath = path.join(this.skillsDir, fileName);
    fs.mkdirSync(this.skillsDir, { recursive: true });
    this.writeSkillFile(sourcePath, content, {
      action: "seed_skill_created_from_accepted_task_skill",
      task_id: taskId,
      subtask_id: subtaskId,
      source_skill_id: skillId,
      seed_skill_id: seedId,
      seed_skill_name: seedName,
      feedback_id: feedbackId,
      value_gate: valueGate,
    });
    const seed = createSkill({
      id: seedId,
      name: seedName,
      description: source.description || summarizeSkill(content),
      tags: [...new Set([...(source.tags || []), "promoted", "accepted"])].slice(0, 8),
      version: 1,
      scope: "global_seed",
      taskId: null,
      subtaskId: null,
      parentSkillId: skillId,
      origin: "created_from_no_skill_trace",
      sourcePath,
      content,
      skillType: "user_task",
      recommendedForUserTasks: true,
      activationCondition: source.activation_condition || "",
      location: sourcePath,
      algorithmMetadata: {
        algorithm: "accept_value_gate_new_seed_v1",
        source_task_skill_id: skillId,
        source_task_id: taskId,
        source_subtask_id: subtaskId,
        source_feedback_id: feedbackId,
        value_gate: valueGate,
        promotion_threshold: threshold,
        promoted_at: nowIso(),
      },
    });
    this.repo.upsert("skills", seed);
    if (source.id !== seed.id) {
      this.repo.upsert("skills", {
        ...source,
        content: finalizeAcceptedSkillContent(source.content || ""),
        updated_at: nowIso(),
        algorithm_metadata: {
          ...(source.algorithm_metadata || {}),
          pending_patch_merged_at: nowIso(),
          accepted_feedback_id: feedbackId,
        },
      });
      this.snapshotTaskSkills(taskId);
    }
    return {
      promoted: true,
      seed_skill_id: seed.id,
      seed_skill_name: seed.name,
      seed_skill_path: sourcePath,
      source_skill_id: skillId,
      value_gate: valueGate,
      reason: `用户 Accept 且 V=${valueGate.V} > δ=${threshold}，已晋升为长期 seed skill。`,
    };
  }

  findSeedForPromotion(source) {
    if (source.parent_skill_id) {
      const parent = this.repo.get("skills", source.parent_skill_id);
      if (parent?.scope === "global_seed" && parent.source_path && fs.existsSync(parent.source_path)) return parent;
    }
    const family = skillFamilyKey(source);
    return this.repo.list("skills").find((skill) => (
      skill.scope === "global_seed"
      && skill.id !== NO_SKILL_ID
      && skillFamilyKey(skill) === family
      && skill.source_path
      && fs.existsSync(skill.source_path)
    )) || null;
  }

  async generateSkillRepair({ skill, feedbackSummary, enhancementTags, repairState }) {
    return this.llmAdapter?.generateJson({
      purpose: "skill_repair",
      system: optimizeSkillPrompt,
      input: {
        skill: {
          id: skill.id,
          name: skill.name,
          description: skill.description,
          tags: skill.tags,
          activation_condition: skill.activation_condition,
          content: skill.content,
        },
        feedback_summary: feedbackSummary,
        enhancement_tags: enhancementTags,
        repair_state: repairState,
      },
      fallback: () => ({
        patch: buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState }),
        reason: `根据用户反馈修复 skill：${repairState.f_t || feedbackSummary}`,
        enhancement_tags: mergeEnhancementTags(inferEnhancementTagsFromFeedback(repairState.f_t || feedbackSummary), enhancementTags),
        after_summary: summarizeSkillPatch(buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState })),
      }),
    }) || {
      used_llm: false,
      provider: "local",
      data: {
        patch: buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState }),
        reason: `根据用户反馈修复 skill：${repairState.f_t || feedbackSummary}`,
        enhancement_tags: mergeEnhancementTags(inferEnhancementTagsFromFeedback(repairState.f_t || feedbackSummary), enhancementTags),
        after_summary: summarizeSkillPatch(buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState })),
      },
    };
  }

  async generateSkillFromTrace({ goal, traceSummary, output, feedbackSummary, accepted, valueGate, enhancementTags }) {
    return this.llmAdapter?.generateJson({
      purpose: "trace_to_skill",
      system: traceToSkillPrompt,
      input: {
        goal,
        trace_summary: traceSummary,
        output,
        feedback_summary: feedbackSummary,
        accepted,
        value_gate: valueGate,
        enhancement_tags: enhancementTags,
      },
      fallback: () => ({
        name: accepted ? `轨迹沉淀技能：${goal.slice(0, 28)}` : `修复草稿技能：${goal.slice(0, 24)}`,
        tags: inferTags(goal),
        content: "",
        reason: accepted ? "已接受的 trace 在本地沉淀为技能。" : "未通过的 trace 在本地转换为修复草稿。",
        enhancement_tags: enhancementTags,
      }),
    }) || {
      used_llm: false,
      provider: "local",
      data: {
        name: accepted ? `轨迹沉淀技能：${goal.slice(0, 28)}` : `修复草稿技能：${goal.slice(0, 24)}`,
        tags: inferTags(goal),
        content: "",
        reason: accepted ? "已接受的 trace 在本地沉淀为技能。" : "未通过的 trace 在本地转换为修复草稿。",
        enhancement_tags: enhancementTags,
      },
    };
  }
}

function firstPurpose(content) {
  const lines = content.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## Purpose") || line.startsWith("## 用途"));
  if (start < 0) return "";
  return lines.slice(start + 1).filter((line) => line.trim() && !line.startsWith("## ")).slice(0, 3).join(" ");
}

function parseBoolean(value, fallback) {
  if (value == null || value === "") return fallback;
  return !["false", "0", "no"].includes(String(value).trim().toLowerCase());
}

function localizeSkillRecord(skill) {
  const name = localizeSkillName(skill.name);
  const description = localizeSkillDescription(skill.description);
  const content = localizeSkillContent(skill.content || "");
  if (name === skill.name && description === skill.description && content === (skill.content || "")) return skill;
  return {
    ...skill,
    name,
    description,
    content,
    updated_at: nowIso(),
  };
}

function localizeSkillName(name = "") {
  const map = {
    "Goal Analysis": "目标分析",
    "Structured Output": "结构化输出",
    "Code Implementation": "代码实现",
    "Review And Repair": "复核修复",
    "Local Recommendation": "本地推荐",
    "No matched skill": "无匹配技能",
  };
  if (map[name]) return map[name];
  return String(name)
    .replace(/^Task Skill:/, "任务技能：")
    .replace(/^Trace Skill:/, "轨迹沉淀技能：")
    .replace(/^Draft Repair Skill:/, "修复草稿技能：")
    .replace(/^Distilled /, "沉淀版：");
}

function localizeSkillDescription(description = "") {
  const map = {
    "Skill distilled from an accepted no-skill execution trace.": "从用户接受的无技能执行轨迹中沉淀出的技能。",
    "Draft skill generated from a failed no-skill execution and user feedback.": "从失败的无技能执行轨迹和用户反馈中生成的修复草稿技能。",
    "Task-scoped skill distilled from a good execution trace.": "从优秀执行轨迹中沉淀出的任务级技能。",
  };
  return map[description] || description;
}

function localizeSkillContent(content) {
  return String(content || "")
    .replaceAll("# Goal Analysis Skill", "# 目标分析技能")
    .replaceAll("# Structured Output Skill", "# 结构化输出技能")
    .replaceAll("# Code Implementation Skill", "# 代码实现技能")
    .replaceAll("# Review And Repair Skill", "# 复核修复技能")
    .replaceAll("# Local Recommendation Skill", "# 本地推荐技能")
    .replaceAll("name: Goal Analysis", "name: 目标分析")
    .replaceAll("name: Structured Output", "name: 结构化输出")
    .replaceAll("name: Code Implementation", "name: 代码实现")
    .replaceAll("name: Review And Repair", "name: 复核修复")
    .replaceAll("name: Local Recommendation", "name: 本地推荐")
    .replaceAll("## Purpose", "## 用途")
    .replaceAll("## Output Contract", "## 输出要求")
    .replaceAll("Generate simple, user-facing local activity recommendations based on city, date, occasion, travel style, and practical constraints.", "根据城市、日期、场景、出行风格和实际约束，生成用户可直接使用的本地活动推荐。")
    .replaceAll("Generate concise, structured, user-facing output with clear sections and practical next steps.", "生成简洁、清晰、面向用户的结构化结果，包含明确分段和可执行下一步。")
    .replaceAll("Implement a scoped software change with clear module boundaries, data flow, and verification notes.", "在清晰模块边界内完成代码修改，并说明数据流、运行行为和验证结果。")
    .replaceAll("- Short answer", "- 简短结论")
    .replaceAll("- 2-4 recommended routes or places", "- 2-4 个推荐路线或地点")
    .replaceAll("- Why each option fits", "- 每个选项为什么适合")
    .replaceAll("- Simple schedule or decision tip", "- 简单时间安排或决策建议")
    .replaceAll("- Practical notes and assumptions", "- 实用提醒和必要假设")
    .replaceAll("- Summary", "- 摘要")
    .replaceAll("- Key points", "- 关键点")
    .replaceAll("- Decision or result", "- 结论或结果")
    .replaceAll("- Follow-up needs", "- 后续需要补充的信息");
}

function inferSkillType(tags = []) {
  const tagSet = new Set(tags);
  if (intersects(tagSet, ["planning", "clarification", "review", "repair", "validation"])) return "system_algorithm";
  return "user_task";
}

function isRecommendableUserTaskSkill(skill) {
  if (skill.recommended_for_user_tasks === false) return false;
  if (skill.skill_type === "system_algorithm") return false;
  const tagSet = new Set(skill.tags || []);
  if (intersects(tagSet, ["planning", "clarification"]) && !intersects(tagSet, ["travel", "local", "code", "output", "recommendation", "presentation", "ppt"])) return false;
  if (intersects(tagSet, ["review", "repair", "validation"]) && !intersects(tagSet, ["code", "output"])) return false;
  return true;
}

function isSeedRelevantToTask(question, skill) {
  const tags = new Set((skill.tags || []).map((tag) => String(tag).toLowerCase()));
  if (!String(question || "").trim()) return true;
  if (intersects(tags, ["structure", "summary", "output"])) return true;
  if (isPresentationGoal(question)) return intersects(tags, ["presentation", "ppt"]);
  if (isLocalRecommendationGoal(question)) return intersects(tags, ["travel", "local", "recommendation", "itinerary"]);
  if (hasAny(question, ["实现", "开发", "代码", "接口", "后端", "前端", "小程序", "unity"])) {
    return intersects(tags, ["code", "backend", "frontend", "api", "implementation"]);
  }
  return scoreSkill(question, skill) >= SIMILARITY_THRESHOLD;
}

function skillFamilyKey(skill) {
  const tags = new Set((skill.tags || []).map((tag) => String(tag).toLowerCase()));
  if (intersects(tags, ["presentation", "ppt"])) {
    if (intersects(tags, ["brief", "requirement", "audience", "style"])) return "ppt:brief";
    if (intersects(tags, ["outline", "storyline", "slide_title"])) return "ppt:outline";
    if (intersects(tags, ["slide_content", "speaker_notes", "visual", "chart"])) return "ppt:content";
    if (intersects(tags, ["review_delivery", "final_check"])) return "ppt:review_delivery";
    if (intersects(tags, ["pptx", "artifact", "export"])) return "ppt:artifact_export";
    return "ppt:general";
  }
  if (intersects(tags, ["travel", "local", "itinerary", "recommendation"])) return "local_recommendation";
  if (intersects(tags, ["code", "backend", "frontend", "api", "implementation"])) return "code_implementation";
  if (intersects(tags, ["structure", "summary", "output"])) return "structured_output";
  if (intersects(tags, ["review", "repair", "validation"])) return "review_repair";
  if (intersects(tags, ["goal", "planning", "requirement"])) return "goal_analysis";
  return `${normalizedSkillName(skill.name)}:${[...tags].sort().slice(0, 5).join(",")}`;
}

function scoreSkill(goal, skill) {
  const haystack = `${skill.name} ${skill.description} ${(skill.tags || []).join(" ")} ${skill.content || ""}`.toLowerCase();
  const tokens = [...goal.toLowerCase().matchAll(/[a-z0-9_]+|[\u4e00-\u9fff]{2,}/g)].map((match) => match[0]);
  const queryTags = new Set(inferTags(goal));
  const skillTags = new Set(skill.tags || []);
  let score = tokens.reduce((sum, token) => sum + (haystack.includes(token) ? 3 : 0), 0);
  score += [...queryTags].filter((tag) => skillTags.has(tag)).length * 6;
  if (isLocalRecommendationGoal(goal) && intersects(skillTags, ["travel", "local", "shanghai", "recommendation", "itinerary"])) score += 16;
  if (isDirectUserAnswerGoal(goal) && intersects(skillTags, ["output", "summary", "recommendation"])) score += 5;
  if (hasAny(goal, ["理解", "目标", "约束", "需求", "确认"]) && intersects(skillTags, ["goal", "planning", "requirement"])) score += 8;
  if (hasAny(goal, ["规划", "方案", "拆解"]) && intersects(skillTags, ["planning", "goal"])) score += 4;
  if (hasAny(goal, ["实现", "开发", "代码", "接口", "后端", "前端", "小程序", "unity"]) && intersects(skillTags, ["code", "backend", "frontend", "api", "implementation"])) score += 5;
  if (hasAny(goal, ["反馈", "修正", "评价", "错误", "复核"]) && intersects(skillTags, ["repair", "review", "feedback", "validation"])) score += 5;
  if (hasAny(goal, ["结构", "总结", "展示", "输出", "页面"]) && intersects(skillTags, ["structure", "summary", "output"])) score += 4;
  if (isScheduleGoal(goal) && intersects(skillTags, ["schedule", "time", "planning"])) score += 18;
  if (hasAny(goal, ["运动", "锻炼", "健身"]) && intersects(skillTags, ["exercise", "schedule", "time"])) score += 8;
  if (isPresentationGoal(goal) && intersects(skillTags, ["presentation", "ppt"])) score += 8;
  if (hasAny(goal, ["主题", "受众", "页数", "风格", "交付格式", "明确 ppt"]) && intersects(skillTags, ["brief", "requirement", "audience", "style"])) score += 18;
  if (hasAny(goal, ["大纲", "页标题", "核心信息", "叙事", "结构"]) && intersects(skillTags, ["outline", "storyline", "slide_title"])) score += 18;
  if (hasAny(goal, ["每页正文", "图表", "配图", "演讲备注", "页面内容"]) && intersects(skillTags, ["slide_content", "speaker_notes", "visual", "chart"])) score += 18;
  if (hasAny(goal, ["pptx", "文件", "artifact", "下载", "保存为可下载", "生成文件"]) && intersects(skillTags, ["pptx", "artifact", "export", "download"])) score += 18;
  if (hasAny(goal, ["复核", "符合原始目标", "返回查看", "下载入口"]) && intersects(skillTags, ["review_delivery", "final_check", "artifact"])) score += 18;
  if (isPresentationGoal(goal) && !intersects(skillTags, ["presentation", "ppt"])) score = Math.min(score, 4);
  return score;
}

function dedupeRankedSkills(ranked) {
  const seen = new Set();
  const result = [];
  for (const item of ranked) {
    const key = skillFamilyKey(item[1]);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function nextCandidateSkillIdsForBootstrap(candidateSkillIds = [], skillId) {
  return [skillId, ...candidateSkillIds.filter((id) => id !== skillId && id !== NO_SKILL_ID), NO_SKILL_ID];
}

function normalizedSkillName(name = "") {
  return String(name).replace(/（进化版）/g, "").replace(/\s+/g, "").toLowerCase();
}

function hasAny(text, keywords) {
  return keywords.some((keyword) => text.toLowerCase().includes(keyword.toLowerCase()));
}

function intersects(set, values) {
  return values.some((value) => set.has(value));
}

function inferTags(goal) {
  const pairs = [
    ["目标", "goal"],
    ["需求", "requirement"],
    ["规划", "planning"],
    ["后端", "backend"],
    ["前端", "frontend"],
    ["小程序", "miniprogram"],
    ["unity", "unity"],
    ["反馈", "feedback"],
    ["执行", "execution"],
    ["数据", "data"],
    ["结构", "structure"],
    ["日程", "schedule"],
    ["日程表", "schedule"],
    ["时间表", "schedule"],
    ["计划表", "schedule"],
    ["明天", "date"],
    ["上午", "time"],
    ["下午", "time"],
    ["晚上", "time"],
    ["九点", "time"],
    ["9点", "time"],
    ["运动", "exercise"],
    ["锻炼", "exercise"],
    ["健身", "exercise"],
    ["推荐", "recommendation"],
    ["去哪玩", "travel"],
    ["怎么玩", "travel"],
    ["路线", "itinerary"],
    ["攻略", "itinerary"],
    ["上海", "shanghai"],
    ["5.20", "date"],
    ["520", "date"],
    ["约会", "date"],
    ["简单", "leisure"],
    ["玩", "leisure"],
    ["PPT", "ppt"],
    ["ppt", "ppt"],
    ["pptx", "pptx"],
    ["演示文稿", "presentation"],
    ["幻灯", "presentation"],
    ["汇报", "presentation"],
    ["大纲", "outline"],
    ["页标题", "slide_title"],
    ["演讲备注", "speaker_notes"],
    ["图表", "chart"],
    ["配图", "visual"],
    ["下载", "download"],
    ["Artifact", "artifact"],
    ["artifact", "artifact"],
  ];
  const tags = pairs.filter(([keyword]) => goal.toLowerCase().includes(keyword.toLowerCase())).map(([, tag]) => tag);
  return [...new Set(tags.length ? tags : ["task", "generated", "skill"])].slice(0, 8);
}

function isPresentationGoal(goal) {
  return hasAny(goal, ["ppt", "pptx", "presentation", "slides", "deck", "幻灯", "演示文稿", "汇报"]);
}

function isScheduleGoal(goal) {
  return hasAny(goal, ["日程", "日程表", "时间表", "计划表", "明天安排", "一天安排", "每日安排", "schedule"]);
}

function isLocalRecommendationGoal(goal) {
  const lowered = goal.toLowerCase();
  const hasPlace = ["上海", "shanghai"].some((keyword) => lowered.includes(keyword));
  const hasRecommendation = ["去哪玩", "怎么玩", "推荐", "路线", "攻略", "玩"].some((keyword) => lowered.includes(keyword));
  return hasPlace && hasRecommendation;
}

function isDirectUserAnswerGoal(goal) {
  const lowered = goal.toLowerCase();
  return ["生成用户可直接使用的答案", "帮我写", "推荐", "去哪玩", "文案", "answer", "recommend"].some((keyword) => lowered.includes(keyword));
}

function generatedSkillContent(skillId, name, goal, mode, algorithm) {
  return `# ${name}\n\nid: ${skillId}\nname: ${name}\ntags: ${inferTags(goal).join(", ")}\nskill_type: user_task\nrecommended_for_user_tasks: true\n\n## 用途\n\n支持这个任务级目标：${goal}\n\n## 算法元数据\n\n- 模式：${mode}\n- 算法：${algorithm}\n\n## 输出要求\n\n- 理解当前子任务目标\n- 选择与任务直接相关的行动\n- 产出用户可直接使用的结果\n- 保留可用于后续技能进化的 trace 和反馈信号\n`;
}

function generatedBootstrapSkillContent(skillId, goal, traceSummary, output) {
  const tags = inferTags(goal);
  const rules = [
    "先严格复述用户要完成的真实任务，再生成用户可直接使用的结果。",
    "如果用户任务是日程表、计划表或时间安排，必须按时间顺序输出，并保留可被反馈修正的时间约束。",
    "如果用户后续反馈了开始时间、结束时间、运动/休息/工作等偏好，下一轮必须优先把这些偏好写进日程安排。",
  ];
  return `# 草稿技能：${goal.slice(0, 24)}\n\nid: ${skillId}\nname: 草稿技能：${goal.slice(0, 24)}\ntags: ${tags.join(", ")}, bootstrap, draft\nskill_type: user_task\nrecommended_for_user_tasks: true\nactivation_condition: 当用户任务与「${goal}」相似，且没有更成熟 skill 时使用。\nlocation: cache/generated/${skillId}.SKILL.md\n\n## 用途\n\n无匹配技能第一次执行后生成的任务级草稿 skill，用来承接后续用户反馈并避免继续空 skill 重跑。\n\n## 输出要求\n\n- 输出必须直接回答用户原始任务。\n- 优先生成可执行、可修改的结构化结果。\n- 不把 trace 或系统日志当作用户答案。\n\n## 执行规则\n\n${rules.map((rule) => `- ${rule}`).join("\n")}\n\n## 初始 Trace 依据\n\n- 子任务目标：${goal}\n- 执行轨迹摘要：${String(traceSummary || "无").slice(0, 600)}\n- 首轮输出摘要：${String(output || "无").slice(0, 600)}\n`;
}

function ensureSkillIdentity(content, skillId, name) {
  let next = String(content || "").trim();
  if (!next.startsWith("#")) next = `# ${name}\n\n${next}`;
  if (!/^id:\s*/m.test(next)) next = next.replace(/^# .+$/m, (title) => `${title}\n\nid: ${skillId}`);
  else next = next.replace(/^id:\s*.+$/m, `id: ${skillId}`);
  if (!/^name:\s*/m.test(next)) next = next.replace(/^id:\s*.+$/m, (line) => `${line}\nname: ${name}`);
  else next = next.replace(/^name:\s*.+$/m, `name: ${name}`);
  return `${next}\n`;
}

function ensureSeedSkillMetadata(content) {
  let next = String(content || "").trim();
  if (!/^skill_type:\s*/m.test(next)) next = next.replace(/^name:\s*.+$/m, (line) => `${line}\nskill_type: user_task`);
  if (!/^recommended_for_user_tasks:\s*/m.test(next)) {
    next = next.replace(/^skill_type:\s*.+$/m, (line) => `${line}\nrecommended_for_user_tasks: true`);
  }
  if (!/^location:\s*/m.test(next)) next = next.replace(/^recommended_for_user_tasks:\s*.+$/m, (line) => `${line}\nlocation: promoted_seed_skill`);
  return `${next}\n`;
}

function safeFileName(value) {
  return String(value || "skill")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48) || "skill";
}

function mergeSeedTags(seedTags = [], sourceTags = []) {
  return [...new Set([...seedTags, ...sourceTags].filter((tag) => !["promoted", "accepted", "trace", "distilled"].includes(tag)))].slice(0, 10);
}

function applySkillPatchContent(content, patch) {
  const existingPatch = extractGeneratedPatchBlock(content);
  const base = stripGeneratedPatchSections(content);
  const pendingPatch = existingPatch ? mergePendingPatches(existingPatch, patch) : String(patch || "").trim();
  return `${base.trim()}\n\n<!-- OPENCLAW_PATCH_START -->\n${pendingPatch}\n<!-- OPENCLAW_PATCH_END -->\n`;
}

function finalizeAcceptedSkillContent(content) {
  const patch = extractGeneratedPatchBlock(content);
  const base = stripGeneratedPatchSections(content);
  if (!patch) return `${base.trim()}\n`;
  const rules = pendingPatchRulesForExecution(patch);
  return mergeRulesIntoExecutionSection(base, rules);
}

function extractGeneratedPatchBlock(content) {
  const match = String(content || "").match(/<!-- OPENCLAW_PATCH_START -->([\s\S]*?)<!-- OPENCLAW_PATCH_END -->/);
  return match?.[1]?.trim() || "";
}

function stripGeneratedPatchSections(content) {
  let next = String(content || "").replace(/\n*<!-- OPENCLAW_PATCH_START -->[\s\S]*?<!-- OPENCLAW_PATCH_END -->\n*/g, "\n");
  const legacyPatchIndex = next.indexOf("\n## 反馈优化补丁");
  if (legacyPatchIndex >= 0) next = next.slice(0, legacyPatchIndex);
  return next.trim();
}

const PATCH_EXECUTION_RULE_SECTIONS = ["## 新增执行规则", "## Added Execution Rules"];
const PATCH_OUTPUT_REQUIREMENT_SECTIONS = ["## 输出要求增强", "## Output Requirement Enhancements"];

function pendingPatchRulesForExecution(patch) {
  return [
    ...extractSection(patch, PATCH_EXECUTION_RULE_SECTIONS),
    ...extractSection(patch, PATCH_OUTPUT_REQUIREMENT_SECTIONS),
  ].map(normalizeRule).filter(Boolean);
}

function mergePendingPatches(existingPatch, incomingPatch) {
  const feedbackItems = uniqueStrings([
    ...extractPendingFeedbackItems(existingPatch),
    ...extractPendingFeedbackItems(incomingPatch),
  ]);
  const rules = uniqueStrings([
    ...extractSection(existingPatch, PATCH_EXECUTION_RULE_SECTIONS).map(normalizeRule),
    ...extractSection(incomingPatch, PATCH_EXECUTION_RULE_SECTIONS).map(normalizeRule),
  ]);
  const outputRequirements = uniqueStrings([
    ...extractSection(existingPatch, PATCH_OUTPUT_REQUIREMENT_SECTIONS).map(normalizeRule),
    ...extractSection(incomingPatch, PATCH_OUTPUT_REQUIREMENT_SECTIONS).map(normalizeRule),
  ]);
  const tags = uniqueStrings([
    ...extractPatchTags(existingPatch),
    ...extractPatchTags(incomingPatch),
  ]).slice(0, 5);
  const classification = extractPatchField(incomingPatch, "反馈分类") || extractPatchField(existingPatch, "反馈分类") || "pending_feedback";
  const latestFeedback = feedbackItems[feedbackItems.length - 1] || extractPatchField(incomingPatch, "触发反馈") || "用户反馈待验证";
  const tagLine = tags.length ? `- 增强标签：${tags.join("、")}\n` : "";
  const feedbackSection = feedbackItems.length
    ? `\n## 待验证用户反馈\n\n${feedbackItems.map((item) => `- ${item}`).join("\n")}\n`
    : "";
  return `## 反馈优化补丁\n\n- 更新时间：${nowIso()}\n- 触发反馈：${latestFeedback}\n- 反馈分类：${classification}\n${tagLine}${feedbackSection}\n## 新增执行规则\n\n${rules.map((rule) => `- ${rule}`).join("\n")}\n\n## 输出要求增强\n\n${outputRequirements.map((rule) => `- ${rule}`).join("\n")}`.trim();
}

function extractPendingFeedbackItems(patch) {
  const items = [...extractSection(patch, ["## 待验证用户反馈"])];
  const direct = extractPatchField(patch, "触发反馈");
  if (direct) items.push(direct);
  return uniqueStrings(items.map(normalizeRule).filter(Boolean));
}

function extractPatchTags(patch) {
  const value = extractPatchField(patch, "增强标签");
  if (!value) return [];
  return value.split(/[、,，]/).map((item) => item.trim()).filter(Boolean);
}

function extractPatchField(patch, field) {
  const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(patch || "").match(new RegExp(`^- ${escaped}：(.+)$`, "m"));
  return match?.[1]?.trim() || "";
}

function uniqueStrings(values = []) {
  return [...new Set(values.map(normalizeRule).filter(Boolean))];
}

function mergeRulesIntoExecutionSection(content, rules = []) {
  const additions = [...new Set(rules.map(normalizeRule).filter(Boolean))];
  if (!additions.length) return `${String(content || "").trim()}\n`;
  const lines = String(content || "").trim().split("\n");
  const headingIndex = lines.findIndex((line) => ["## 执行规则", "## Execution Rules"].includes(line.trim()));
  if (headingIndex < 0) {
    const insertAt = lines.findIndex((line) => line.trim() === "## 进化记录");
    const section = ["## 执行规则", "", ...additions.map((rule) => `- ${rule}`), ""];
    const targetIndex = insertAt >= 0 ? insertAt : lines.length;
    return [
      ...lines.slice(0, targetIndex),
      ...(targetIndex > 0 && lines[targetIndex - 1]?.trim() ? [""] : []),
      ...section,
      ...lines.slice(targetIndex),
    ].join("\n").trim() + "\n";
  }
  let nextHeadingIndex = lines.findIndex((line, index) => index > headingIndex && line.trim().startsWith("## "));
  if (nextHeadingIndex < 0) nextHeadingIndex = lines.length;
  const sectionLines = lines.slice(headingIndex + 1, nextHeadingIndex);
  const existing = new Set(sectionLines.map(normalizeRule).filter(Boolean));
  const toAdd = additions.filter((rule) => !existing.has(rule));
  if (!toAdd.length) return `${lines.join("\n").trim()}\n`;
  const mergedSection = [...sectionLines];
  while (mergedSection.length && !mergedSection[mergedSection.length - 1].trim()) mergedSection.pop();
  if (mergedSection.length) mergedSection.push("");
  mergedSection.push(...toAdd.map((rule) => `- ${rule}`), "");
  return [
    ...lines.slice(0, headingIndex + 1),
    ...mergedSection,
    ...lines.slice(nextHeadingIndex),
  ].join("\n").trim() + "\n";
}

function summarizeSkill(content) {
  return content.split("\n").map((line) => line.trim()).filter(Boolean).filter((line) => !isMetadataLine(line)).slice(0, 6).join(" ").slice(0, 420);
}

function summarizeSkillBeforeUpgrade(content) {
  const purpose = extractSection(content, ["## 用途", "## Purpose"]).slice(0, 2).join(" ");
  const contract = extractSection(content, ["## 输出要求", "## Output Contract"]).slice(0, 6).join("；");
  const base = [purpose && `原用途：${purpose}`, contract && `原输出要求：${contract}`].filter(Boolean).join("\n");
  return base || summarizeSkill(content);
}

function summarizeSkillPatch(patch) {
  const rules = [
    ...extractSection(patch, PATCH_EXECUTION_RULE_SECTIONS).slice(0, 8),
    ...extractSection(patch, PATCH_OUTPUT_REQUIREMENT_SECTIONS).slice(0, 4),
  ].join("；");
  return rules || summarizeSkill(patch);
}

function buildPatchUpgradeDetails({ skill, patch, feedbackSummary, enhancementTags, repairState = {}, beforeSummary, afterSummary, valueGate }) {
  const addedRules = extractSection(patch, PATCH_EXECUTION_RULE_SECTIONS).map(normalizeRule).filter(Boolean);
  const outputRequirements = extractSection(patch, PATCH_OUTPUT_REQUIREMENT_SECTIONS).map(normalizeRule).filter(Boolean);
  const feedbackText = repairState.f_t || feedbackSummary || "用户未提供具体文字反馈。";
  const concreteChanges = [
    ...addedRules.map((rule) => `新增规则：${rule}`),
    ...outputRequirements.map((rule) => `强化输出：${rule}`),
  ].slice(0, 4);
  return {
    summary: concreteChanges.length
      ? `根据反馈「${feedbackText}」，${concreteChanges.join("；")}。`
      : `根据反馈「${feedbackText}」，记录本轮 skill 修正，但没有生成新的长期规则。`,
    upgrade_type: "DEEPEN / 优化旧 skill",
    changed_items: [
      ...addedRules.map((rule, index) => ({
        area: "新增执行规则",
        before: "原 skill 没有这条硬性执行规则。",
        after: rule,
        why: index === 0 ? `来自用户反馈：${feedbackText}` : "同一条反馈拆解出的执行约束。",
      })),
      ...outputRequirements.map((rule) => ({
        area: "输出要求增强",
        before: "原输出契约未明确约束这一点。",
        after: rule,
        why: `用于明确呈现这条用户反馈：${feedbackText}`,
      })),
    ].slice(0, 12),
    added_rules: addedRules,
    output_contract_changes: outputRequirements,
    affected_sections: ["反馈优化补丁", "新增执行规则", "输出要求增强"],
    enhancement_tags: enhancementTags,
    source_feedback_text: feedbackText,
    before: beforeSummary,
    after: afterSummary,
    value_gate: valueGate,
  };
}

function buildTraceSkillDetails({ name, content, goal, traceSummary, feedbackSummary, accepted, valueGate }) {
  const purpose = extractSection(content, ["## 用途", "## Purpose"]).map(normalizeRule).filter(Boolean);
  const outputRequirements = [
    ...extractSection(content, ["## 输出要求", "## Output Contract"]),
    ...extractSection(content, ["## 执行步骤", "## Steps"]),
  ].map(normalizeRule).filter(Boolean).slice(0, 8);
  return {
    summary: accepted
      ? `从被用户接受的 trace 创建新 skill「${name}」。`
      : `从未通过的 trace 创建修复草稿 skill「${name}」。`,
    upgrade_type: accepted ? "CREATE / 创建新 skill" : "DRAFT / 失败 trace 修复草稿",
    changed_items: [
      {
        area: "Skill 来源",
        before: "本子任务没有可用 skill，按 s=∅ 执行。",
        after: `创建任务级 skill：${name}`,
        why: accepted ? "用户接受了本轮结果，说明 trace 具有复用价值。" : "用户未接受结果，需要把失败 trace 转成可修复草稿。",
      },
      {
        area: "适用目标",
        before: "无明确 activation condition。",
        after: goal,
        why: "让下次相似任务可以被推荐系统召回。",
      },
    ],
    added_rules: purpose.length ? purpose : outputRequirements,
    output_contract_changes: outputRequirements,
    affected_sections: ["Skill Identity", "Purpose", "Output Contract", "Algorithm Metadata"],
    enhancement_tags: [],
    source_feedback_text: feedbackSummary,
    trace_basis: traceSummary,
    value_gate: valueGate,
  };
}

function normalizeRule(value) {
  return String(value || "").replace(/^[-*]\s*/, "").trim();
}

function buildSkillRepairPatch({ feedbackSummary, enhancementTags, repairState = {} }) {
  const feedbackText = repairState.f_t || feedbackSummary || "用户未提供具体文字反馈。";
  const goal = repairState.q_t || "";
  const feedbackRules = rulesFromFeedback(feedbackText, goal);
  const needsTimePlan = hasAny(feedbackText, ["时间", "几点", "日程", "行程", "安排", "周密", "详细", "计划", "精确"]);
  const needsKeyPoints = hasAny(feedbackText, ["遗漏", "缺", "关键", "重点", "补充"]);
  const rules = [...feedbackRules];
  if (!rules.length && needsTimePlan) {
    rules.push("如果任务涉及出行、路线、约会、城市游玩或本地推荐，应按用户给出的时间范围安排主计划。");
    rules.push("主计划包含 3-5 个时间块，每个时间块写明：开始/结束时间、地点、行动、预计停留时长、转场方式。");
    rules.push("必须给出一个可直接照做的完整顺序，避免只列地点或泛泛建议。");
  }
  if (needsKeyPoints) {
    rules.push("输出前检查用户反馈中提到的遗漏点，并在结果中显式补齐。");
  }
  if (!rules.length) {
    rules.push(isConcreteFeedbackText(feedbackText)
      ? `只围绕用户反馈“${feedbackText}”进行最小修正，不扩展到反馈没有提到的要求。`
      : "本轮没有可解析的具体反馈文字，不新增泛化执行规则；需要用户补充明确修正点后再更新 skill。");
  }
  const outputRequirements = outputRequirementsFromFeedback(feedbackText, goal);
  const mergedTags = mergeEnhancementTags(inferEnhancementTagsFromFeedback(feedbackText), enhancementTags);
  const tagLine = mergedTags.length ? `- 增强标签：${mergedTags.join("、")}\n` : "";
  return `\n\n## 反馈优化补丁\n\n- 更新时间：${nowIso()}\n- 触发反馈：${feedbackText}\n- 反馈分类：${feedbackSummary}\n${tagLine}\n## 新增执行规则\n\n${rules.map((rule) => `- ${rule}`).join("\n")}\n\n## 输出要求增强\n\n${outputRequirements.map((rule) => `- ${rule}`).join("\n")}\n`;
}

export function inferEnhancementTagsFromFeedback(text) {
  const tags = [];
  if (hasMorningToAfternoonConstraint(text)) tags.push("时间边界对齐增强：将行程限定为上午开始、下午结束");
  if (hasAny(text, ["时间", "几点", "日程", "行程", "安排"])) tags.push("时间安排精确度增强：要求输出精确到时间段和转场安排");
  if (hasNineOClockStartConstraint(text)) tags.push("开始时间约束增强：日程不得早于 09:00 开始");
  if (hasAny(text, ["运动", "锻炼", "健身"])) tags.push("运动时间增强：在日程中加入明确运动时段");
  if (hasBusinessDistrictConstraint(text)) tags.push("商圈位置约束增强：优先推荐商圈附近的地点和路线");
  if (hasAny(text, ["详细", "周密", "计划", "完整"])) tags.push("计划周密度增强：要求给出更完整、可直接执行的计划");
  if (hasAny(text, ["多加", "更多", "多一点", "增加推荐", "多几个", "几个推荐"])) tags.push("候选数量增强：按反馈增加推荐选项数量");
  if (hasAny(text, ["遗漏", "缺", "关键", "重点", "补充"])) tags.push("关键点覆盖增强：补齐用户指出或任务隐含的重点");
  if (hasAny(text, ["格式", "结构", "条理"])) tags.push("输出结构增强：用更清楚的层级和格式组织结果");
  return tags;
}

function rulesFromFeedback(feedbackText, goal = "") {
  const text = String(feedbackText || "");
  const rules = [];
  const hasExplicitTimeBoundary = hasMorningToAfternoonConstraint(text);
  if (hasMorningToAfternoonConstraint(text)) {
    rules.push("如果用户要求“从上午开始，到下午结束”，主计划必须从上午开始，并在下午结束；不要默认延伸到晚上或夜景行程。");
    rules.push("时间块应覆盖上午到下午的连续安排，例如上午出发/游玩、中午用餐、下午继续游玩或收尾。");
    rules.push("如果推荐地点通常更适合晚上，应标注为可选项，不能作为主计划的默认结束环节。");
  } else if (hasNineOClockStartConstraint(text)) {
    rules.push("如果用户要求九点以后开始，日程表第一项不得早于 09:00，并明确写出 09:00 或更晚的开始时间。");
  } else if (hasAny(text, ["上午", "早上"])) {
    rules.push("如果用户指定上午或早上，主计划必须从上午/早上开始，并给出明确开始时间。");
  } else if (hasAny(text, ["下午"])) {
    rules.push("如果用户指定下午，主计划必须覆盖下午时间段，并给出明确结束时间或收尾安排。");
  }
  if (hasAny(text, ["运动", "锻炼", "健身"])) {
    rules.push("如果用户要求增加运动时间，日程中必须加入一个明确运动时段，写清开始/结束时间、运动类型和强度建议。");
  }
  if (!hasExplicitTimeBoundary && hasAny(text, ["不要太晚", "别太晚", "不想晚上", "下午结束", "下午收尾"])) {
    rules.push("避免把主计划安排到晚上；如果给夜间方案，只能作为备选。");
  }
  if (hasAny(text, ["多加", "更多", "多一点", "增加推荐", "多几个", "几个推荐"])) {
    rules.push("如果用户要求增加推荐数量，应增加候选选项数量；不要把反馈改写成时间计划、天气备选或票价提醒。");
  }
  if (hasAny(text, ["简单", "轻松", "别太累", "不要太累"])) {
    rules.push("行程强度要轻松，减少跨区奔波，优先选择相邻地点组成路线。");
  }
  if (hasBusinessDistrictConstraint(text)) {
    rules.push("如果用户要求尽量在商圈附近，本地推荐必须优先选择商圈及其步行或短距离可达范围内的地点，并说明为什么符合“商圈附近”。");
  }
  if (hasAny(text, ["详细", "周密", "具体"])) {
    rules.push("需要给出更详细的执行信息：时间段、地点顺序、停留时长、转场方式和必要提醒。");
  }
  if (!rules.length && isConcreteFeedbackText(text) && isLocalRecommendationGoal(goal)) {
    rules.push(`本地推荐输出必须显式响应这条用户反馈：${text}`);
  }
  return [...new Set(rules)].slice(0, 3);
}

function outputRequirementsFromFeedback(feedbackText, goal = "") {
  const text = String(feedbackText || "");
  const requirements = [];
  if (hasMorningToAfternoonConstraint(text)) {
    requirements.push("输出必须显式说明本次推荐的时间范围是“上午开始、下午结束”。");
    requirements.push("每个时间块需要写明开始/结束时间、地点、行动、预计停留时长和转场方式。");
  }
  if (hasNineOClockStartConstraint(text)) {
    requirements.push("输出的第一段日程必须从 09:00 或更晚开始。");
  }
  if (hasAny(text, ["运动", "锻炼", "健身"])) {
    requirements.push("输出中必须有单独的运动时间块。");
  }
  if (hasAny(text, ["详细", "周密", "具体", "精确"])) {
    requirements.push("输出要把用户要求的精确度落实到具体时间、地点顺序、停留时长和必要提醒。");
  }
  if (hasAny(text, ["多加", "更多", "多一点", "增加推荐", "多几个", "几个推荐"])) {
    requirements.push("输出要体现推荐数量已增加，并保持每个选项的理由简短清楚。");
  }
  if (hasAny(text, ["简单", "轻松", "别太累", "不要太累"])) {
    requirements.push("输出要控制路线强度，优先说明为什么这条安排轻松、少折腾。");
  }
  if (hasBusinessDistrictConstraint(text)) {
    requirements.push("输出中必须明确标注推荐内容如何满足“商圈附近”这个位置偏好。");
  }
  if (hasAny(text, ["遗漏", "缺", "关键", "重点", "补充"])) {
    requirements.push("输出中必须显式补齐用户指出的遗漏点。");
  }
  if (!requirements.length && isConcreteFeedbackText(text) && isLocalRecommendationGoal(goal)) {
    requirements.push(`输出中必须明确回应用户反馈：“${text}”。`);
  }
  if (!requirements.length) {
    requirements.push(isConcreteFeedbackText(text)
      ? `输出只需要体现这条反馈已被处理：“${text}”。`
      : "保持原输出契约，不新增与用户反馈无关的输出要求。");
  }
  return [...new Set(requirements)].slice(0, 2);
}

function isConcreteFeedbackText(text) {
  const value = String(text || "").trim();
  if (!value || value === "用户未提供具体文字反馈。") return false;
  return !/^(checkpoint_|negative_feedback|positive_trace|neutral_preference_signal)/.test(value);
}

function hasMorningToAfternoonConstraint(text) {
  return hasAny(text, ["上午", "早上"]) && hasAny(text, ["下午结束", "到下午", "下午收尾", "下午"]);
}

function hasNineOClockStartConstraint(text) {
  const value = String(text || "");
  return /(?:9|九)\s*点/.test(value) && hasAny(value, ["以后", "之后", "开始", "起"]);
}

function hasBusinessDistrictConstraint(text) {
  const value = String(text || "");
  return hasAny(value, ["商圈", "商业区", "商场", "购物中心"]) && hasAny(value, ["附近", "周边", "靠近", "周围", "旁边"]);
}

function chooseFeedbackGroundedPatch(rawPatch, fallbackPatch, feedbackText) {
  const patch = String(rawPatch || "").trim();
  if (!patch) return fallbackPatch;
  return isFeedbackGroundedPatch(patch, feedbackText) ? patch : fallbackPatch;
}

function isFeedbackGroundedPatch(patch, feedbackText) {
  const feedback = String(feedbackText || "").trim();
  if (!feedback || feedback === "用户未提供具体文字反馈。") return true;
  if (extractSection(patch, PATCH_EXECUTION_RULE_SECTIONS).length > 3) return false;
  if (extractSection(patch, PATCH_OUTPUT_REQUIREMENT_SECTIONS).length > 2) return false;
  if (hasMorningToAfternoonConstraint(feedback) && !(patch.includes("上午") && patch.includes("下午"))) return false;
  if (hasNineOClockStartConstraint(feedback) && !(/9\s*点|九点|09:00/.test(patch))) return false;
  if (hasAny(feedback, ["运动", "锻炼", "健身"]) && !hasAny(patch, ["运动", "锻炼", "健身"])) return false;
  if (hasAny(feedback, ["多加", "更多", "多一点", "增加推荐", "多几个", "几个推荐"]) && !hasAny(patch, ["多加", "更多", "增加推荐", "推荐数量", "候选"])) return false;
  const unrelatedExpansions = [
    { patchTerms: ["天气不好", "天气", "备选方案"], feedbackTerms: ["天气", "备选"] },
    { patchTerms: ["票价", "门票"], feedbackTerms: ["票价", "门票", "票"] },
    { patchTerms: ["营业时间"], feedbackTerms: ["营业时间", "开门", "关门"] },
    { patchTerms: ["排队", "体力"], feedbackTerms: ["排队", "体力", "累"] },
  ];
  for (const item of unrelatedExpansions) {
    if (hasAny(patch, item.patchTerms) && !hasAny(feedback, item.feedbackTerms)) return false;
  }
  const keywords = salientFeedbackKeywords(feedback);
  return !keywords.length || keywords.some((keyword) => patch.includes(keyword));
}

function salientFeedbackKeywords(text) {
  const known = [
    "上午", "下午", "晚上", "时间", "几点", "日程", "行程", "安排", "详细", "周密", "精确",
    "9点", "九点", "运动", "锻炼", "健身",
    "多加", "更多", "推荐", "图片", "主题", "受众", "页数", "风格", "结构", "格式", "简单",
    "轻松", "路线", "地点", "打卡", "下载", "查看", "商圈", "商业区", "商场", "购物中心", "附近", "周边",
  ];
  return known.filter((keyword) => text.includes(keyword));
}

function mergeEnhancementTags(...groups) {
  return [...new Set(groups.flat().filter(Boolean))].slice(0, 3);
}

function extractSection(content, headings) {
  const lines = String(content || "").split("\n");
  const start = lines.findIndex((line) => headings.some((heading) => line.trim() === heading));
  if (start < 0) return [];
  const collected = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.startsWith("## ")) break;
    if (line) collected.push(line.replace(/^[-*]\s*/, ""));
  }
  return collected;
}

function isMetadataLine(line) {
  return ["id:", "name:", "tags:", "skill_type:", "recommended_for_user_tasks:", "activation_condition:", "location:"].some((prefix) => line.startsWith(prefix));
}

function recommendationReason(skill, score, goal) {
  if (skill.origin === "generated_for_task") return skill.description || "为当前任务自动生成的任务级 skill。";
  if (skill.origin === "no_skill_bootstrap") return skill.description || "无匹配技能执行后生成的草稿 skill，用来承接后续反馈。";
  if (skill.description) return skill.description;
  if (isLocalRecommendationGoal(goal) && intersects(new Set(skill.tags || []), ["travel", "local", "shanghai", "recommendation"])) {
    return "生成本地活动、路线或城市游玩推荐，输出可直接使用的简洁计划。";
  }
  if (score <= 0) return "作为任务级兜底能力，可辅助处理该子任务。";
  return "适合当前子任务，可提供对应的执行规则和输出结构。";
}

function skillValueForRecommendation(score, skill) {
  const noSkill = skill?.id === NO_SKILL_ID || skill?.is_no_skill;
  const M = noSkill ? 0.45 : Math.max(0, Math.min(1, score / 30));
  const runtime = skill.avg_runtime || 0;
  const E = runtime > 0 ? Math.max(0.2, Math.min(1, 1 - runtime / 30)) : 0.7;
  const C = 0;
  const alpha = 0.6;
  const beta = 0.25;
  const gamma = 0.15;
  const phi = Math.round((alpha * M + beta * E - gamma * C) * 1000) / 1000;
  return {
    formula: "Phi(M,E,C)=0.6*M+0.25*E-0.15*C",
    M: Math.round(M * 1000) / 1000,
    E: Math.round(E * 1000) / 1000,
    C,
    phi,
    success_rate: skill.success_rate || 0,
    stability: skill.stability || 0,
    avg_runtime: skill.avg_runtime || 0,
    is_no_skill: noSkill,
  };
}

function similarityForScore(score) {
  const value = Math.max(0, Math.min(1, score / 30));
  return {
    raw_score: score,
    normalized: Math.round(value * 1000) / 1000,
    percent: Math.round(value * 100),
  };
}

function runtimeSeconds(startedAt, endedAt) {
  if (!startedAt || !endedAt) return null;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, (end - start) / 1000);
}

