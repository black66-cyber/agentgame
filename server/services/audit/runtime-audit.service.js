import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class AuditLogService {
  constructor({ dataDir }) {
    this.logDir = path.join(dataDir, "audit");
    this.jsonlPath = path.join(this.logDir, "events.jsonl");
    this.markdownPath = path.join(this.logDir, "runtime-audit.md");
    fs.mkdirSync(this.logDir, { recursive: true });
    if (!fs.existsSync(this.markdownPath)) {
      fs.writeFileSync(this.markdownPath, "# Runtime Audit Log\n\n", "utf8");
    }
    if (!fs.existsSync(this.jsonlPath)) fs.writeFileSync(this.jsonlPath, "", "utf8");
  }

  record(type, payload = {}) {
    this.write({
      type,
      timestamp: new Date().toISOString(),
      ...payload,
    });
  }

  recordUserInteraction(action, payload = {}) {
    this.record("user_interaction", { action, ...payload });
  }

  recordExecution(action, payload = {}) {
    this.record("execution_log", { action, ...payload });
  }

  recordSkillFileChange({ action, filePath, beforeContent = "", afterContent = "", ...payload }) {
    const beforeHash = hashContent(beforeContent);
    const afterHash = hashContent(afterContent);
    if (beforeHash === afterHash) return;
    this.write({
      type: "skill_file_change",
      timestamp: new Date().toISOString(),
      action,
      file_path: filePath,
      before_hash: beforeHash,
      after_hash: afterHash,
      before_size: Buffer.byteLength(beforeContent || "", "utf8"),
      after_size: Buffer.byteLength(afterContent || "", "utf8"),
      before_content: beforeContent || "",
      after_content: afterContent || "",
      ...payload,
    });
  }

  write(event) {
    try {
      fs.appendFileSync(this.jsonlPath, `${JSON.stringify(event)}\n`, "utf8");
      fs.appendFileSync(this.markdownPath, markdownEvent(event), "utf8");
    } catch (error) {
      console.warn(`audit log write failed: ${error.message}`);
    }
  }
}

function markdownEvent(event) {
  const title = `## ${event.timestamp} - ${event.type}`;
  if (event.type === "skill_file_change") {
    const meta = omit(event, ["before_content", "after_content"]);
    return `${title}\n\n${jsonBlock(meta)}\n\n### Before\n\n${textBlock(event.before_content || "")}\n\n### After\n\n${textBlock(event.after_content || "")}\n\n`;
  }
  return `${title}\n\n${jsonBlock(event)}\n\n`;
}

function jsonBlock(value) {
  const text = JSON.stringify(value, null, 2);
  const fence = fenceFor(text);
  return `${fence}json\n${text}\n${fence}\n`;
}

function textBlock(value) {
  const text = String(value || "");
  const fence = fenceFor(text);
  return `${fence}text\n${text}\n${fence}\n`;
}

function fenceFor(text) {
  const matches = String(text || "").match(/`{3,}/g) || [];
  const max = matches.reduce((size, match) => Math.max(size, match.length), 2);
  return "`".repeat(max + 1);
}

function hashContent(content) {
  return crypto.createHash("sha256").update(String(content || "")).digest("hex");
}

function omit(source, keys) {
  const blocked = new Set(keys);
  return Object.fromEntries(Object.entries(source).filter(([key]) => !blocked.has(key)));
}
