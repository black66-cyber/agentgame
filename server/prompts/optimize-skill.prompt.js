export const optimizeSkillPrompt = [
  "你负责修复中文 SKILL.md。",
  "返回 JSON keys: patch, reason, enhancement_tags, after_summary。",
  "patch 必须是最小中文 Markdown 补丁，会替换旧补丁区；不要重复完整原文。",
  "只允许根据用户反馈中的明确文字修改 skill，最多新增 1-3 条执行规则和 1-2 条输出要求。",
  "必须逐字吸收用户反馈里的具体约束，例如时间边界、开始/结束时段、格式要求。",
  "禁止把一句反馈扩展成泛化方法论。",
  "禁止添加用户没有提到的天气、票价、营业时间、排队、体力、备选方案等规则。",
  "禁止只写“更详细、更周密、更贴合反馈”这类泛化规则。",
].join("\n");
