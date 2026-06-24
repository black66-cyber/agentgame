import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class OpenClawAdapter {
  constructor({ llmAdapter, executeUrl = "", timeoutMs = 60000, cli = {} }) {
    this.llmAdapter = llmAdapter;
    this.executeUrl = executeUrl;
    this.timeoutMs = timeoutMs;
    this.cli = cli;
  }

  status() {
    return {
      execute_url: this.executeUrl || null,
      cli_enabled: Boolean(this.cli.enabled),
      cli_path: this.cli.path || null,
      cli_agent: this.cli.agent || null,
      cli_session_key: this.cli.sessionKey || null,
      cli_model: this.cli.model || null,
      llm_fallback_enabled: Boolean(this.llmAdapter?.isEnabled?.()),
    };
  }

  async execute({ task, subtask, skill }) {
    if (this.executeUrl) {
      const fromExecutor = await this.callOpenClawExecutor({ task, subtask, skill }).catch((error) => ({
        used_openclaw_executor: false,
        error: error.message,
        ...fallbackExecution(task, subtask, skill),
      }));
      return fromExecutor;
    }

    if (this.cli.enabled) {
      const fromCli = await this.callOpenClawCli({ task, subtask, skill }).catch((error) => ({
        used_openclaw_cli: false,
        error: error.message,
        ...fallbackExecution(task, subtask, skill),
      }));
      return fromCli;
    }

    const fromModel = await this.llmAdapter?.generateJson({
      purpose: "openclaw_execute_task",
      system: [
        "You are a local OpenClaw agent executor.",
        "Load the provided Skill markdown if present, execute the subtask, and return user-facing result plus execution traces.",
        "The result must answer the user's task, not describe internal logs.",
        "Return JSON with keys: result, traces.",
        "Each trace item must have: thinking_summary, action, character_state, payload.",
      ].join("\n"),
      input: {
        task: { id: task.id, question: task.question },
        subtask: { id: subtask.id, goal: subtask.goal },
        skill: skill?.is_no_skill ? null : skill,
      },
      fallback: () => fallbackExecution(task, subtask, skill),
    });

    return {
      ...(fromModel?.data || fallbackExecution(task, subtask, skill)),
      used_openclaw_executor: false,
      used_llm: Boolean(fromModel?.used_llm),
      llm_error: fromModel?.error || null,
    };
  }

  async callOpenClawExecutor({ task, subtask, skill }) {
    const response = await fetch(this.executeUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        task,
        subtask,
        skill: skill?.is_no_skill ? null : skill,
      }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) throw new Error(`OpenClaw executor ${response.status}: ${await response.text()}`);
    const payload = await response.json();
    return {
      result: payload.result || "",
      traces: Array.isArray(payload.traces) ? payload.traces : [],
      used_openclaw_executor: true,
      used_llm: Boolean(payload.used_llm),
      raw: payload.raw || null,
    };
  }

  async callOpenClawCli({ task, subtask, skill }) {
    const prompt = buildOpenClawPrompt({ task, subtask, skill });
    const args = [
      "agent",
      "--agent",
      this.cli.agent || "main",
      "--session-key",
      this.cli.sessionKey || "agent:main:openclaw-mvp",
      "--json",
      "--message",
      prompt,
      "--timeout",
      String(this.cli.timeoutSeconds || 180),
    ];
    if (this.cli.model) args.push("--model", this.cli.model);
    const { stdout } = await execFileAsync(this.cli.path || "openclaw", args, {
      maxBuffer: 1024 * 1024 * 12,
      timeout: (this.cli.timeoutSeconds || 180) * 1000 + 10000,
    });
    const payload = JSON.parse(stdout);
    const result = extractOpenClawCliText(payload);
    return {
      result,
      traces: [
        {
          thinking_summary: "OpenClaw CLI 已加载本地 agent 并执行任务。",
          action: `openclaw agent --agent ${this.cli.agent || "main"} --json`,
          character_state: "executing",
          payload: {
            run_id: payload.runId,
            status: payload.status,
            provider: payload.result?.meta?.agentMeta?.provider,
            model: payload.result?.meta?.agentMeta?.model,
            usage: payload.result?.meta?.agentMeta?.usage,
          },
        },
      ],
      used_openclaw_executor: false,
      used_openclaw_cli: true,
      used_llm: true,
      raw: {
        run_id: payload.runId,
        status: payload.status,
        summary: payload.summary,
        provider: payload.result?.meta?.agentMeta?.provider,
        model: payload.result?.meta?.agentMeta?.model,
      },
    };
  }
}

export function createOpenClawAdapter(config) {
  return new OpenClawAdapter(config);
}

function fallbackExecution(task, subtask, skill) {
  return {
    result: fallbackResult(task, subtask, skill),
    traces: [
      {
        thinking_summary: "OpenClaw executor 未配置或不可用，使用本地 fallback 执行。",
        action: skill?.is_no_skill
          ? "以 s=empty 执行当前子任务，并保留 trace 供后续生成 skill。"
          : `加载 skill「${skill?.name || "unknown"}」并生成本地结果。`,
        character_state: "executing",
        payload: { fallback: true },
      },
    ],
  };
}

function buildOpenClawPrompt({ task, subtask, skill }) {
  const skillText = skill?.is_no_skill ? "s=empty，没有可用 skill。" : [
    `Skill name: ${skill?.name || ""}`,
    `Skill description: ${skill?.description || ""}`,
    `Skill tags: ${(skill?.tags || []).join(", ")}`,
    `Skill activation_condition: ${skill?.activation_condition || ""}`,
    "Skill content:",
    skill?.content || "",
  ].join("\n");
  return [
    "你是 OpenClaw agent。请真正执行下面的用户任务。",
    "要求：",
    "1. 输出给用户可直接使用的结果，不要只输出执行日志。",
    "2. 如使用 skill，请遵守 skill 的 Purpose、Output Contract 和执行规则。",
    "3. 回复简洁，但要完成任务。",
    "",
    `Original Task: ${task.question}`,
    `Current Subtask: ${subtask.goal}`,
    "",
    "Selected Skill:",
    skillText,
  ].join("\n");
}

function extractOpenClawCliText(payload) {
  const payloadTexts = payload.result?.payloads?.map((item) => item.text).filter(Boolean) || [];
  if (payloadTexts.length) return payloadTexts.join("\n");
  return payload.result?.meta?.finalAssistantVisibleText
    || payload.result?.meta?.finalAssistantRawText
    || payload.finalAssistantVisibleText
    || "";
}

function fallbackResult(task, subtask, skill) {
  const question = task.question || "";
  const goal = subtask.goal || "";
  if (goal.includes("明确用户需求与限制")) {
    return `需求理解：\n- 原始任务：${question}\n- 用户需要可直接使用的答案。\n- 当前 skill：${skill?.name || "s=empty"}`;
  }
  if (isShanghaiRecommendation(question) || isShanghaiRecommendation(goal)) {
    return `5.20 上海简单去哪玩推荐：\n\n首选：武康路/安福路 citywalk + 咖啡甜品 + 外滩夜景\n- 适合：轻松、好拍照、不想排太满。\n- 简单路线：武康路 -> 安福路/乌鲁木齐中路喝咖啡 -> 傍晚去外滩或北外滩看夜景。\n\n备选：徐汇滨江散步 + 西岸美术馆周边\n- 适合：安静聊天、节奏慢。\n\n一句话建议：5.20 约会选“武康路/安福路 + 外滩夜景”最稳。`;
  }
  if (isScheduleRequest(question) || isScheduleRequest(goal)) {
    return scheduleFallbackResult(question, skill);
  }
  return `围绕原始目标「${question}」，本步骤完成：${subtask.goal}\n使用 skill：${skill?.name || "s=empty"}。`;
}

function isShanghaiRecommendation(text) {
  const lowered = String(text || "").toLowerCase();
  return ["上海", "shanghai"].some((keyword) => lowered.includes(keyword))
    && ["去哪玩", "怎么玩", "推荐", "路线", "攻略", "玩"].some((keyword) => lowered.includes(keyword));
}

function isScheduleRequest(text) {
  const lowered = String(text || "").toLowerCase();
  return ["日程", "日程表", "时间表", "计划表", "明天安排", "schedule"].some((keyword) => lowered.includes(keyword));
}

function scheduleFallbackResult(question, skill) {
  const text = `${question || ""}\n${skill?.content || ""}`;
  const start = /9\s*点|九点/.test(text) ? "09:00" : "08:30";
  const hasExercise = /运动|锻炼|健身/.test(text);
  const exerciseBlock = hasExercise ? "\n- 17:30-18:15 运动时间：快走、跑步、健身或拉伸，强度按当天状态调整。" : "";
  return `明天日程表：\n\n- ${start}-09:30 起床、洗漱、早餐，整理当天要做的 3 件关键事项。\n- 09:30-11:30 专注处理最重要的学习/工作任务。\n- 11:30-12:30 午餐和短休息。\n- 12:30-14:30 处理第二优先级任务或外出事项。\n- 14:30-15:00 休息、补水、简单整理。\n- 15:00-17:00 完成收尾任务，检查消息和明天准备。${exerciseBlock}\n- 18:30 以后 晚餐、放松、复盘当天完成情况。\n\n备注：已按「${start} 以后开始」组织；如果还有固定工作/上课时间，可以继续反馈，我会把它写进 skill 的执行规则。`;
}
