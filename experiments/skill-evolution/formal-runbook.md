# 正式实验运行手册

## 运行前门槛

只有以下条件全部满足时才开始正式跑数：

1. 安装 Docker，加载 WildClawBench OpenClaw image；
2. 下载官方 `workspace` 数据并执行官方准备脚本；
3. grader ground truth 只在执行结束后注入；
4. OpenClaw 使用真实 executor/CLI，不能使用项目 fallback；
5. evolution 与 frozen 两臂从字节一致的初始 `skills/` 副本开始；
6. 每个 arm × replicate 使用独立的 `DATA_DIR`、`SKILLS_DIR`、`CACHE_DIR`、`ARTIFACTS_DIR`；
7. 固定模型、温度、超时、搜索 API 和 task 顺序。

WildClawBench 官方仓库提供镜像、workspace 下载和 batch runner 说明：<https://github.com/InternLM/WildClawBench>。

## 两臂服务配置

为每个 replicate 创建隔离目录，并复制同一份初始 skill：

```text
runs/<experiment>/replicate-01/
  initial-skills/
  evolution/{data,skills,cache,artifacts}/
  frozen/{data,skills,cache,artifacts}/
```

进化组：

```bash
PORT=8787 \
DATA_DIR=/absolute/run/evolution/data \
SKILLS_DIR=/absolute/run/evolution/skills \
CACHE_DIR=/absolute/run/evolution/cache \
ARTIFACTS_DIR=/absolute/run/evolution/artifacts \
SKILL_EVOLUTION_ENABLED=true \
npm --prefix server start
```

冻结组使用另一端口和目录，并设置：

```bash
SKILL_EVOLUTION_ENABLED=false
```

held-out checkpoint feedback 必须带：

```json
{
  "evaluation_only": true,
  "accepted": true,
  "rating": "good",
  "checkpoint_status": "ready"
}
```

其中 `accepted` 和 `rating` 应由官方 grader 分数与 persona 阈值决定；示例值不是固定答案。`evaluation_only=true` 会推进任务，但不会改变 skill 内容、版本或指标。

## 每个子任务的循环

1. 固化系统 Top-3 推荐及版本；
2. persona 从候选中选择 skill；
3. 执行 subtask；
4. 用官方 grader 检查 artifact 和环境状态；
5. 达到 persona 阈值则接受；否则将最大失败 criterion 转成最小 refinement；
6. 最多 repair 3 轮；
7. 记录 observation 后进入下一 subtask；
8. 总任务结束后记录 final evaluation。

任何 timeout、fallback、空结果、fatal adapter error 都记 `execution_success=false`，并保留在分母中。

可用确定性 persona 工具把官方 grader JSON 转成 feedback payload：

```bash
node experiments/skill-evolution/scripts/persona-feedback.mjs \
  --task-id 01_Productivity_Flow_task_6_calendar_scheduling \
  --grader /absolute/grader-result.json \
  --evaluation-only false
```

## 导出与分析

每个 arm/replicate 完成后导出标准日志：

```bash
node experiments/skill-evolution/scripts/import-openclaw-data.mjs \
  --data /absolute/run/evolution/data \
  --output /absolute/run/evolution-observations.jsonl \
  --experiment-id productivity-flow-skill-evolution-v1 \
  --arm evolution \
  --replicate 1 \
  --split online_seen \
  --round-size 10
```

合并所有 JSONL 后分析：

```bash
node experiments/skill-evolution/scripts/analyze.mjs \
  --input /absolute/run/all-observations.jsonl \
  --output /absolute/run/report
```

在提交结果前检查：

- evolution 与 frozen 首轮 skill content hash 完全一致；
- frozen 全程 skill version 不变；
- held-out observation 的 `evaluation_only=true`；
- 没有 fallback 被计为执行成功；
- 每个 round 两臂 task 数一致；
- timeout/失败没有从日志中删除；
- `report.md` 没有 synthetic/historical warning。
