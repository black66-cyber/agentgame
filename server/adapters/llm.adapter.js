export class LlmAdapter {
  constructor(config) {
    this.config = config;
  }

  status() {
    const enabled = this.isEnabled();
    return {
      provider: this.config.provider,
      enabled,
      model: enabled ? this.config.model : "local-deterministic",
      base_url: enabled ? this.config.baseUrl : "",
      endpoint: enabled ? `${this.config.baseUrl}/chat/completions` : "",
      has_api_key: Boolean(this.config.apiKey),
    };
  }

  isEnabled() {
    return this.config.provider !== "local" && Boolean(this.config.apiKey) && Boolean(this.config.baseUrl) && Boolean(this.config.model);
  }

  async generateText({ purpose, system, prompt, temperature = 0.2, fallback = "" }) {
    if (!this.isEnabled()) {
      return { used_llm: false, provider: "local", text: await valueOf(fallback), usage: { input: 0, output: 0, total: 0 } };
    }

    try {
      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(this.requestBody({
          messages: [
            { role: "system", content: system },
            { role: "user", content: prompt },
          ],
          temperature,
        })),
        signal: timeoutSignal(this.config.timeoutMs),
      });
      if (!response.ok) throw new Error(`LLM ${response.status}: ${await response.text()}`);
      const payload = await response.json();
      const usage = payload.usage || {};
      return {
        used_llm: true,
        provider: this.config.provider,
        model: this.config.model,
        purpose,
        text: extractResponseText(payload),
        usage: {
          input: Number(usage.prompt_tokens || usage.input_tokens || usage.input || 0),
          output: Number(usage.completion_tokens || usage.output_tokens || usage.output || 0),
          total: Number(usage.total_tokens || usage.total || 0),
        },
        tool_calls: payload.choices?.[0]?.message?.tool_calls || [],
        tool_call_count: payload.choices?.[0]?.message?.tool_calls?.length || 0,
        raw: payload,
      };
    } catch (error) {
      return {
        used_llm: false,
        provider: this.config.provider,
        model: this.config.model,
        purpose,
        error: error.message,
        text: await valueOf(fallback),
        usage: { input: 0, output: 0, total: 0 },
      };
    }
  }

  requestBody({ messages, temperature }) {
    const body = {
      model: this.config.model,
      messages,
      temperature,
    };
    const maxTokens = Number(this.config.maxTokens || 0);
    if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = maxTokens;
    return body;
  }

  async generateJson({ purpose, system, input, fallback }) {
    if (!this.isEnabled()) {
      return { used_llm: false, provider: "local", data: await valueOf(fallback) };
    }

    try {
      const response = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(this.requestBody({
          messages: [
            { role: "system", content: `${system}\n\nReturn strict JSON only. Do not wrap it in markdown.` },
            { role: "user", content: JSON.stringify(input, null, 2) },
          ],
          temperature: 0.2,
        })),
        signal: timeoutSignal(this.config.timeoutMs),
      });
      if (!response.ok) throw new Error(`LLM ${response.status}: ${await response.text()}`);
      const payload = await response.json();
      const text = extractResponseText(payload);
      return {
        used_llm: true,
        provider: this.config.provider,
        model: this.config.model,
        purpose,
        data: parseJsonOrThrow(text),
      };
    } catch (error) {
      return {
        used_llm: false,
        provider: this.config.provider,
        model: this.config.model,
        purpose,
        error: error.message,
        data: await valueOf(fallback),
      };
    }
  }
}

function timeoutSignal(timeoutMs) {
  const ms = Number(timeoutMs);
  return Number.isFinite(ms) && ms > 0 ? AbortSignal.timeout(ms) : undefined;
}

export function createLlmAdapter(config) {
  return new LlmAdapter(config);
}

async function valueOf(value) {
  return typeof value === "function" ? value() : value;
}

function parseJsonOrThrow(text) {
  const clean = String(text || "").trim().replace(/^```json\s*/i, "").replace(/^```\s*/i, "").replace(/```$/i, "").trim();
  return JSON.parse(clean);
}

function extractResponseText(payload) {
  const chatText = payload.choices?.[0]?.message?.content;
  if (chatText) return chatText;
  if (payload.output_text) return payload.output_text;
  const parts = [];
  for (const item of payload.output || []) {
    for (const content of item.content || []) {
      if (content.type === "output_text" || content.type === "text") parts.push(content.text);
    }
  }
  return parts.join("\n");
}
