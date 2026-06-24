export class PlannerService {
  plan(question) {
    const clean = question.trim();
    if (isPresentationRequest(clean)) {
      return [
        `明确 PPT 主题、受众、页数、风格和交付格式：${clean}`,
        `生成 PPT 大纲、页标题和每页核心信息：${clean}`,
        `生成每页正文、图表或配图建议、演讲备注：${clean}`,
        `生成 PPTX 文件并保存为可下载 Artifact：${clean}`,
        `复核 PPT 是否符合原始目标并返回查看/下载入口：${clean}`,
      ];
    }
    if (isDirectAnswerRequest(clean)) {
      return [
        `生成用户可直接使用的答案：${clean}`,
      ];
    }
    const parts = question
      .split(/[\n。；;]+/)
      .map((part) => part.trim().replace(/^[-*\s]+/, ""))
      .filter((part) => part.length >= 8);
    if (parts.length >= 3) return parts.slice(0, 5).map((part) => `处理用户目标片段：${part}`);
    return [
      `理解原始目标并确认约束：${clean}`,
      `拆解完成这个目标所需的关键步骤：${clean}`,
      `生成面向用户的阶段结果：${clean}`,
      `复核结果是否匹配原始目标：${clean}`,
    ];
  }

  parsePlanText(planText) {
    return planText
      .split("\n")
      .map((line) => line.trim().replace(/^[-*]\s*/, "").replace(/^\d+\.\s*/, ""))
      .filter(Boolean);
  }
}

function isPresentationRequest(question) {
  const lowered = question.toLowerCase();
  return ["ppt", "pptx", "presentation", "slides", "deck", "幻灯", "演示文稿", "汇报"].some((keyword) => lowered.includes(keyword));
}

function isDirectAnswerRequest(question) {
  const lowered = question.toLowerCase();
  return [
    "帮我写",
    "给我写",
    "写一个",
    "推荐",
    "去哪玩",
    "怎么玩",
    "吃什么",
    "路线",
    "攻略",
    "文案",
    "简单",
    "suggest",
    "recommend",
  ].some((keyword) => lowered.includes(keyword));
}
