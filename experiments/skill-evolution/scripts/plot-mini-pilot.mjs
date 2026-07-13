#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const input = path.resolve(readArg("input"));
const output = path.resolve(readArg("output"));
if (!input || !output) throw new Error("--input and --output are required");
const [header, ...lines] = fs.readFileSync(input, "utf8").trim().split(/\r?\n/);
const keys = header.split(",");
const rows = lines.map((line) => Object.fromEntries(line.split(",").map((value, index) => [keys[index], numeric(value)])));
const panels = [
  ["ar_final", "Final acceptance rate", 0, 1],
  ["final_score", "Mean final grader score", 0, 1],
  ["rpr_all", "Mean repair rounds", 0, 1],
  ["t_task_seconds", "Mean total task time (s)", 0, 30],
];
const width = 1000;
const height = 650;
const svg = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  "<style>text{font-family:system-ui,-apple-system,sans-serif;fill:#111827}.title{font-size:22px;font-weight:700}.panel{font-size:14px;font-weight:650}.axis{stroke:#9ca3af}.grid{stroke:#e5e7eb}.line{fill:none;stroke-width:3}.label{font-size:12px}.legend{font-size:13px}</style>",
  `<rect width="${width}" height="${height}" fill="white"/>`,
  '<text class="title" x="28" y="34">Mini Productivity real-model pilot</text>',
];

for (let index = 0; index < panels.length; index += 1) {
  const [metric, title, min, max] = panels[index];
  const col = index % 2;
  const row = Math.floor(index / 2);
  const x0 = 28 + col * 490;
  const y0 = 62 + row * 276;
  const plot = { x: x0 + 50, y: y0 + 28, w: 397, h: 205 };
  svg.push(`<text class="panel" x="${x0}" y="${y0 + 14}">${title}</text>`);
  for (let tick = 0; tick <= 4; tick += 1) {
    const y = plot.y + plot.h - (tick / 4) * plot.h;
    const value = min + (tick / 4) * (max - min);
    svg.push(`<line class="grid" x1="${plot.x}" y1="${y}" x2="${plot.x + plot.w}" y2="${y}"/>`);
    svg.push(`<text class="label" x="${plot.x - 8}" y="${y + 4}" text-anchor="end">${formatTick(value)}</text>`);
  }
  svg.push(`<line class="axis" x1="${plot.x}" y1="${plot.y}" x2="${plot.x}" y2="${plot.y + plot.h}"/>`);
  svg.push(`<line class="axis" x1="${plot.x}" y1="${plot.y + plot.h}" x2="${plot.x + plot.w}" y2="${plot.y + plot.h}"/>`);
  for (let round = 1; round <= 3; round += 1) {
    const x = plot.x + (round - 1) * (plot.w / 2);
    svg.push(`<text class="label" x="${x}" y="${plot.y + plot.h + 18}" text-anchor="middle">Round ${round}</text>`);
  }
  for (const [arm, color, dash] of [["evolution", "#2563eb", "none"], ["frozen", "#dc2626", "7 5"]]) {
    const series = rows.filter((item) => item.arm === arm).sort((a, b) => a.round - b.round);
    const points = series.map((item) => {
      const x = plot.x + (item.round - 1) * (plot.w / 2);
      const bounded = Math.max(min, Math.min(max, item[metric]));
      const y = plot.y + plot.h - ((bounded - min) / (max - min)) * plot.h;
      return [x, y];
    });
    svg.push(`<polyline class="line" stroke="${color}" stroke-dasharray="${dash}" points="${points.map((point) => point.join(",")).join(" ")}"/>`);
    points.forEach(([x, y]) => svg.push(`<circle cx="${x}" cy="${y}" r="4.5" fill="${color}" stroke="white" stroke-width="1.5"/>`));
  }
}

svg.push('<line x1="29" y1="628" x2="59" y2="628" stroke="#2563eb" stroke-width="3"/><text class="legend" x="67" y="633">Evolution</text>');
svg.push('<line x1="155" y1="628" x2="185" y2="628" stroke="#dc2626" stroke-width="3" stroke-dasharray="7 5"/><text class="legend" x="193" y="633">Frozen</text>');
svg.push('<text class="label" x="330" y="633">Single replicate · 3 task families per round · max 1 repair per task</text>');
svg.push("</svg>");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${svg.join("\n")}\n`);
console.log(`Wrote ${output}`);

function numeric(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && value !== "" ? parsed : value;
}

function formatTick(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : "";
}
