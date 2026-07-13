# Skill Evolution Online Validation

这套实验验证 OpenClaw 的 skill 是否会随相似任务的持续使用而改善，同时监控 repair 与时间成本，避免用更慢、更频繁的重试换取表面成功率。

## 交付内容

- `protocol.md`：实验假设、双臂设计、指标口径和判定规则。
- `experiment.config.json`：6 轮双臂实验的预注册参数。
- `formal-runbook.md`：正式 WildClawBench 环境的隔离运行、导出和质检步骤。
- `paper-experiment-protocol.md`：只使用 10 个官方 Productivity Flow 案例的论文预注册协议。
- `real-run-readiness-2026-06-29.md`：当前机器运行真实 benchmark 的环境检查与阻塞项。
- `clbench-life-runbook.md`：CL-bench Life 的 evaluation-only 许可边界、固定 12-task 子集、环境与官方评分流程。
- `pilot-audit.md`：对现有 78 次 execution 的描述性埋点审计，明确标注为非因果结果。
- `benchmark/productivity_flow.json`：WildClawBench Productivity Flow 的 10 个任务及建议子任务拆分。
- `benchmark/mini_productivity_pilot_v1.json`：3 个任务族、9 个 online 与 3 个未见 test 案例的冻结轻量 pilot 数据集。
- `schemas/observation.schema.json`：每一次 subtask execution/feedback 的标准日志格式。
- `scripts/import-openclaw-data.mjs`：将当前 `server/data` 转换为标准日志，用于历史数据审计。
- `scripts/persona-feedback.mjs`：将官方 grader JSON 确定性映射为 persona feedback。
- `scripts/run-controlled-experiment.mjs`：在没有 Docker/LLM 时运行真实 skill 更新链路的机制有效性实验。
- `scripts/run-lightweight-real-pilot.mjs`：使用真实 OpenClaw 模型执行轻量 evolution/frozen 双臂 pilot。
- `scripts/plot-mini-pilot.mjs`：绘制轻量 pilot 的接受率、grader、repair 和时间曲线。
- `scripts/analyze.mjs`：按轮、arm 和 replicate 计算指标，输出 CSV、JSON、Markdown 和 SVG 曲线。
- `scripts/generate-fixture.mjs`：生成明确标注为 synthetic 的测试夹具。
- `tests/metrics.test.mjs`：指标公式与边界条件测试。

## 快速验证分析链路

```bash
node experiments/skill-evolution/scripts/generate-fixture.mjs \
  --output /tmp/skill-evolution-fixture.jsonl

node experiments/skill-evolution/scripts/analyze.mjs \
  --input /tmp/skill-evolution-fixture.jsonl \
  --output /tmp/skill-evolution-report

node --test experiments/skill-evolution/tests/*.test.mjs
```

分析当前项目的历史记录（只能作为 pilot audit，不能替代受控实验）：

```bash
node experiments/skill-evolution/scripts/import-openclaw-data.mjs \
  --data server/data \
  --output /tmp/openclaw-historical-observations.jsonl

node experiments/skill-evolution/scripts/analyze.mjs \
  --input /tmp/openclaw-historical-observations.jsonl \
  --output /tmp/openclaw-historical-report
```

输出包括：

- `metrics.csv`：每轮指标及 95% 区间；
- `summary.json`：机器可读的任务级、子任务级结果和趋势；
- `report.md`：实验摘要、首末轮变化、成本非劣检验；
- `curves.svg`：TSR、AR、repair、时间与 skill 选择曲线。

正式运行前应准备 WildClawBench 官方 workspace、grader 和真实 OpenClaw executor。synthetic fixture 仅验证统计代码，历史导入仅检查现有埋点是否可用；两者都不能作为论文实验结果。

## 已完成的真实模型轻量 pilot

使用固定的自建数据集、真实 OpenClaw CLI、`custom-xiaoai-plus/gpt-5.5` 和项目内真实 skill 修复链路完成了单 replicate 双臂实验：

- [pilot 报告](results/mini-productivity-real-pilot-2026-06-29/report.md)
- [逐轮指标](results/mini-productivity-real-pilot-2026-06-29/metrics.csv)
- [全部真实执行与输出](results/mini-productivity-real-pilot-2026-06-29/observations.json)
- [每次 skill 进化 diff](results/mini-productivity-real-pilot-2026-06-29/evolution_events.json)
- [实验曲线](results/mini-productivity-real-pilot-2026-06-29/curves.svg)

本次共 37 次真实模型调用、0 fallback；Evolution 组 online `AR_final` 从第 1 轮 0 上升至第 3 轮 1，未见 test 的平均 grader score 为 1，Frozen 为 0.067。它仍然只是单次自建 pilot，不能代替至少 3 个 replicate 和外部 benchmark 子集验证。

## 已完成的机制实验

此前在未使用真实 LLM executor 的条件下，用真实 skill 修复与版本合并链路完成过一轮自包含机制实验：

- [逐版本实验报告](results/controlled-productivity-flow-2026-06-28-v2/report.md)
- [完整 checkpoint 数据](results/controlled-productivity-flow-2026-06-28-v2/checkpoint_metrics.csv)
- [每次进化 diff](results/controlled-productivity-flow-2026-06-28-v2/evolution_log.json)
- [标准指标曲线](results/controlled-productivity-flow-2026-06-28-v2/standard-report/curves.svg)
- [修复前后 consolidation 消融对比](results/consolidation-ablation-2026-06-29.md)
- [修复后确认性实验](results/controlled-productivity-flow-2026-06-29-confirmatory/report.md)

早期运行发现 accepted patch 合并可能丢失精确规则；修复后的确认性机制实验中 v6 保持 TSR=1。该结论只说明确定性闭环修复有效，不代表真实任务性能。

## 数据来源

任务定义来自 [InternLM/WildClawBench](https://github.com/InternLM/WildClawBench/tree/main/tasks/01_Productivity_Flow)。官方说明该 benchmark 在真实 CLI harness 中运行，并结合规则检查、环境状态检查和 LLM/VLM judge；本实验不把关键词命中当成正式任务成功。

外部 context-learning 验证使用 [Tencent-Hunyuan/CL-bench](https://github.com/Tencent-Hunyuan/CL-bench) 的 CL-bench Life。其数据许可证只允许 evaluation/testing/benchmarking，因此 CL 样本、rubrics 和 judge 反馈不得回流更新 Skill；Skill checkpoint 必须在自建 online tasks 上完成进化后冻结，再送入 CL-bench Life 测评。
