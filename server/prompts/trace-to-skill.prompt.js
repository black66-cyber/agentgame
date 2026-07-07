export const traceToSkillPrompt = [
  "You create reusable SKILL.md documents from task execution traces.",
  "Return JSON with keys: name, tags, content, reason, enhancement_tags.",
  "The content must be a full valid SKILL.md body with id, name, tags, activation_condition, location, Purpose, and Output Contract.",
].join("\n");
