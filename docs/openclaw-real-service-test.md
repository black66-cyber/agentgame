# OpenClaw Real Service Test Guide

This guide explains the configuration and commands for running the Node backend against a real OpenClaw service, then validating the full skill workflow.

## Configuration File

Edit:

```text
server/.env
```

Do not put API keys in frontend code. The backend reads this file on startup.

## Option A: OpenClaw HTTP Executor

Use this when your OpenClaw service exposes an HTTP endpoint that accepts `POST /execute`.

Required `.env` keys:

```env
OPENCLAW_EXECUTE_URL=http://127.0.0.1:<openclaw_executor_port>/execute
OPENCLAW_CLI_ENABLED=false
LLM_PROVIDER=local
```

Expected executor response:

```json
{
  "result": "user-facing answer or generated code",
  "traces": [
    {
      "thinking_summary": "short observable summary",
      "action": "tool/action summary",
      "character_state": "executing",
      "payload": {}
    }
  ]
}
```

## Option B: OpenClaw CLI

Use this when OpenClaw is available as a local CLI command.

Required `.env` keys:

```env
OPENCLAW_EXECUTE_URL=
OPENCLAW_CLI_ENABLED=true
OPENCLAW_CLI_PATH=openclaw
OPENCLAW_AGENT=main
OPENCLAW_SESSION_KEY=agent:main:openclaw-mvp
OPENCLAW_MODEL=<model_name_if_needed>
OPENCLAW_TIMEOUT_SECONDS=240
```

## Option C: OpenAI-Compatible Local Proxy

Use this only if your OpenClaw/SkillClaw service exposes `/v1/chat/completions`.

Required `.env` keys:

```env
OPENCLAW_EXECUTE_URL=
OPENCLAW_CLI_ENABLED=false
LLM_PROVIDER=openai
LLM_API_KEY=<non-empty key required by your proxy>
LLM_BASE_URL=http://127.0.0.1:<proxy_port>/v1
LLM_MODEL=<model_name>
LLM_TIMEOUT_MS=120000
```

The strict real OpenClaw test expects Option A or B by default. To accept an OpenAI-compatible proxy as real execution, run the test with `ALLOW_LLM_PROXY=true`.

## Start Commands

1. Start your OpenClaw service first.

2. Start this backend:

   ```bash
   cd server
   npm run dev
   ```

3. Check current backend/OpenClaw status:

   ```bash
   curl http://127.0.0.1:8787/api/llm/status
   ```

   The response should show one of:

   - `openclaw.execute_url` is not null
   - `openclaw.cli_enabled` is true
   - or, for proxy mode only, `enabled` is true and `base_url` points to your local proxy

## Automated Real-Service Test

After the backend is running, open a second terminal:

```bash
cd server
npm run test:openclaw-flow
```

The test will:

1. Read `/api/llm/status`.
2. Fail early if no real executor/CLI is configured.
3. Create a Pomodoro web-page task.
4. Replace the plan with four concrete subtasks.
5. Select a relevant skill.
6. Set must-use-first skill instructions.
7. Execute the first subtask.
8. Fail if execution falls back to the deterministic local fallback.
9. Submit Good feedback.
10. Write a timestamped result JSON file.

Test result files are written to:

```text
server/data/test-runs/openclaw-flow-*.json
```

If you intentionally want to test only the backend workflow without a real OpenClaw service:

```bash
cd server
ALLOW_FALLBACK=true npm run test:openclaw-flow
```

If you use an OpenAI-compatible proxy instead of executor/CLI:

```bash
cd server
ALLOW_LLM_PROXY=true npm run test:openclaw-flow
```

## Audit Logs

Every backend process run writes a new timestamped JSONL audit log:

```text
server/data/audit/runs/run-*.jsonl
```

The latest run index is:

```text
server/data/audit/latest-run.json
```

No Markdown audit document is generated.
