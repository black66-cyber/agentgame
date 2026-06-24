# Unity Visualizer MVP

Unity is a visualization client in this MVP. It does not run the agent. It polls the backend state endpoint and maps OpenClaw states to character animation states.

Backend endpoint:

```text
GET http://127.0.0.1:8787/api/unity/state/{task_id}
GET http://127.0.0.1:8787/api/unity/manifest
```

Returned shape:

```json
{
  "schema_version": "unity_state.v1",
  "task_id": "task_xxx",
  "task_status": "running",
  "progress": { "current_index": 0, "total": 4, "percent": 25 },
  "current_subtask": {},
  "execution": {},
  "character_state": "executing",
  "last_action": "Agent 使用某个 skill 执行子任务",
  "checkpoint": {},
  "skill_usage_policy": {},
  "game_map": {
    "schema_version": "unity_game_map.v1",
    "theme": "roadmap",
    "nodes": [],
    "edges": [],
    "agent": {},
    "camera": {}
  },
  "unity_events": []
}
```

Unity integration notes:

- Use `game_map.nodes` to render roadmap checkpoints.
- Use `game_map.edges` to draw route segments.
- Move the avatar named by `game_map.agent.avatar` toward `game_map.agent.focus_node_id`.
- Map `game_map.agent.animation_hint` to Animator states such as `parked`, `thinking`, `select_skill`, `drive_route`, and `checkpoint_complete`.

Use `Assets/Scripts/OpenClawStatePoller.cs` in a Unity scene, then bind `character_state` to Animator parameters.
