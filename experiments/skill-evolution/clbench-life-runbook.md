# CL-bench Life Skill Evolution Validation Runbook

状态：官方数据已下载并生成固定 12-task evaluation-only 子集；已完成覆盖三个顶层类别的 Mini-3 真实 OpenClaw inference 与同模型代理评分；尚未运行官方 GPT-5.1 judge。

## 1. 为什么采用 external evaluation

CL-bench Life 数据许可证只允许 evaluation、testing 和 benchmarking，并明确禁止将数据用于 training、fine-tuning、calibrating、distilling、adapting 或参数更新。Skill 文档在线更新虽然不改变模型参数，但仍可能被解释为 system adaptation。

因此默认实验采用以下合规边界：

1. Skill 只在自建 online tasks 和用户反馈上更新；
2. 每轮结束冻结当前 Skill checkpoint；
3. CL-bench Life 仅执行 inference + judge；
4. CL messages、rubrics、judge rationale、requirement status 和 score 均不得进入 Skill evolver；
5. CL observation 必须标记 `evaluation_only=true`；
6. 如需直接在 CL-bench Life 任务上进行 online Skill 更新，先向数据所有者取得书面许可。

## 2. 数据

- 官方全集：405 tasks，3 categories，9 subcategories；
- 本地文件：`benchmark/clbench-life/CL-bench-Life.jsonl`；
- 实际 JSONL 大小约 29.3 MB；Hugging Face 仓库存储统计约 57.3 MB；
- SHA-256：`4a10701a74bc9e53a84136e1ab0c5aa06989bbaf04a03ca6db6f6b3f17eaac34`；
- 每条包含 `messages`、`rubrics`、`metadata.task_id/context_category/context_subcategory`。

固定轻量子集覆盖三个顶层类别各一个子类：

- Communication：`Group Conversations & Meeting Transcripts`；
- Fragmented Information：`Personal Information Fragments`；
- Behavioral Records：`Self-Tracking Trajectories`。

每个子类按 `SHA-256(seed:task_id)` 排序，选择 context 不超过 60,000 chars 的前 4 条，共 12 tasks。该过程与模型输出无关，避免结果后挑样本。

生成命令：

```bash
node experiments/skill-evolution/scripts/prepare-clbench-life-subset.mjs
```

## 3. 是否需要配置环境

需要，但明显轻于 WildClawBench：

- 不需要 Docker；
- 不需要浏览器、操作系统镜像或外部工具沙箱；
- 需要 Python；
- 需要安装 `openai>=1.0.0`、`tqdm>=4.60.0`；
- 需要下载 JSONL；
- 需要 OpenAI-compatible inference endpoint/key；
- 官方 CL-bench Life 评分需要 `gpt-5.1` judge，`reasoning_effort=high`；
- 上下文较长，executor 和 judge 的 context window 必须覆盖所选样本；
- 运行完整 405 tasks 时应配置断点续跑和并发，官方脚本已经支持。

安装：

```bash
python3 -m venv .venv-clbench
source .venv-clbench/bin/activate
python -m pip install "openai>=1.0.0" "tqdm>=4.60.0"
```

## 4. 双臂实验

### Evolution arm

在自建相似任务上使用 ver5 候选 Skill 流程：

`match -> execute -> feedback -> candidate edit -> internal delta-phi gate -> repair execution -> user accept -> commit`

每轮结束保存稳定 Skill checkpoint，但不能读取本轮 CL evaluation 信息。

### Frozen arm

从相同初始 Skill hash 开始；模型、消息、解码参数和任务顺序完全相同；Skill 内容始终不变。

### CL checkpoint

对每轮两个 arm 的 checkpoint：

1. 将 Skill 作为额外 system instruction 注入同一份 CL messages；
2. 运行 12-task inference；
3. 使用官方 `eval.py` 和 GPT-5.1 high judge；
4. 保存 graded JSONL；
5. 只导入 score/时间/token 为 `evaluation_only` observation；
6. 禁止 judge rationale 和 rubric status 回流。

## 5. 官方命令

Inference：

```bash
python infer.py \
  --model <executor-model> \
  --base-url <executor-openai-compatible-url> \
  --api-key <executor-key> \
  --input clbench-life-eval12.jsonl \
  --workers 4
```

Official evaluation：

```bash
python eval.py \
  --input outputs/evolution-round-1.jsonl \
  --judge-model gpt-5.1 \
  --reasoning-effort high
```

以上参数按官方 README 保留；输出文件由官方脚本生成。judge key 使用 `OPENAI_API_KEY`，或按官方脚本实际支持的 API 参数配置，不在实验日志中写入密钥。

CL-bench Life 的官方任务分数是 all-or-nothing：所有 rubrics 均通过才记 1。

## 6. 指标

- `CL_SolveRate`：官方 score=1 的任务比例，主外部质量指标；
- `RubricPassRate`：requirement status 中 yes 的比例，诊断指标，不代替官方 score；
- `TSR_exec`：API 正常返回且没有 fallback 的比例；
- `T_exec`、tokens、API errors；
- `Evolution - Frozen` 的逐轮配对差；
- 至少 3 个 replicate 后报告置信区间。

CL official score 不能命名为“真实用户接受率”；它是 rubric-based benchmark solve rate。

## 7. 已完成 smoke 与当前阻塞

当前环境已建立 `.venv-clbench`：Python 3.13.5、`openai==2.44.0`、`tqdm==4.68.3`。

2026-07-05 的真实 smoke：

- 官方任务 ID：`9e8b1fcb-bf96-245c-230e-5ba74cda2af9`；
- executor：OpenClaw CLI，`custom-xiaoai-plus/gpt-5.5`；
- input/output/total tokens：22,195 / 1,109 / 23,304；
- wall time：18.29 s；
- output：2,218 chars；
- fallback：false；execution success：true；
- official judge score：null。

原始记录位于 `results/clbench-life-smoke/openclaw-output.jsonl`。这证明数据读取、Skill 注入和真实 OpenClaw 推理链路可运行，不构成 benchmark 质量分数。

当前阻塞是尚未确认存在官方要求的 GPT-5.1 high reasoning judge endpoint/key。因此现在不能声称获得官方 CL-bench Life 分数，也不能生成论文中的最终 CL Solve Rate。

补充 Mini-3 结果位于 `results/clbench-life-mini3/report.md`：3/3 execution success、0 fallback、代理 rubric pass rate 0.730、严格代理 solve rate 0/3。代理 grader 与 executor 为同一模型，因此这些数值只用于链路验证。
