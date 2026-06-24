export function toUnityManifest() {
  return {
    schema_version: "unity_manifest.v1",
    state_endpoint: "/api/unity/state/{task_id}",
    event_types: ["subtask_status", "execution_status", "character_state", "skill_upgrade_available"],
    game_map_schema: "unity_game_map.v1",
    game_map: {
      theme: "roadmap",
      node_types: ["subtask_checkpoint"],
      edge_types: ["route"],
      visual_states: ["active", "completed", "review", "locked", "disabled"],
      agent_avatar: "blue_agent_car",
    },
    character_states: ["idle", "thinking_to_selecting", "selecting_to_preparing", "executing", "reviewing_to_done"],
  };
}

