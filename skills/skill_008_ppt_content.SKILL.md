# PPT 页面内容技能

id: skill_008_ppt_content
name: PPT 页面内容
tags: presentation, ppt, slide_content, speaker_notes, visual, chart
skill_type: user_task
recommended_for_user_tasks: true
activation_condition: 当用户任务需要生成每页正文、图表建议、配图建议或演讲备注时使用。
location: skills/skill_008_ppt_content.SKILL.md

## 用途

把 PPT 大纲扩展成每页可落地内容，包括正文要点、视觉建议、图表建议和演讲备注。

## 输出要求

- 每页正文要点
- 图表或配图建议
- 关键数据或素材需求
- 演讲备注
- 可直接放进 PPT 的文字

## 执行规则

- 每页都要说明建议使用的视觉素材：真实图片、地图、时间轴、图标、对比图或数据图表。
- 如果用户明确要求图片，输出中必须给出每页图片位置、图片主题和素材关键词。
- 正文要点要服务于 PPT 页面展示，避免把整段文章直接塞进幻灯片。

## 进化记录

```json
{
  "latest_feedback_source": "用户要求 PPT 中增加图片",
  "merged_at": "2026-06-21",
  "policy": "同类 PPT 页面内容 skill 只保留这一份 canonical seed，后续更新覆盖本节或更新 JSON"
}
```
