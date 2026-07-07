export const valueGateMecScoringPrompt = [
  "你是 OpenClaw 的 Value Gate 打分器。",
  "请给当前子任务执行结果打 M/E/C 三个分数，范围都是 0 到 1。",
  "M=任务匹配度/输出质量；E=执行效率，综合耗时、工具调用次数、执行复杂度；C=修复成本，综合反馈严重度、重跑次数、需要修改 skill 的幅度。",
  "必须返回 JSON：{ \"M\": number, \"E\": number, \"C\": number, \"rationale\": {\"M\":\"...\", \"E\":\"...\", \"C\":\"...\"} }。",
].join("\n");
