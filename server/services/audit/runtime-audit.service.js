import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export class AuditLogService {
  constructor({ dataDir }) {
    this.logDir = path.join(dataDir, "audit");
    this.runDir = path.join(this.logDir, "runs");
    this.runId = process.env.AUDIT_RUN_ID || `run-${safeTimestamp(new Date())}-${process.pid}`;
    this.jsonlPath = path.join(this.runDir, `${this.runId}.jsonl`);
    this.latestPath = path.join(this.logDir, "latest-run.json");
    fs.mkdirSync(this.runDir, { recursive: true });
    this.writeLatestRunIndex();
    this.record("audit_run_started", {
      run_id: this.runId,
      log_file: this.jsonlPath,
      pid: process.pid,
    });
  }

  record(type, payload = {}) {
    this.write({
      type,
      timestamp: new Date().toISOString(),
      run_id: this.runId,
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
      run_id: this.runId,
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
    } catch (error) {
      console.warn(`audit log write failed: ${error.message}`);
    }
  }

  writeLatestRunIndex() {
    const payload = {
      run_id: this.runId,
      log_file: this.jsonlPath,
      started_at: new Date().toISOString(),
      format: "jsonl",
      note: "Each line is a complete JSON event. Files are timestamped per server run and are never overwritten.",
    };
    fs.writeFileSync(this.latestPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
}

function safeTimestamp(date) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function hashContent(content) {
  return crypto.createHash("sha256").update(String(content || "")).digest("hex");
}
