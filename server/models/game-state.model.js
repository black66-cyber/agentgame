export function createUnityState({ task, progress, currentSubtask, execution, characterState, lastAction, checkpoint, skillUsagePolicy, gameMap, unityEvents }) {
  return {
    schema_version: "unity_state.v1",
    task_id: task.id,
    task_status: task.status,
    progress,
    current_subtask: currentSubtask,
    execution,
    character_state: characterState,
    last_action: lastAction,
    checkpoint,
    skill_usage_policy: skillUsagePolicy,
    game_map: gameMap,
    unity_events: unityEvents,
  };
}

