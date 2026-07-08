import { createExecution } from "../../models/execution.model.js";
import { createTrace } from "../../models/trace.model.js";
import { executionChannel } from "../../events/execution-events.js";
import { nowIso } from "../../utils/ids.js";
import { NO_SKILL_ID } from "./recommend.service.js";

export class ExecuteService {
  constructor({ repo, eventBus, openClawAdapter = null, artifactService = null, recommendService = null, auditLog = null }) {
    this.repo = repo;
    this.eventBus = eventBus;
    this.openClawAdapter = openClawAdapter;
    this.artifactService = artifactService;
    this.recommendService = recommendService;
    this.auditLog = auditLog;
  }

  startExecution(subtaskId, skillId = null) {
    const subtask = this.require("subtasks", subtaskId);
    const task = this.require("tasks", subtask.task_id);
    if (task.status === "terminated" || subtask.status === "terminated") throw new Error("task has been terminated");
    const selectedSkillId = skillId || subtask.selected_skill_id || subtask.candidate_skill_ids[0] || NO_SKILL_ID;
    const noSkill = selectedSkillId === NO_SKILL_ID;
    const skill = noSkill ? noSkillRuntimeSkill() : this.require("skills", selectedSkillId);
    const execution = createExecution({ taskId: task.id, subtaskId, skillId: noSkill ? null : selectedSkillId });
    this.repo.upsert("executions", execution);
    this.repo.update("subtasks", subtaskId, {
      selected_skill_id: noSkill ? null : selectedSkillId,
      execution_id: execution.id,
      status: "running",
      updated_at: nowIso(),
    });
    this.auditLog?.recordExecution("execution_started", {
      task_id: task.id,
      subtask_id: subtaskId,
      execution_id: execution.id,
      selected_skill_id: noSkill ? null : selectedSkillId,
      selected_skill_name: skill.name,
      no_skill: noSkill,
    });
    setTimeout(() => this.runExecution(execution.id, subtask, skill), 0);
    return execution;
  }

  async runExecution(executionId, subtask, skill) {
    const task = this.require("tasks", subtask.task_id);
    const openClawResult = await this.openClawAdapter?.execute({ task, subtask, skill }).catch((error) => ({
      result: resultFor(task, subtask, skill),
      traces: [{
        thinking_summary: "OpenClaw 执行器调用失败，记录错误并使用本地 fallback。",
        action: error.message,
        character_state: "reviewing_to_done",
        payload: { error: error.message },
      }],
      adapter_error: error.message,
    })) || { result: resultFor(task, subtask, skill), traces: [] };
    const steps = executionSteps(subtask, skill, openClawResult);
    const traceIds = [];
    steps.forEach((step, index) => {
      setTimeout(() => {
        const trace = createTrace({
          executionId,
          stepIndex: index + 1,
          thinkingSummary: step.thinking_summary,
          action: step.action,
          characterState: step.character_state,
          payload: step.payload || {},
        });
        this.repo.upsert("traces", trace);
        traceIds.push(trace.id);
        this.repo.update("executions", executionId, { trace_ids: [...traceIds] });
        this.auditLog?.recordExecution("trace_recorded", {
          task_id: subtask.task_id,
          subtask_id: subtask.id,
          execution_id: executionId,
          trace,
        });
        this.eventBus.publish(executionChannel(executionId), { event: "trace", data: trace });
        if (index === steps.length - 1) this.completeExecution(executionId, subtask, skill, steps, traceIds, openClawResult);
      }, 700 * (index + 1));
    });
  }

  completeExecution(executionId, subtask, skill, steps, traceIds, openClawResult = {}) {
    const latestTask = this.require("tasks", subtask.task_id);
    const latestSubtask = this.require("subtasks", subtask.id);
    if (latestTask.status === "terminated" || latestSubtask.status === "terminated") {
      const execution = this.repo.update("executions", executionId, {
        status: "terminated",
        ended_at: nowIso(),
        trace_ids: traceIds,
        error: "task terminated before execution completion",
      });
      this.auditLog?.recordExecution("execution_terminated", {
        task_id: subtask.task_id,
        subtask_id: subtask.id,
        execution_id: executionId,
        trace_ids: traceIds,
        error: execution.error,
      });
      this.eventBus.publish(executionChannel(executionId), { event: "execution_complete", data: execution });
      return;
    }
    const result = openClawResult.result || "";
    const summary = {
      subtask_goal: subtask.goal,
      used_skill: skill.name,
      user_answer: result,
      llm_used: Boolean(openClawResult.used_llm),
      llm_error: openClawResult.llm_error || null,
      openclaw_used: Boolean(openClawResult.used_openclaw_executor || openClawResult.used_openclaw_cli),
      openclaw_mode: openClawResult.used_openclaw_cli ? "cli" : openClawResult.used_openclaw_executor ? "http_executor" : "fallback",
      execution_trace_summary: steps.map((step) => step.action),
      system_errors_and_repairs: openClawResult.adapter_error ? [openClawResult.adapter_error] : [],
    };
    const execution = this.repo.update("executions", executionId, {
      status: "completed",
      ended_at: nowIso(),
      result,
      trace_ids: traceIds,
    });
    const artifacts = this.artifactService?.createArtifactsForExecution({
      task: this.require("tasks", subtask.task_id),
      subtask,
      execution,
      result,
    }) || [];
    const bootstrapSkill = skill.is_no_skill
      ? this.recommendService?.createBootstrapSkillAfterNoSkillExecution({
        taskId: subtask.task_id,
        subtaskId: subtask.id,
        goal: subtask.goal,
        output: result,
        traceSummary: steps.map((step) => step.action).join(" / "),
      })
      : null;
    this.repo.update("subtasks", subtask.id, {
      status: "waiting_feedback",
      result,
      user_answer: result,
      summary: { ...summary, artifacts },
      selected_skill_id: bootstrapSkill?.skill_id || latestSubtask.selected_skill_id || null,
      candidate_skill_ids: bootstrapSkill?.candidate_skill_ids || latestSubtask.candidate_skill_ids || [],
      updated_at: nowIso(),
    });
    this.auditLog?.recordExecution("execution_completed", {
      task_id: subtask.task_id,
      subtask_id: subtask.id,
      execution_id: executionId,
      skill_id: skill.id,
      skill_name: skill.name,
      trace_ids: traceIds,
      result,
      summary,
      artifact_ids: artifacts.map((artifact) => artifact.id),
      bootstrap_skill: bootstrapSkill,
    });
    this.eventBus.publish(executionChannel(executionId), { event: "execution_complete", data: execution });
  }

  require(collection, id) {
    const item = this.repo.get(collection, id);
    if (!item) throw new Error(`${collection}:${id} not found`);
    return item;
  }
}

function executionSteps(subtask, skill, openClawResult = {}) {
  const policy = subtask.skill_usage_policy || {};
  const firstAction = skill.is_no_skill
    ? "没有 skill 通过阈值，当前按 s=∅ 执行，并记录 trace 供后续蒸馏。"
    : policy.mode === "must_use_first"
    ? `按用户指定，必须先使用 ${skill.id}；说明：${policy.instructions || "无"}。`
    : `调用 Skill Recommendation 结果并选择 ${skill.id}。`;
  const skillName = skill.is_no_skill ? "s=∅" : skill.name;
  const adapterSteps = normalizeOpenClawTraces(openClawResult.traces);
  return [
    { thinking_summary: "当前需要判断用户目标和现有 skill 是否匹配。", action: firstAction, character_state: "thinking_to_selecting" },
    { thinking_summary: "需要准备本轮执行上下文；如果无 skill，则保留空 skill 轨迹。", action: skill.is_no_skill ? "创建 no-skill Execution，用 trace 捕捉可复用步骤。" : `加载 ${skill.name} 的 SkillSnapshot 并创建 Execution。`, character_state: "selecting_to_preparing" },
    ...(adapterSteps.length ? adapterSteps : [{ thinking_summary: "OpenClaw 正在执行任务并返回结果。", action: `Agent 使用 ${skillName} 执行子任务：${subtask.goal}`, character_state: "executing" }]),
    { thinking_summary: "需要检查阶段结果是否足够进入用户评价和 skill 进化流程。", action: "生成 Subtask Result、Execution Trace Summary 和系统修正记录。", character_state: "reviewing_to_done" },
  ];
}

function normalizeOpenClawTraces(traces = []) {
  return traces.map((trace) => ({
    thinking_summary: trace.thinking_summary || trace.thinking || "OpenClaw 执行步骤",
    action: trace.action || trace.message || JSON.stringify(trace.payload || {}),
    character_state: trace.character_state || "executing",
    payload: trace.payload || {},
  })).filter((trace) => trace.action && trace.action !== "{}").slice(0, 8);
}

function noSkillRuntimeSkill() {
  return {
    id: NO_SKILL_ID,
    name: "s=∅",
    description: "No suitable skill retrieved.",
    tags: ["no_skill", "trace", "bootstrap"],
    is_no_skill: true,
  };
}

function resultFor(task, subtask, skill) {
  const question = task.question || "";
  const goal = subtask.goal || "";
  if (goal.includes("明确用户需求与限制")) return requirementsAnswer(question);
  if (isShanghaiRecommendation(question) || isShanghaiRecommendation(goal)) return shanghaiSimpleRecommendation();
  if (isDirectAnswerRequest(question) || isDirectAnswerRequest(goal)) {
    return `我会围绕你的原始问题来回答：${question}\n\n简单建议：先给出最直接的结论，再补 2-3 个可选方案，每个方案只说明适合谁、为什么适合、下一步怎么做。`;
  }
  return `围绕原始目标「${question}」，本步骤完成了：${subtask.goal}。\n使用 skill：${skill.name}。\n这是给用户看的阶段结果；执行流和 trace 只作为系统日志保留。`;
}

function requirementsAnswer(question) {
  return `需求理解：\n- 原始任务：${question}\n- 用户想要的是可以直接复制/阅读的答案，不是系统执行日志。\n- 输出应简单、少选项、好决策；如果涉及日期/营业/天气，MVP 先给稳定地点建议，后续可接实时工具校验。`;
}

function shanghaiSimpleRecommendation() {
  return `5.20 上海简单去哪玩推荐：\n\n首选：武康路/安福路 citywalk + 咖啡甜品 + 外滩夜景\n- 适合：想轻松、好拍照、不想排太满。\n- 简单路线：武康路 -> 安福路/乌鲁木齐中路喝咖啡 -> 傍晚去外滩或北外滩看夜景。\n\n备选 1：徐汇滨江散步 + 西岸美术馆周边\n- 适合：更安静、适合聊天散步。\n- 简单路线：龙美术馆/西岸美术馆周边 -> 徐汇滨江 -> 找一家江边餐厅吃晚饭。\n\n备选 2：前滩太古里 + 晚餐\n- 适合：怕天气不好、想省心，有商场、餐厅和拍照点。\n- 简单路线：前滩太古里逛一圈 -> 选一家餐厅 -> 饭后散步。\n\n一句话建议：如果是 5.20 约会，选“武康路/安福路 + 外滩夜景”最稳；别安排太多点，留时间聊天会更舒服。`;
}

function isShanghaiRecommendation(text) {
  const lowered = text.toLowerCase();
  return ["上海", "shanghai"].some((keyword) => lowered.includes(keyword))
    && ["去哪玩", "怎么玩", "推荐", "路线", "攻略", "玩"].some((keyword) => lowered.includes(keyword));
}

function isDirectAnswerRequest(text) {
  const lowered = text.toLowerCase();
  return ["帮我写", "给我写", "写一个", "推荐", "去哪玩", "怎么玩", "吃什么", "路线", "攻略", "文案"].some((keyword) => lowered.includes(keyword));
}
