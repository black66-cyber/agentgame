#!/usr/bin/env node
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const input = path.resolve(requiredArg("input"));
const output = path.resolve(requiredArg("output"));
const skillPath = path.resolve(requiredArg("skill"));
const arm = readArg("arm") || "evolution";
const round = Number(readArg("round") || 1);
const skillVersion = Number(readArg("skill-version") || round);
const skill = fs.readFileSync(skillPath, "utf8");
const skillHash = sha256(skill);
const rows = fs.readFileSync(input, "utf8").trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);

const systemMessage = {
  role: "system",
  content: [
    "You are evaluated on learning and applying the information contained in the conversation context.",
    "Use the following external Skill as a reusable procedure. The conversation remains the source of task-specific facts; never replace it with memorized entities.",
    "",
    "<EXTERNAL_SKILL>",
    skill,
    "</EXTERNAL_SKILL>",
  ].join("\n"),
};

const exported = rows.map((row) => ({
  ...row,
  messages: [systemMessage, ...(row.messages || [])],
  metadata: {
    ...(row.metadata || {}),
    experiment_arm: arm,
    experiment_round: round,
    evaluation_only: true,
    skill_version: skillVersion,
    skill_sha256: skillHash,
  },
}));

fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${exported.map((row) => JSON.stringify(row)).join("\n")}\n`);
console.log(JSON.stringify({ input, output, arm, round, tasks: exported.length, skill_path: skillPath, skill_sha256: skillHash, evaluation_only: true }, null, 2));

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function requiredArg(name) {
  const value = readArg(name);
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
}
