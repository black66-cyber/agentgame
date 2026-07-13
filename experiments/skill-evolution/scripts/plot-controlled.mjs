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
  ["tsr_exec", "TSR / AR", 0, 1],
  ["grader_score", "Mean grader score", 0, 1],
  ["rpr_required", "Required repairs", 0, 4],
  ["t_exec_ms", "Execution time (ms)", 0, 4],
];
const width = 1000;
const height = 640;
const out = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
  "<style>text{font-family:system-ui,sans-serif;fill:#111827}.title{font-size:21px;font-weight:700}.panel{font-size:14px;font-weight:650}.axis{stroke:#9ca3af}.grid{stroke:#e5e7eb}.line{fill:none;stroke-width:3}.label{font-size:12px}</style>",
  `<rect width="${width}" height="${height}" fill="white"/>`,
  '<text class="title" x="28" y="32">Controlled skill evolution checkpoints</text>',
];
for (let index = 0; index < panels.length; index += 1) {
  const [metric, title, min, max] = panels[index];
  const col = index % 2;
  const row = Math.floor(index / 2);
  const x0 = 28 + col * 490;
  const y0 = 58 + row * 275;
  const plot = { x: x0 + 48, y: y0 + 28, w: 400, h: 205 };
  out.push(`<text class="panel" x="${x0}" y="${y0 + 14}">${title}</text>`);
  for (let tick = 0; tick <= 4; tick += 1) {
    const y = plot.y + plot.h - (tick / 4) * plot.h;
    const value = min + (tick / 4) * (max - min);
    out.push(`<line class="grid" x1="${plot.x}" y1="${y}" x2="${plot.x + plot.w}" y2="${y}"/>`);
    out.push(`<text class="label" x="${plot.x - 7}" y="${y + 4}" text-anchor="end">${Math.round(value * 100) / 100}</text>`);
  }
  out.push(`<line class="axis" x1="${plot.x}" y1="${plot.y}" x2="${plot.x}" y2="${plot.y + plot.h}"/>`);
  out.push(`<line class="axis" x1="${plot.x}" y1="${plot.y + plot.h}" x2="${plot.x + plot.w}" y2="${plot.y + plot.h}"/>`);
  for (let checkpoint = 0; checkpoint <= 5; checkpoint += 1) {
    const x = plot.x + checkpoint * (plot.w / 5);
    out.push(`<text class="label" x="${x}" y="${plot.y + plot.h + 18}" text-anchor="middle">${checkpoint}</text>`);
  }
  for (const [arm, color, dash] of [["evolution", "#2563eb", "none"], ["frozen", "#dc2626", "7 5"]]) {
    const series = rows.filter((item) => item.arm === arm).sort((a, b) => a.checkpoint_index - b.checkpoint_index);
    const points = series.map((item) => {
      const x = plot.x + item.checkpoint_index * (plot.w / 5);
      const y = plot.y + plot.h - ((item[metric] - min) / (max - min)) * plot.h;
      return [x, y];
    });
    out.push(`<polyline class="line" stroke="${color}" stroke-dasharray="${dash}" points="${points.map((point) => point.join(",")).join(" ")}"/>`);
    points.forEach(([x, y]) => out.push(`<circle cx="${x}" cy="${y}" r="4" fill="${color}" stroke="white" stroke-width="1.5"/>`));
  }
}
out.push('<text class="label" x="28" y="625">Blue: evolution · Red dashed: frozen · checkpoint 5 is accepted-patch consolidation</text>');
out.push("</svg>");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${out.join("\n")}\n`);
console.log(`Wrote ${output}`);

function numeric(value) {
  const number = Number(value);
  return Number.isFinite(number) && value !== "" ? number : value;
}

function readArg(name) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : "";
}

