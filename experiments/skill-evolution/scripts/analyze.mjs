#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { aggregateObservations, flattenMetricRow, linearSlope, METRIC_NAMES, parseJsonl } from "./lib/metrics.mjs";

const args = parseArgs(process.argv.slice(2));
if (!args.input || !args.output) usage();

const inputPath = path.resolve(args.input);
const outputDir = path.resolve(args.output);
const observations = parseJsonl(fs.readFileSync(inputPath, "utf8"), inputPath);
const rows = aggregateObservations(observations, ["arm", "split", "round_index"]);
const replicateRows = aggregateObservations(observations, ["arm", "split", "replicate", "round_index"]);
const flatRows = rows.map(flattenMetricRow);
const trends = buildTrends(rows);
const comparisons = buildComparisons(rows);
const warnings = buildWarnings(observations, rows);
const summary = {
  schema_version: "1.0",
  generated_at: new Date().toISOString(),
  input: inputPath,
  experiment_ids: [...new Set(observations.map((row) => row.experiment_id))],
  observation_count: observations.length,
  arms: [...new Set(observations.map((row) => row.arm))],
  splits: [...new Set(observations.map((row) => row.split))],
  rounds: [...new Set(observations.map((row) => row.round_index))].sort((a, b) => a - b),
  metrics: rows,
  replicate_metrics: replicateRows,
  trends,
  comparisons,
  warnings,
};

fs.mkdirSync(outputDir, { recursive: true });
fs.writeFileSync(path.join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
fs.writeFileSync(path.join(outputDir, "metrics.csv"), toCsv(flatRows));
fs.writeFileSync(path.join(outputDir, "report.md"), buildReport(summary));
fs.writeFileSync(path.join(outputDir, "curves.svg"), buildSvg(rows));

console.log(`Analyzed ${observations.length} observations.`);
console.log(`Report: ${path.join(outputDir, "report.md")}`);
console.log(`Curves: ${path.join(outputDir, "curves.svg")}`);

function buildTrends(metricRows) {
  const keys = [...new Set(metricRows.map((row) => `${row.arm}\u0000${row.split}`))];
  return keys.map((key) => {
    const [arm, split] = key.split("\u0000");
    const selected = metricRows.filter((row) => row.arm === arm && row.split === split).sort((a, b) => a.round_index - b.round_index);
    return {
      arm,
      split,
      slopes_per_round: Object.fromEntries(METRIC_NAMES.map((metric) => [
        metric,
        round(linearSlope(selected.map((row) => ({ x: row.round_index, y: row[metric]?.value })))),
      ])),
    };
  });
}

function buildComparisons(rows) {
  const comparisons = [];
  const splits = [...new Set(rows.map((row) => row.split))];
  for (const split of splits) {
    const splitRows = rows.filter((row) => row.split === split);
    for (const arm of [...new Set(splitRows.map((row) => row.arm))]) {
      const armRows = splitRows.filter((row) => row.arm === arm).sort((a, b) => a.round_index - b.round_index);
      if (!armRows.length) continue;
      const first = armRows[0];
      const last = armRows.at(-1);
      comparisons.push({
        type: "first_to_last",
        arm,
        split,
        first_round: first.round_index,
        last_round: last.round_index,
        changes: metricChanges(first, last),
      });
    }
    const evolutionRows = splitRows.filter((row) => row.arm === "evolution").sort((a, b) => a.round_index - b.round_index);
    const frozenRows = splitRows.filter((row) => row.arm === "frozen").sort((a, b) => a.round_index - b.round_index);
    if (evolutionRows.length && frozenRows.length) {
      const evolution = evolutionRows.at(-1);
      const frozen = frozenRows.find((row) => row.round_index === evolution.round_index) || frozenRows.at(-1);
      comparisons.push({
        type: "evolution_vs_frozen_last",
        split,
        evolution_round: evolution.round_index,
        frozen_round: frozen.round_index,
        differences: metricChanges(frozen, evolution),
        time_noninferiority_ratio: ratio(evolution.t_exec?.value, frozen.t_exec?.value),
        time_noninferiority_threshold: 1.2,
        time_noninferiority_pass: ratio(evolution.t_exec?.value, frozen.t_exec?.value) == null
          ? null
          : ratio(evolution.t_exec?.value, frozen.t_exec?.value) <= 1.2,
      });
    }
  }
  return comparisons;
}

function metricChanges(before, after) {
  return Object.fromEntries(METRIC_NAMES.map((metric) => {
    const start = before[metric]?.value;
    const end = after[metric]?.value;
    return [metric, {
      before: start,
      after: end,
      absolute: start == null || end == null ? null : round(end - start),
      relative: start == null || end == null || start === 0 ? null : round((end - start) / Math.abs(start)),
    }];
  }));
}

function buildWarnings(observations, rows) {
  const warnings = [];
  if (observations.some((row) => row.metadata?.synthetic || row.experiment_id.toLowerCase().includes("synthetic"))) {
    warnings.push("Input contains synthetic observations. Use this report only to validate the analysis pipeline.");
  }
  if (observations.some((row) => row.arm === "historical_uncontrolled")) {
    warnings.push("Historical data is uncontrolled and may mix tasks, models, skill baselines, and user policies.");
  }
  if (new Set(observations.map((row) => row.replicate)).size < 3) {
    warnings.push("Fewer than 3 replicates were detected; do not make significance claims from confidence intervals.");
  }
  if (!rows.some((row) => row.arm === "frozen")) warnings.push("No frozen-skill control arm was detected.");
  if (!rows.some((row) => row.split === "heldout_transfer")) warnings.push("No held-out transfer split was detected.");
  return warnings;
}

function buildReport(summary) {
  const lines = [
    "# Skill Evolution Experiment Report",
    "",
    `Generated: ${summary.generated_at}`,
    "",
    `Observations: ${summary.observation_count}; arms: ${summary.arms.join(", ")}; rounds: ${summary.rounds.join(", ")}.`,
    "",
  ];
  if (summary.warnings.length) {
    lines.push("## Warnings", "", ...summary.warnings.map((warning) => `- ${warning}`), "");
  }
  lines.push("## Per-round metrics", "");
  for (const row of summary.metrics) {
    lines.push(
      `### ${row.arm} · ${row.split} · round ${row.round_index}`,
      "",
      `- TSR_exec: ${fmt(row.tsr_exec)}; AR_final: ${fmt(row.ar_final)}; RAR: ${fmt(row.rar)}`,
      `- RPR_all: ${fmt(row.rpr_all)}; RPR_triggered: ${fmt(row.rpr_triggered)}`,
      `- T_exec: ${fmt(row.t_exec)} s; T_repair_round: ${fmt(row.t_repair_round)} s; T_task: ${fmt(row.t_task)} s`,
      `- SSA_top1: ${fmt(row.ssa_top1)}; MR_skill: ${fmt(row.mr_skill)}; satisfaction: ${fmt(row.user_satisfaction)}`,
      `- Task TSR strict: ${fmt(row.task_tsr_strict)}; Task AR strict: ${fmt(row.task_ar_strict)}`,
      "",
    );
  }
  lines.push("## First-to-last and control comparisons", "");
  for (const comparison of summary.comparisons) {
    if (comparison.type === "first_to_last") {
      lines.push(
        `- ${comparison.arm} / ${comparison.split}, round ${comparison.first_round} → ${comparison.last_round}: `
          + `ΔTSR=${signed(comparison.changes.tsr_exec.absolute)}, ΔAR=${signed(comparison.changes.ar_final.absolute)}, `
          + `ΔRPR=${signed(comparison.changes.rpr_all.absolute)}, ΔT_exec=${signed(comparison.changes.t_exec.absolute)} s.`,
      );
    } else {
      lines.push(
        `- Evolution vs frozen (${comparison.split}, last round): `
          + `TSR diff=${signed(comparison.differences.tsr_exec.absolute)}, AR diff=${signed(comparison.differences.ar_final.absolute)}, `
          + `RPR diff=${signed(comparison.differences.rpr_all.absolute)}, time ratio=${display(comparison.time_noninferiority_ratio)} `
          + `(<= ${comparison.time_noninferiority_threshold}: ${comparison.time_noninferiority_pass === true ? "pass" : comparison.time_noninferiority_pass === false ? "fail" : "N/A"}).`,
      );
    }
  }
  lines.push("", "See `metrics.csv` for confidence intervals and `curves.svg` for trajectories.", "");
  return lines.join("\n");
}

function buildSvg(rows) {
  const panels = [
    ["tsr_exec", "TSR exec", 0, 1],
    ["ar_final", "Final acceptance", 0, 1],
    ["rpr_all", "Repair rounds / subtask", 0, null],
    ["t_exec", "Execution time (s)", 0, null],
    ["ssa_top1", "Skill Top-1 accuracy", 0, 1],
    ["user_satisfaction", "User satisfaction (1-5)", 1, 5],
  ];
  const width = 1080;
  const height = 680;
  const panelWidth = 340;
  const panelHeight = 270;
  const marginX = 20;
  const marginY = 50;
  const colors = { evolution: "#2563eb", frozen: "#dc2626", historical_uncontrolled: "#6b7280", synthetic: "#7c3aed" };
  const splits = [...new Set(rows.map((row) => row.split))];
  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    "<style>text{font-family:system-ui,-apple-system,sans-serif;fill:#111827}.title{font-size:20px;font-weight:700}.label{font-size:12px}.axis{stroke:#9ca3af;stroke-width:1}.grid{stroke:#e5e7eb;stroke-width:1}.line{fill:none;stroke-width:2.5}.point{stroke:white;stroke-width:1.5}</style>",
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text class="title" x="${marginX}" y="28">Skill evolution metric curves</text>`,
  ];
  panels.forEach(([metric, title, fixedMin, fixedMax], index) => {
    const col = index % 3;
    const rowIndex = Math.floor(index / 3);
    const x0 = marginX + col * (panelWidth + 15);
    const y0 = marginY + rowIndex * (panelHeight + 35);
    const plot = { left: x0 + 48, top: y0 + 28, width: panelWidth - 64, height: panelHeight - 70 };
    const values = rows.map((item) => item[metric]?.value).filter((value) => value != null);
    const min = fixedMin ?? Math.min(...values, 0);
    const maxRaw = fixedMax ?? Math.max(...values, 1);
    const max = maxRaw === min ? min + 1 : maxRaw * (fixedMax == null ? 1.08 : 1);
    const rounds = [...new Set(rows.map((item) => item.round_index))].sort((a, b) => a - b);
    const minRound = Math.min(...rounds);
    const maxRound = Math.max(...rounds);
    svg.push(`<text x="${x0}" y="${y0 + 14}" font-size="14" font-weight="650">${escapeXml(title)}</text>`);
    for (let tick = 0; tick <= 4; tick += 1) {
      const y = plot.top + plot.height - (tick / 4) * plot.height;
      const value = min + (tick / 4) * (max - min);
      svg.push(`<line class="grid" x1="${plot.left}" y1="${y}" x2="${plot.left + plot.width}" y2="${y}"/>`);
      svg.push(`<text class="label" x="${plot.left - 7}" y="${y + 4}" text-anchor="end">${formatTick(value)}</text>`);
    }
    svg.push(`<line class="axis" x1="${plot.left}" y1="${plot.top}" x2="${plot.left}" y2="${plot.top + plot.height}"/>`);
    svg.push(`<line class="axis" x1="${plot.left}" y1="${plot.top + plot.height}" x2="${plot.left + plot.width}" y2="${plot.top + plot.height}"/>`);
    for (const roundIndex of rounds) {
      const x = scale(roundIndex, minRound, maxRound, plot.left, plot.left + plot.width);
      svg.push(`<text class="label" x="${x}" y="${plot.top + plot.height + 18}" text-anchor="middle">${roundIndex}</text>`);
    }
    for (const split of splits) {
      for (const arm of [...new Set(rows.filter((item) => item.split === split).map((item) => item.arm))]) {
        const series = rows.filter((item) => item.split === split && item.arm === arm && item[metric]?.value != null).sort((a, b) => a.round_index - b.round_index);
        if (!series.length) continue;
        const points = series.map((item) => [
          scale(item.round_index, minRound, maxRound, plot.left, plot.left + plot.width),
          scale(item[metric].value, min, max, plot.top + plot.height, plot.top),
        ]);
        const dash = split === "heldout_transfer" ? "6 4" : "none";
        svg.push(`<polyline class="line" points="${points.map((point) => point.join(",")).join(" ")}" stroke="${colors[arm] || "#111827"}" stroke-dasharray="${dash}"/>`);
        points.forEach(([x, y]) => svg.push(`<circle class="point" cx="${x}" cy="${y}" r="4" fill="${colors[arm] || "#111827"}"/>`));
      }
    }
  });
  const legendY = height - 18;
  svg.push(`<text class="label" x="${marginX}" y="${legendY}">Blue: evolution · Red: frozen · solid: online_seen · dashed: heldout_transfer</text>`);
  svg.push("</svg>");
  return `${svg.join("\n")}\n`;
}

function toCsv(rows) {
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return `${headers.join(",")}\n${rows.map((row) => headers.map((key) => csvCell(row[key])).join(",")).join("\n")}\n`;
}

function parseArgs(argv) {
  const result = {};
  for (let index = 0; index < argv.length; index += 1) {
    if (!argv[index].startsWith("--")) continue;
    result[argv[index].slice(2)] = argv[index + 1];
    index += 1;
  }
  return result;
}

function usage() {
  console.error("Usage: node analyze.mjs --input observations.jsonl --output report-directory");
  process.exit(2);
}

function fmt(metric) {
  return metric?.value == null ? "N/A" : `${display(metric.value)} [${display(metric.ci_low)}, ${display(metric.ci_high)}], n=${metric.n}`;
}

function signed(value) {
  if (value == null) return "N/A";
  return `${value >= 0 ? "+" : ""}${display(value)}`;
}

function display(value) {
  return value == null ? "N/A" : String(round(value));
}

function csvCell(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function ratio(numerator, denominator) {
  return numerator == null || denominator == null || denominator === 0 ? null : round(numerator / denominator);
}

function scale(value, domainMin, domainMax, rangeMin, rangeMax) {
  if (domainMin === domainMax) return (rangeMin + rangeMax) / 2;
  return rangeMin + ((value - domainMin) / (domainMax - domainMin)) * (rangeMax - rangeMin);
}

function formatTick(value) {
  return Math.abs(value) >= 10 ? String(Math.round(value)) : String(Math.round(value * 100) / 100);
}

function escapeXml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function round(value) {
  return value == null || !Number.isFinite(value) ? null : Math.round(value * 10000) / 10000;
}

