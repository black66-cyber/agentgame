import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { env } from "../../../server/config/env.js";
import { createLlmAdapter } from "../../../server/adapters/llm.adapter.js";
import { JsonRepository } from "../../../server/repositories/json.repository.js";
import { RecommendService, NO_SKILL_ID } from "../../../server/services/runtime/recommend.service.js";

// A small acceptance suite for the two-stage recommender. It deliberately uses
// global seed Skills, so a result shows whether a task can be retrieved before
// a task workspace has been created.
const cases = [
  {
    name: "code implementation",
    goal: "为现有 Express 后端新增带鉴权的 CRUD API，修改代码并补充测试。",
    expected: "skill_003_code_implementation",
  },
  {
    name: "local recommendation",
    goal: "请给我上海郊区周末一日游路线，适合情侣，下午出发并尽量靠近商圈。",
    expected: "skill_005_local_recommendation",
  },
  {
    name: "presentation brief",
    goal: "为 AI 教育产品制作融资路演 PPT；先明确受众、页数、风格和交付格式。",
    expected: "skill_006_ppt_brief",
  },
  {
    name: "structured output",
    goal: "把三份访谈记录整理为 JSON，按主题输出摘要、决策和待办事项。",
    expected: "skill_002_structured_output",
  },
  {
    name: "no procedural skill",
    goal: "解释量子纠缠的物理原理，并列举两项支持它的经典实验。",
    expected: NO_SKILL_ID,
  },
];

const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentgame-skill-reco-"));
try {
  const repo = new JsonRepository(path.join(root, "data"));
  const configuredLlm = createLlmAdapter(env.llm);
  const useMockLlm = process.env.SKILL_RECO_MOCK_LLM === "true";
  // This validates the second-stage prompt/input/output wiring without sending
  // internal Skill documents to an external endpoint.
  const llmAdapter = useMockLlm ? {
    status: () => ({ provider: "structural-mock", enabled: true, model: "local" }),
    async generateJson({ input, fallback }) {
      assert.ok(input.candidates.every((candidate) => typeof candidate.complete_skill_document === "string" && candidate.complete_skill_document.length > 0));
      assert.ok(input.candidates.every((candidate) => Number.isFinite(candidate.user_evidence.U) && Number.isFinite(candidate.user_evidence.n_positive)));
      return {
        used_llm: true,
        data: {
          ranked_skill_ids: input.candidates.map((candidate) => candidate.id),
          rationale_by_id: Object.fromEntries(input.candidates.map((candidate) => [candidate.id, "Mock reranker verified the complete Skill document and user evidence payload."])),
          no_skill_recommended: false,
        },
      };
    },
  } : configuredLlm;
  const recommendService = new RecommendService({
    repo,
    skillsDir: env.skillsDir,
    cacheDir: path.join(root, "cache"),
    llmAdapter,
  });
  recommendService.syncSeedSkills();

  const results = [];
  for (const item of cases) {
    const retrieved = recommendService.retrieveCandidates(item.goal, { candidateLimit: 12 });
    const ranked = await recommendService.recommendWithLlm(item.goal, { limit: 3, candidateLimit: 12 });
    const candidateIds = retrieved.map(({ skill }) => skill.id);
    const rankedIds = ranked.map((skill) => skill.id);
    const top1 = rankedIds[0] || null;
    const retrievalPass = item.expected === NO_SKILL_ID ? candidateIds.length === 0 : candidateIds.includes(item.expected);
    const rankingPass = top1 === item.expected;
    const rerankPass = item.expected === NO_SKILL_ID
      ? candidateIds.length === 0 && top1 === NO_SKILL_ID
      : ranked[0]?.rerank_source === "llm";
    results.push({
      case: item.name,
      expected: item.expected,
      retrieved: candidateIds,
      ranked: rankedIds,
      top1,
      rerank_source: ranked[0]?.rerank_source || "no_candidate",
      rerank_pass: rerankPass,
      retrieval_pass: retrievalPass,
      ranking_pass: rankingPass,
    });
    assert.equal(retrievalPass, true, `${item.name}: expected Skill was not retrieved`);
    assert.equal(rankingPass, true, `${item.name}: unexpected top-1 Skill`);
    assert.equal(rerankPass, true, `${item.name}: LLM reranker was not used`);
  }
  console.log(JSON.stringify({ llm: llmAdapter.status(), results }, null, 2));
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
