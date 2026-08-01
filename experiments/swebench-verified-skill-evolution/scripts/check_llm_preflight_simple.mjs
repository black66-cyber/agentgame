#!/usr/bin/env node
import { performance } from "node:perf_hooks";

configureEnvironmentFromArgs();
const { env } = await import("../../../server/config/env.js");
const { createLlmAdapter } = await import("../../../server/adapters/llm.adapter.js");

const repeat = Math.max(1, Number(arg("--repeat") || 1));
const minSuccesses = Math.max(1, Number(arg("--min-successes") || repeat));
const delayMs = Math.max(0, Number(arg("--delay-ms") || 1000));
const previewChars = Math.max(0, Number(arg("--preview-chars") || 300));
const expected = String(arg("--expect") || "OK").trim();
const prompt = String(arg("--prompt") || `Reply with exactly: ${expected}`);
const adapter = createLlmAdapter(env.llm);

printConfig("simple");
if (!adapter.isEnabled()) {
  console.error("[llm-preflight] disabled: configure LLM_PROVIDER, LLM_BASE_URL, LLM_MODEL, and LLM_API_KEY/OPENAI_API_KEY.");
  process.exit(2);
}

let successes = 0;
const attempts = [];
for (let i = 1; i <= repeat; i += 1) {
  const started = performance.now();
  console.log(`[llm-preflight] simple attempt=${i}/${repeat} start`);
  const result = await adapter.generateText({
    purpose: "swebench_llm_preflight_simple",
    system: "You are a concise assistant. Follow the user's output instruction exactly.",
    prompt,
    temperature: 0,
    fallback: "",
  });
  const seconds = Number(((performance.now() - started) / 1000).toFixed(2));
  const text = String(result.text || "").trim();
  const ok = Boolean(result.used_llm) && (!expected || text === expected || text.includes(expected));
  if (ok) successes += 1;
  const record = {
    attempt: i,
    seconds,
    ok,
    used_llm: Boolean(result.used_llm),
    error: result.error || null,
    text_preview: text.slice(0, previewChars),
    usage: result.usage || null,
  };
  attempts.push(record);
  console.log(JSON.stringify(record));
  if (i < repeat && delayMs > 0) await delay(delayMs);
}

const summary = { mode: "simple", repeat, min_successes: minSuccesses, successes, passed: successes >= minSuccesses };
console.log("[llm-preflight] summary " + JSON.stringify(summary));
process.exit(summary.passed ? 0 : 1);

function configureEnvironmentFromArgs() {
  setEnvFromArg("--provider", "LLM_PROVIDER");
  setEnvFromArg("--base-url", "LLM_BASE_URL");
  setEnvFromArg("--model", "LLM_MODEL");
  setEnvFromArg("--timeout-ms", "LLM_TIMEOUT_MS");
  setEnvFromArg("--max-tokens", "LLM_MAX_TOKENS");
  const apiKeyEnv = arg("--api-key-env");
  if (apiKeyEnv) {
    const key = process.env[apiKeyEnv];
    if (!key) throw new Error(`--api-key-env ${apiKeyEnv} is not set in the environment`);
    process.env.LLM_API_KEY = key;
  }
}

function setEnvFromArg(name, envName) {
  const value = arg(name);
  if (value !== null && value !== undefined && value !== "") process.env[envName] = value;
}

function printConfig(mode) {
  console.log("[llm-preflight] config " + JSON.stringify({
    mode,
    provider: env.llm.provider,
    baseUrl: env.llm.baseUrl,
    model: env.llm.model,
    timeoutMs: env.llm.timeoutMs,
    maxTokens: env.llm.maxTokens || null,
    hasApiKey: Boolean(env.llm.apiKey),
  }));
}

function arg(name) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : null;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
