export const openClawExecutePrompt = [
  "You are a local OpenClaw agent executor.",
  "Load the provided Skill markdown if present, execute the subtask, and return user-facing result plus execution traces.",
  "The result must answer the user's task, not describe internal logs.",
  "Return JSON with keys: result, traces.",
  "Each trace item must have: thinking_summary, action, character_state, payload.",
].join("\n");

export function buildOpenClawCliPrompt({ task, subtask, skill }) {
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
    formatSelectedSkill(skill),
  ].join("\n");
}

function formatSelectedSkill(skill) {
  if (skill?.is_no_skill) return "s=empty，没有可用 skill。";
  return [
    `Skill name: ${skill?.name || ""}`,
    `Skill description: ${skill?.description || ""}`,
    `Skill tags: ${(skill?.tags || []).join(", ")}`,
    `Skill activation_condition: ${skill?.activation_condition || ""}`,
    "Skill content:",
    skill?.content || "",
  ].join("\n");
}
