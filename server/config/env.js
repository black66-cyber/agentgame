import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverRoot = path.resolve(__dirname, "..");
const projectRoot = path.resolve(serverRoot, "..");
loadDotEnv(path.join(serverRoot, ".env"));

export const env = {
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.PORT || 8787),
  projectRoot,
  serverRoot,
  dataDir: resolveConfiguredPath(process.env.DATA_DIR, path.join(serverRoot, "data"), projectRoot),
  artifactsDir: resolveConfiguredPath(process.env.ARTIFACTS_DIR, path.join(serverRoot, "artifacts"), projectRoot),
  frontendDir: path.join(projectRoot, "apps", "frontend"),
  skillsDir: resolveConfiguredPath(process.env.SKILLS_DIR, path.join(projectRoot, "skills"), projectRoot),
  cacheDir: resolveConfiguredPath(process.env.CACHE_DIR, path.join(projectRoot, "cache"), projectRoot),
  skillEvolutionEnabled: String(process.env.SKILL_EVOLUTION_ENABLED || "true").toLowerCase() !== "false",
  llm: {
    provider: process.env.LLM_PROVIDER || "local",
    apiKey: process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
    baseUrl: (process.env.LLM_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, ""),
    model: process.env.LLM_MODEL || process.env.OPENAI_MODEL || "gpt-4.1-mini",
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 0),
    maxTokens: Number(process.env.LLM_MAX_TOKENS || 0),
  },
  openclaw: {
    executeUrl: process.env.OPENCLAW_EXECUTE_URL || "",
    cliEnabled: String(process.env.OPENCLAW_CLI_ENABLED || "false").toLowerCase() === "true",
    cliPath: process.env.OPENCLAW_CLI_PATH || "openclaw",
    agent: process.env.OPENCLAW_AGENT || "main",
    sessionKey: process.env.OPENCLAW_SESSION_KEY || "agent:main:openclaw-mvp",
    model: process.env.OPENCLAW_MODEL || "",
    timeoutSeconds: Number(process.env.OPENCLAW_TIMEOUT_SECONDS || 0),
  },
  valueGate: {
    alpha: Number(process.env.VALUE_ALPHA || 1),
    epsilon: Number(process.env.VALUE_EPSILON || process.env.VALUE_EPSILON_PHI || 1e-6),
    epsilonPatch: Number(process.env.VALUE_EPSILON_PATCH || process.env.VALUE_EPSILON_PHI || 0.02),
    delta: Number(process.env.VALUE_DELTA || 0.62),
  },
};

function resolveConfiguredPath(value, fallback, projectRoot) {
  if (!value) return fallback;
  return path.isAbsolute(value) ? value : path.resolve(projectRoot, value);
}

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, "utf8").split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const [key, ...valueParts] = trimmed.split("=");
    if (process.env[key] === undefined) process.env[key] = valueParts.join("=").trim();
  }
}
