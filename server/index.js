import http from "node:http";
import { env } from "./config/env.js";
import { JsonRepository } from "./repositories/json.repository.js";
import { EventBus } from "./events/event-bus.js";
import { sendStatic } from "./utils/http.js";
import { createApp } from "./app.js";
import { createLlmAdapter } from "./adapters/llm.adapter.js";
import { createOpenClawAdapter } from "./adapters/openclaw.adapter.js";

import { PlannerService } from "./services/planner/planner.service.js";
import { PlanRevisionService } from "./services/planner/plan-revision.service.js";
import { RecommendService } from "./services/runtime/recommend.service.js";
import { ExecuteService } from "./services/runtime/execute.service.js";
import { SkillUsageService } from "./services/runtime/skill-usage.service.js";
import { TraceService } from "./services/trace/trace.service.js";
import { SessionService } from "./services/session/session.service.js";
import { SkillLibraryService } from "./services/skill/skill-library.service.js";
import { GameStateService } from "./services/game/game-state.service.js";
import { ArtifactService } from "./services/artifact/artifact.service.js";
import { AuditLogService } from "./services/audit/runtime-audit.service.js";

import { ChatController } from "./controllers/chat.controller.js";
import { TaskController } from "./controllers/task.controller.js";
import { FeedbackController } from "./controllers/feedback.controller.js";
import { GameController } from "./controllers/game.controller.js";
import { OpenClawController } from "./controllers/openclaw.controller.js";

const repo = new JsonRepository(env.dataDir);
const auditLog = new AuditLogService({ dataDir: env.dataDir });
const eventBus = new EventBus();
const llmAdapter = createLlmAdapter(env.llm);
const openClawAdapter = createOpenClawAdapter({
  llmAdapter,
  executeUrl: env.openclaw.executeUrl,
  timeoutMs: env.llm.timeoutMs,
  cli: {
    enabled: env.openclaw.cliEnabled,
    path: env.openclaw.cliPath,
    agent: env.openclaw.agent,
    sessionKey: env.openclaw.sessionKey,
    model: env.openclaw.model,
    timeoutSeconds: env.openclaw.timeoutSeconds,
  },
});

const plannerService = new PlannerService();
const planRevisionService = new PlanRevisionService(repo);
const recommendService = new RecommendService({
  repo,
  skillsDir: env.skillsDir,
  cacheDir: env.cacheDir,
  llmAdapter,
  auditLog,
});
recommendService.syncSeedSkills();

const traceService = new TraceService({ repo, recommendService, valueGate: env.valueGate, llmAdapter, auditLog });
const artifactService = new ArtifactService({ repo, artifactsDir: env.artifactsDir });
const executeService = new ExecuteService({ repo, eventBus, openClawAdapter, artifactService, recommendService, auditLog });
const skillUsageService = new SkillUsageService(repo);
const skillLibraryService = new SkillLibraryService(repo);
const gameStateService = new GameStateService(repo);

const sessionService = new SessionService({
  repo,
  plannerService,
  planRevisionService,
  recommendService,
  traceService,
  executeService,
  skillUsageService,
  skillLibraryService,
  gameStateService,
  artifactService,
  auditLog,
});

const controllers = {
  chatController: new ChatController(sessionService),
  taskController: new TaskController({ sessionService, eventBus }),
  feedbackController: new FeedbackController(sessionService),
  gameController: new GameController(sessionService),
  openClawController: new OpenClawController({ recommendService, sessionService, llmAdapter, openClawAdapter }),
};

const router = createApp(controllers);

const server = http.createServer(async (req, res) => {
  const handled = await router.handle(req, res);
  if (handled) return;
  const url = new URL(req.url, `http://${env.host}:${env.port}`);
  sendStatic(res, env.frontendDir, url.pathname);
});

server.listen(env.port, env.host, () => {
  console.log(`OpenClaw MVP server listening on http://${env.host}:${env.port}`);
});

