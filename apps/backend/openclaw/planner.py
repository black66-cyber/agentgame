from __future__ import annotations

import re


class TaskPlanner:
    def plan(self, question: str) -> list[str]:
        question = question.strip()
        pieces = self._split_question(question)
        if _is_direct_answer_request(question):
            return [
                f"明确用户需求与限制：{question}",
                f"生成用户可直接使用的答案：{question}",
            ]
        if len(pieces) >= 3:
            return [f"处理用户目标片段：{piece}" for piece in pieces[:5]]
        return [
            f"理解原始目标并确认约束：{question}",
            f"拆解完成这个目标所需的关键步骤：{question}",
            f"生成面向用户的阶段结果：{question}",
            f"复核结果是否匹配原始目标：{question}",
        ]

    def _split_question(self, question: str) -> list[str]:
        rough = re.split(r"[\n。；;]+", question)
        cleaned = [item.strip(" -\t\r") for item in rough if len(item.strip()) >= 8]
        return cleaned


def _is_direct_answer_request(question: str) -> bool:
    lowered = question.lower()
    keywords = [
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
    ]
    return any(keyword in lowered for keyword in keywords)
