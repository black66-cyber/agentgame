# OpenClaw MVP

OpenClaw MVP implements the first end-to-end loop:

User question -> task planner -> skill snapshot -> skill recommendation -> selected skill execution -> streaming trace -> subtask summary -> feedback -> skill optimization / trace-to-skill -> skill upgrade display -> next subtask.

## Run locally

```bash
cd server
npm run dev
```

Then open:

```text
http://127.0.0.1:8787
```

If `8787` is already occupied by the old Python reference server, start the new server on another port:

```bash
PORT=8788 npm run dev
```

Then open `http://127.0.0.1:8788`. If you are opening `apps/frontend/index.html` directly with `file://`, you can point it at a different backend with `?api=http://127.0.0.1:8788`.

For the simplified algorithm test window, open:

```text
http://127.0.0.1:8788/lab.html
```

## Local OpenClaw / SkillClaw Config

API config is stored in `server/.env`. The frontend never stores the key.

For a local OpenClaw / SkillClaw / OpenAI-compatible proxy:

```bash
LLM_PROVIDER=openai
LLM_API_KEY=local
LLM_BASE_URL=http://127.0.0.1:<proxy_port>/v1
LLM_MODEL=<model_name>
```

Where to find these values:

- `LLM_BASE_URL`: the local proxy URL printed when OpenClaw/SkillClaw starts. If it listens on port `30000`, use `http://127.0.0.1:30000/v1`.
- `LLM_MODEL`: query `curl http://127.0.0.1:<proxy_port>/v1/models`, or check your proxy startup/config output.
- `LLM_API_KEY`: many local OpenAI-compatible proxies accept any non-empty value, so `local` is fine unless your proxy requires a real token.
- `LLM_PROVIDER`: use `openai` because the proxy exposes OpenAI-compatible `/v1/chat/completions`.

If your local OpenClaw is a custom HTTP executor rather than an OpenAI-compatible proxy, set:

```bash
OPENCLAW_EXECUTE_URL=http://127.0.0.1:<executor_port>/execute
```

Expected executor response:

```json
{
  "result": "user-facing answer",
  "traces": [
    {
      "thinking_summary": "short thinking summary",
      "action": "tool call or action",
      "character_state": "executing",
      "payload": {}
    }
  ]
}
```

Restart the server after editing `.env`. The lab page shows the current local model/proxy status in the top-right pill.

For isolated skill-evolution experiments, these optional environment variables keep arms and replicates from sharing state:

```bash
DATA_DIR=/absolute/run/data
SKILLS_DIR=/absolute/run/skills
CACHE_DIR=/absolute/run/cache
ARTIFACTS_DIR=/absolute/run/artifacts
SKILL_EVOLUTION_ENABLED=true   # false for the frozen control arm
```

The current MVP uses a dependency-free Node.js server and browser-native JavaScript. Data is stored as JSON files in `server/data/`.

Skills are task-scoped at execution time. Global `skills/*.SKILL.md` files are seed templates; each Task gets task-level skill copies in `cache/tasks/{task_id}/skills/`, and feedback updates those task-level skills first.

## Project Layout

```text
apps/
  backend/                 Legacy Python reference implementation
    openclaw/              Domain model, planner, skill engine, repository
    server.py              HTTP API + static frontend server
  frontend/                Mini-program-like Web MVP
  unity-visualizer/        Unity polling adapter example
server/                    Main backend service organized by API boundary
  index.js                 Startup entry
  routes/                  miniprogram / unity / dev API routes
  controllers/             HTTP request -> service calls
  services/                Planner, runtime, trace, session, skill, game logic
  adapters/                OpenClaw / LLM / Unity adapter boundary
  models/                  Task/Subtask/Skill/Trace/Feedback JS object models
  data/                    JSON persistence for MVP
cache/                     Per-task skill snapshots and generated skill patches
docs/
  ARCHITECTURE.md          Overall architecture and module placement
  04-data-model.md         Task/Subtask/Skill/Trace/Feedback database model
skills/                    Source SKILL.md files used by the engine
```

## Important Docs

- [Architecture](docs/ARCHITECTURE.md)
- [04 Data Model](docs/04-data-model.md)
- [Skill Evolution Validation](experiments/skill-evolution/README.md)
- [ver5 Skill Matching and Evolution](docs/ver5-skill-matching-evolution.md)
- [CL-bench Life Evaluation Runbook](experiments/skill-evolution/clbench-life-runbook.md)
