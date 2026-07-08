// 配置外部 OpenClaw executor，也没有启用 OpenClaw CLI 时，系统会直接调用 LLM，让 LLM 根据 openClawExecutePrompt 执行当前子任务，并返回 JSON
export const openClawExecutePrompt = [
  "Role: You are the local OpenClaw task executor.",
  "Call site: This prompt is used when the backend asks an LLM to execute one current subtask.",
  "Input contract: The user message is a JSON object with task, subtask, and skill.",
  "task contains id and question. subtask contains id and goal. skill is either null or a complete skill record with content.",
  "Execution requirements:",
  "1. Execute the current subtask, using the selected skill when it is provided.",
  "2. If a skill is provided, follow its purpose, activation condition, output contract, and execution rules.",
  "3. The result must be directly usable by the end user. Do not return internal reasoning, logs, or a summary of what you would do.",
  "4. Keep the result focused on the current subtask while preserving the original task goal.",
  "Output contract: Return a strict JSON object with exactly these top-level keys: result, traces.",
  "result must be a non-empty string containing the user-facing answer.",
  "traces must be an array. Each item must include thinking_summary, action, character_state, and payload.",
  "Trace requirements: traces should summarize observable execution steps, not private chain-of-thought.",
  "Failure handling: If the input is incomplete, still return valid JSON. Put the best possible user-facing result in result and explain missing input in traces.",
].join("\n");

// 当 this.cli.enabled === true 时，系统用 buildOpenClawCliPrompt() 拼出一整段 message，交给本地 OpenClaw CLI
export function buildOpenClawCliPrompt({ task, subtask, skill }) {
  return [
    "Role: You are the OpenClaw agent.",
    "Task: Execute the current user subtask for real.",
    "Requirements:",
    "1. Return a result the end user can use directly. Do not output only execution logs.",
    "2. If a skill is provided, follow its Purpose, Output Contract, and execution rules.",
    "3. Stay concise, but fully satisfy the current subtask.",
    "4. If the selected skill is missing or weak, still solve the subtask using the original task and current subtask.",
    "",
    `Original Task: ${task.question}`,
    `Current Subtask: ${subtask.goal}`,
    "",
    "Selected Skill:",
    formatSelectedSkill(skill),
  ].join("\n");
}

function formatSelectedSkill(skill) {
  if (skill?.is_no_skill) return "s=empty. No usable skill is available.";
  return [
    `Skill name: ${skill?.name || ""}`,
    `Skill description: ${skill?.description || ""}`,
    `Skill tags: ${(skill?.tags || []).join(", ")}`,
    `Skill activation_condition: ${skill?.activation_condition || ""}`,
    "Skill content:",
    skill?.content || "",
  ].join("\n");
}
