# 714 Skill 进化后端算法

一个可在本地运行的 Skill 进化工作台：从任务拆解、Skill 推荐与执行，到用户 Checkpoint Feedback、Skill 修复、价值门控和下一轮重执行，形成完整闭环。

## 包含内容

- 浏览器前端：`apps/frontend/lab.html`
- Node.js 后端与 API：`server/`
- 在线 Skill 进化：`server/services/trace/online-skill-evolution.service.js`
- Skill 修复、候选门控和价值评估：`server/services/trace/`、`server/services/skill/`
- 默认 Seed Skills：`skills/`
- 架构和数据模型：`docs/ARCHITECTURE.md`、`docs/04-data-model.md`、`docs/ver5-skill-matching-evolution.md`

本分支不包含实验数据、评测脚本或基准集。

## 快速启动

要求：Node.js 18 或更高版本。

```bash
git clone --branch "714skill进化后端算法" https://github.com/black66-cyber/agentgame.git
cd agentgame/server
cp .env.example .env
npm run dev
```

打开 `http://127.0.0.1:8787/lab.html`，输入任务后依次执行 Subtask，并通过 **Accept** 或 **Reject & Repair** 提供 Checkpoint Feedback。

服务没有第三方 npm 依赖；首次运行会在 `server/data/`、`cache/tasks/` 和 `server/artifacts/` 写入本地状态。这些运行数据已被 Git 忽略。

## 选择执行方式

编辑 `server/.env` 后重启服务。前端不会保存 API Key。

### 1. OpenClaw CLI（推荐）

确保 `openclaw` 已安装并已完成模型配置：

```dotenv
OPENCLAW_CLI_ENABLED=true
OPENCLAW_CLI_PATH=openclaw
OPENCLAW_AGENT=main
OPENCLAW_SESSION_KEY=agent:main:skill-evolution
# 可选：覆盖 OpenClaw 默认模型
OPENCLAW_MODEL=
OPENCLAW_TIMEOUT_SECONDS=0
```

每个 Subtask 会调用 `openclaw agent --agent main --json`。页面顶部的 `LLM: provider · model` 显示的是后端默认 LLM 配置；实际执行是否走 OpenClaw，请以 Execution Trace 中的 `openclaw agent` 记录为准。

### 2. 自定义 HTTP OpenClaw 执行器

```dotenv
OPENCLAW_EXECUTE_URL=http://127.0.0.1:<port>/execute
OPENCLAW_CLI_ENABLED=false
```

执行器接受 `task`、`subtask`、`skill`，并返回：

```json
{
  "result": "面向用户的结果",
  "traces": [{
    "thinking_summary": "简短说明",
    "action": "执行动作",
    "character_state": "executing",
    "payload": {}
  }]
}
```

### 3. OpenAI 兼容 LLM 代理

如果不使用 OpenClaw CLI 或 HTTP 执行器，配置一个 OpenAI 兼容接口：

```dotenv
LLM_PROVIDER=openai
LLM_API_KEY=your_key_or_local_placeholder
LLM_BASE_URL=http://127.0.0.1:<proxy_port>/v1
LLM_MODEL=your_model_name
LLM_TIMEOUT_MS=60000
```

## Skill 进化流程

1. 后端拆解任务，为当前 Subtask 推荐 Top-3 Skills。
2. 执行选中的 Skill 并记录 Trace。
3. 用户提交 Checkpoint Feedback。
4. Reject 会分析失败原因，生成并校验修复候选 Skill，然后自动使用修复后的 Skill 重执行当前 Subtask。
5. Accept 会记录价值门控结果，并在满足条件时提升可复用 Skill。

`Value Gate` 是执行后反馈评估区；它与已移除的 `Execution Value` 展示动画不同。

## 目录

```text
apps/frontend/     本地实验工作台
server/            API、执行编排、Trace 和 Skill 进化服务
skills/            初始 Seed Skills
docs/              架构、数据模型和进化算法说明
cache/             每个任务的临时 Skill 快照（运行时生成）
```

## 常见问题

- 页面显示 `LLM: unavailable`：检查 `server/.env` 与本地模型/代理是否可达。
- Reject 后按钮暂时不可用：系统会自动启动修复后的重执行；完成后应重新进入 `waiting_feedback`。如果页面未刷新状态，刷新 `lab.html` 会从后端恢复当前任务。
- 端口被占用：使用 `PORT=8788 npm run dev`，然后打开 `http://127.0.0.1:8788/lab.html`。
