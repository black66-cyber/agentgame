# PDF Design Alignment

Source design file:

```text
/Users/brq/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files/wxid_ec7w0vsl4qkw12_b71b/temp/drag/2.1.pdf
```

The PDF shows a mobile, game-like OpenClaw flow:

- User submits a task Q.
- The system builds an execution plan and lets the user review or continue.
- The main experience becomes a roadmap/map screen with an agent avatar moving through checkpoints.
- Each checkpoint represents execution progress for a subtask.
- Review Execution appears as a checkpoint modal with completed tasks and next-step readiness.
- Skill Library has categories: Your Skill, Core, Less Used, Locked.
- Skill detail includes Steps, Workflow, and Metrics such as Success Rate, Stability, and Avg. Runtime.
- The final result is delivered as an agent response after the map/task path completes.

Implemented mapping:

```text
PDF Build Plan -> Edit Execution Plan + PlanRevision
PDF Skill choice -> Top-3 Skill Cards + Edit Skill Usage
PDF Review Execution -> Checkpoint + Feedback + Refinement Instructions
PDF Skill Upgrade -> SkillUpgradeEvent before/after/reason/source feedback
PDF Skill Library -> Frontend Skill Library + metrics API
PDF roadmap -> backend unity_state.game_map
```

Unity-ready backend fields:

```text
GET /api/unity/state/{task_id}

schema_version
progress
current_subtask
execution
character_state
last_action
checkpoint
skill_usage_policy
game_map
unity_events
```

