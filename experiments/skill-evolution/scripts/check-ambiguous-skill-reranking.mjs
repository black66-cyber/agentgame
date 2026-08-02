import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "../../../server/config/env.js";
import { createLlmAdapter } from "../../../server/adapters/llm.adapter.js";
import { JsonRepository } from "../../../server/repositories/json.repository.js";
import { RecommendService } from "../../../server/services/runtime/recommend.service.js";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentgame-ambiguous-reco-"));
try {
  const repo = new JsonRepository(path.join(root, "data"));
  const now = new Date().toISOString();
  const skills = [
    {
      id: "synthetic_presentation_general",
      name: "General Presentation Workflow",
      description: "Plan and draft a coherent presentation.",
      tags: ["presentation", "ppt", "slides", "planning"],
      activation_condition: "Use for general presentation planning or slide drafting.",
      content: `# General Presentation Workflow
## Purpose
Plan a coherent slide deck.
## Steps
1. Identify audience and objective.
2. Draft a slide-by-slide story.
3. Review narrative flow.
## Output Contract
Return a deck plan and slide titles.
## Verification
Check that the narrative is coherent.`,
    },
    {
      id: "synthetic_presentation_outline",
      name: "Presentation Outline Specialist",
      description: "Create detailed slide outlines and speaker notes.",
      tags: ["presentation", "ppt", "slides", "outline", "speaker_notes"],
      activation_condition: "Use when the task requires a presentation outline, slide content plan, or speaker notes.",
      content: `# Presentation Outline Specialist
## Purpose
Create a detailed slide outline for a presentation.
## Steps
1. Convert the topic into a narrative arc.
2. Define every slide title, key message, and speaker note.
3. Suggest charts where useful.
## Output Contract
Return Markdown containing titles, slide bullets, chart suggestions, and speaker notes.
## Verification
Check every requested slide has a title and note.
## Limitation
This Skill does not create or export a PPTX file.`,
    },
    {
      id: "synthetic_pptx_delivery",
      name: "PPTX Deck Production and Delivery",
      description: "Build a downloadable PPTX deck with slide content, chart guidance, and speaker notes.",
      tags: ["presentation", "ppt", "pptx", "slides", "artifact", "export", "visual", "speaker_notes"],
      activation_condition: "Use when a presentation must be produced and delivered as a downloadable PPTX artifact.",
      content: `# PPTX Deck Production and Delivery
## Purpose
Produce a complete presentation and deliver it as a downloadable PPTX artifact.
## Pre-Checks
Confirm audience, slide count, theme, and required delivery format.
## Steps
1. Create a narrative structure matching the requested slide count.
2. Write each slide's title, concise body, visual or chart specification, and speaker notes.
3. Generate the PPTX file with the presentation artifact tool.
4. Verify the artifact is downloadable and opens as a PPTX.
## Output Contract
Return the downloadable PPTX file together with a concise summary of the slide structure.
## Verification
Verify the exact slide count, requested chart guidance, speaker notes, and the downloadable PPTX delivery.`,
    },
  ].map((skill) => ({
    ...skill,
    version: 1,
    scope: "global_seed",
    origin: "synthetic_evaluation",
    status: "active",
    skill_type: "user_task",
    recommended_for_user_tasks: true,
    location: `synthetic://${skill.id}`,
    created_at: now,
    updated_at: now,
  }));
  for (const skill of skills) repo.upsert("skills", skill);

  // The outline Skill has stronger historical evidence, but it cannot satisfy
  // the current hard requirement: producing a downloadable PPTX artifact.
  for (let index = 0; index < 8; index += 1) {
    repo.upsert("feedback", {
      id: `historical-outline-${index}`,
      subtask_id: `historical-subtask-${index}`,
      selected_skill_id: "synthetic_presentation_outline",
      accepted: true,
    });
  }

  const recommender = new RecommendService({
    repo,
    skillsDir: path.join(root, "unused-skills"),
    cacheDir: path.join(root, "cache"),
    llmAdapter: createLlmAdapter(env.llm),
  });
  const goal = "请为 AI 教育产品创建一份可下载的 10 页融资路演 PPTX，包含每页内容、图表建议和讲者备注，最后导出 PPTX 文件。";
  const retrieved = recommender.retrieveCandidates(goal, { limit: 12 });
  const ranked = await recommender.recommendWithLlm(goal, { limit: 3, candidateLimit: 12 });

  assert.deepEqual(retrieved.map(({ skill }) => skill.id).sort(), skills.map((skill) => skill.id).sort(), "all three relevant Skills should be retrieved");
  assert.equal(ranked[0]?.rerank_source, "llm", "the live LLM reranker must be used");
  assert.equal(ranked[0]?.id, "synthetic_pptx_delivery", "the delivery Skill must outrank the historically preferred outline Skill");

  console.log(JSON.stringify({
    goal,
    retrieved: retrieved.map(({ skill, match }) => ({ id: skill.id, keyword_match: match.m, user_evidence: recommender.positiveUserEvidence(skill.id) })),
    ranked: ranked.map((skill) => ({ id: skill.id, reason: skill.recommendation_reason, rerank_source: skill.rerank_source })),
  }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
