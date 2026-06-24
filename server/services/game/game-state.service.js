import { createUnityState } from "../../models/game-state.model.js";

export class GameStateService {
  constructor(repo) {
    this.repo = repo;
  }

  unityState(taskId, taskDetail) {
    const { task, subtasks } = taskDetail;
    const current = subtasks.length ? subtasks[Math.min(task.current_subtask_index || 0, subtasks.length - 1)] : null;
    const execution = current?.execution_id ? this.repo.get("executions", current.execution_id) : null;
    const traces = execution ? this.repo.allBy("traces", "execution_id", execution.id).sort((a, b) => a.step_index - b.step_index) : [];
    const lastTrace = traces.at(-1);
    const progress = {
      current_index: task.current_subtask_index || 0,
      total: subtasks.length,
      percent: subtasks.length ? Math.round((((task.current_subtask_index || 0) + 1) / subtasks.length) * 10000) / 100 : 0,
    };
    return createUnityState({
      task,
      progress,
      currentSubtask: current,
      execution,
      characterState: lastTrace?.character_state || "idle",
      lastAction: lastTrace?.action || "等待任务开始",
      checkpoint: current?.checkpoint || {},
      skillUsagePolicy: current?.skill_usage_policy || {},
      gameMap: this.gameMap(task, subtasks, current, lastTrace),
      unityEvents: this.unityEvents(taskId, current, execution, lastTrace),
    });
  }

  gameMap(task, subtasks, current, lastTrace) {
    const nodes = [];
    const edges = [];
    let previous = null;
    for (const [index, subtask] of subtasks.entries()) {
      const nodeId = `node_${subtask.id}`;
      nodes.push({
        id: nodeId,
        subtask_id: subtask.id,
        type: "subtask_checkpoint",
        index: subtask.index,
        label: `Subtask ${subtask.index}`,
        goal: subtask.goal,
        status: subtask.status,
        selected_skill_id: subtask.selected_skill_id,
        checkpoint_status: subtask.checkpoint?.status || "unknown",
        position: { x: index % 2 === 0 ? 0.25 : 0.72, y: Math.round((index / Math.max(subtasks.length - 1, 1)) * 1000) / 1000 },
        visual_state: nodeVisualState(subtask.status, current?.id === subtask.id),
      });
      if (previous) edges.push({ from: previous, to: nodeId, type: "route", status: subtask.status === "completed" ? "completed" : "pending" });
      previous = nodeId;
    }
    const focusNodeId = current ? `node_${current.id}` : nodes[0]?.id || null;
    const characterState = lastTrace?.character_state || "idle";
    return {
      schema_version: "unity_game_map.v1",
      theme: "roadmap",
      nodes,
      edges,
      agent: { avatar: "blue_agent_car", focus_node_id: focusNodeId, character_state: characterState, animation_hint: animationHint(characterState) },
      camera: { mode: "follow_current_node", focus_node_id: focusNodeId },
    };
  }

  unityEvents(taskId, current, execution, lastTrace) {
    const events = [];
    if (current) events.push({ type: "subtask_status", value: current.status, subtask_id: current.id });
    if (execution) events.push({ type: "execution_status", value: execution.status, execution_id: execution.id });
    if (lastTrace) events.push({ type: "character_state", value: lastTrace.character_state, trace_id: lastTrace.id });
    if (this.repo.allBy("skill_upgrade_events", "task_id", taskId).length) events.push({ type: "skill_upgrade_available", value: true });
    return events;
  }
}

function nodeVisualState(status, isCurrent) {
  if (isCurrent && ["running", "skill_selection", "waiting_feedback"].includes(status)) return "active";
  if (status === "completed") return "completed";
  if (status === "waiting_feedback") return "review";
  if (status === "superseded") return "disabled";
  return "locked";
}

function animationHint(characterState) {
  return {
    idle: "parked",
    thinking_to_selecting: "thinking",
    selecting_to_preparing: "select_skill",
    executing: "drive_route",
    reviewing_to_done: "checkpoint_complete",
  }[characterState] || "idle";
}

