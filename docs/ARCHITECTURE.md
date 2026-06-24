# OpenClaw MVP Architecture

## Product Flow

```mermaid
flowchart TD
  User["User submits Q"] --> MiniProgram["Mini Program / Web MVP"]
  MiniProgram --> Backend["Backend Service"]
  Backend --> Planner["Task Planner"]
  Planner --> PlanEdit["Edit Execution Plan / Plan Revision"]
  PlanEdit --> Planner
  Planner --> Workspace["Task Skill Workspace: seed skills -> task skills"]
  Workspace --> Snapshot["Skill Snapshot: task skill -> cache"]
  Snapshot --> Reco["Skill Recommendation: Top-3 or create new task skill"]
  Reco --> Cards["Frontend Skill Cards"]
  Cards --> SkillUsage["Edit Skill Usage: must use selected skill first"]
  SkillUsage --> Selection["User Selection / Default Top-1"]
  Selection --> Agent["OpenClaw Agent Execution"]
  Agent --> Stream["Execution Stream"]
  Stream --> Mapping["Thinking Summary + Action Mapping"]
  Mapping --> Character["Frontend / Unity Character State"]
  Agent --> Summary["Subtask Summary Page"]
  Summary --> Checkpoint["Checkpoint: Ready / Not Ready + Refinement"]
  Checkpoint --> Feedback["Optional Subtask Feedback / Default Normal"]
  Feedback --> Evolution["Skill Optimize / Trace-to-Skill"]
  Evolution --> Upgrade["Skill Enhancement Tags + Display"]
  Upgrade --> Next["Enter Next Subtask"]
  Next --> Reco
```

## Runtime Components

### `apps/frontend`

The current mini-program MVP is a browser-native app. It owns:

- User Q submission
- Top-3 skill card display
- Selected/default skill control with an interaction window
- Execution plan editor and plan revision save
- Skill usage editor for "must use this skill first"
- Execution stream display
- Thinking-action mapping
- Character animation state
- Subtask summary, checkpoint, and optional feedback window
- Skill upgrade before/after display
- Skill library page with categories and metrics
- Final evaluation and global review display; this step must wait for explicit user feedback

In a real WeChat Mini Program, this folder can become `apps/miniprogram`; API contracts can stay the same.

### `server`

The Node.js backend is now the main service. It owns the product workflow state and data integrity:

```text
server/
  index.js                 Startup entry
  app.js                   Route registration
  routes/
    miniprogram/           Mini Program / Web MVP -> server APIs
    unity/                 Unity-ready APIs and future websocket contract
    dev/                   Debug APIs for skills and OpenClaw state
  controllers/             HTTP request -> business service calls
  services/
    planner/               Task decomposition and plan revision
    runtime/               Skill recommendation, selection, usage policy, execution
    trace/                 Trace, checkpoint, feedback, skill evolution
    session/               Task state orchestration
    skill/                 Skill library, optimize, trace-to-skill boundary
    game/                  Unity game-map state
  adapters/                OpenClaw, LLM, Unity adapter boundary
  models/                  Task/Subtask/Skill/Trace/Feedback JS object models
  repositories/            JSON persistence now, database repository later
  prompts/                 Prompt templates for future LLM algorithms
  data/                    MVP JSON files
```

Later database migration should replace `server/repositories/json.repository.js` first.

### `apps/backend`

The Python backend under `apps/backend` is kept as a legacy/reference implementation while the project is reorganized into the `server/` template.

### `skills`

Source skill files. Each `*.SKILL.md` is a global seed skill template. The backend clones these into task-scoped skills when a new Task is created. Execution and feedback operate on task-scoped skills, not directly on global seed skills. The MVP ships with:

- `skill_001_goal_analysis`
- `skill_002_structured_output`
- `skill_003_code_implementation`
- `skill_004_review_repair`
- `skill_005_local_recommendation`

### `cache`

Task-scoped temporary skill memory:

```text
cache/tasks/{task_id}/skills/{skill_id}.SKILL.md
cache/tasks/{task_id}/skill_patches/{patch_id}.SKILL.md
```

Bad feedback updates the current task-scope skill and cache snapshot. Good feedback distills trace into a new task-scope skill and also writes a trace-to-skill patch file.

## Skill Algorithm MVP

The current algorithm is deterministic and cheap:

- Recommendation uses keyword similarity, inferred intent tags, task-scoped skill tags, and small rule boosts.
- For local recommendation requests such as "上海去哪玩/路线/推荐", the planner infers `travel`, `local`, `shanghai`, `recommendation`, `itinerary`, and `date` tags, so the Local Recommendation skill should rank above code/review skills.
- If the best score is below `SIMILARITY_THRESHOLD`, the backend returns `s=empty` (`__no_skill__`) instead of pretending a weak skill is good enough.
- If `s=empty` is accepted, trace + output + feedback are distilled into a new task-scope skill.
- If the user rejects the result, the backend patches the selected skill or creates a repair draft from the no-skill trace.

The intended production replacement is an LLM-backed algorithm layer for semantic embedding search, trace distillation, feedback repair, and enhancement tag generation. The data model already stores `origin`, `parent_skill_id`, `quality_score`, and `algorithm_metadata` so this can evolve without changing the frontend contract.

Current scoring formula:

```text
score =
  keyword_overlap * 3
  + exact_tag_text_match * 2
  + inferred_query_tag_overlap * 6
  + intent/domain_boost
  + workflow_boost
```

The current local implementation follows this lightweight online loop:

```text
Retrieve(q_t, B)
  -> Top-3 skill or s=empty
  -> Agent(q_t, s_t^k)
  -> user feedback y_t^k, f_t^k
  -> ValueGate V = y * (0.6*M + 0.25*E - 0.15*C)
  -> accepted: retain skill / create from trace if s=empty
  -> rejected: patch selected skill or create repair draft from trace
```

The Skill Index is parsed from each `SKILL.md`:

```text
name
description
tags
activation_condition
location
```

OpenClaw execution boundary:

```text
Frontend -> Node/Python backend -> OpenClaw adapter
  1. OPENCLAW_EXECUTE_URL, if a custom local executor exists
  2. LLM_BASE_URL /v1/chat/completions, if using a local OpenAI-compatible proxy
  3. deterministic fallback, only for local MVP continuity
```

OpenClaw is responsible for loading Skill, calling tools, executing the task, returning a user-facing result, and producing trace logs. The backend stores those traces and applies the online skill evolution loop.

Examples:

- `上海 + 去哪玩/推荐/路线` gives a strong boost to tags `travel/local/shanghai/recommendation/itinerary`.
- `理解/目标/需求/约束` boosts Goal Analysis.
- `实现/接口/后端/前端/代码` boosts Code Implementation.
- `反馈/修正/错误/复核` boosts Review And Repair.
- `结构/总结/输出` boosts Structured Output.

## Interaction Policy

Intermediate checkpoints are optional-interaction windows:

- Skill selection shows Top-3 cards. If the user does not interact, the frontend selects Top-1 and starts execution.
- After each Subtask result, the user can submit Good/Normal/Bad feedback. If the user does not interact, the frontend submits a `system_default` Normal feedback record and moves to the next Subtask.
- If the checkpoint is `Not Ready`, the current Subtask stays active and stores refinement instructions instead of advancing.
- Final evaluation does not auto-submit. The task stops at `awaiting_final_evaluation` and waits for explicit user feedback.

### `apps/unity-visualizer`

Unity is a visualization client in this MVP. It polls:

```text
GET /api/unity/state/{task_id}
GET /api/unity/manifest
```

and maps `character_state` / `unity_events` to Animator states. The backend state response includes `schema_version`, progress percentage, current checkpoint, selected skill policy, and event hints so Unity can integrate without reading frontend-only state.

The PDF design uses a roadmap-style game screen. The backend now exposes a derived `game_map` object for Unity:

- `game_map.nodes`: subtask checkpoint nodes with status, selected skill, checkpoint status, and normalized map positions.
- `game_map.edges`: route segments between checkpoint nodes.
- `game_map.agent`: avatar name, focused node, character state, and animation hint.
- `game_map.camera`: suggested camera focus for the current node.

## API Surface

```text
POST /api/chat
POST /api/tasks
GET  /api/tasks/{task_id}
GET  /api/skills
GET  /api/skill-library?task_id={task_id}
POST /api/tasks/{task_id}/plan
GET  /api/subtasks/{subtask_id}/recommendations
POST /api/subtasks/{subtask_id}/select-skill
POST /api/subtasks/{subtask_id}/skill-usage
POST /api/subtasks/{subtask_id}/execute
GET  /api/executions/{execution_id}/stream
POST /api/subtasks/{subtask_id}/feedback
POST /api/tasks/{task_id}/final-evaluation
GET  /api/unity/state/{task_id}
GET  /api/unity/manifest
GET  /api/unity/websocket
```

## MVP Boundaries

The MVP intentionally uses deterministic agent execution instead of a real LLM/tool executor. This gives you a stable skeleton first:

- Data contracts are real.
- Execution trace is real.
- Feedback and skill evolution records are real.
- UI flow is real.
- AI generation can later replace `OpenClawEngine._run_execution()` without changing frontend contracts.
