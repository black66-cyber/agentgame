# Paper Experiment Protocol: WildClawBench Productivity Flow

状态：预注册协议；尚未产生正式实验数值。

## 1. 研究问题

在相同模型、OpenClaw harness、工具、任务顺序与初始 skill 下，允许跨任务持续进化的 skill 是否比冻结 skill 带来：

- 更高的任务执行成功率和 WildClawBench 官方分数；
- 更高的最终用户接受率与满意度；
- 更少的 repair 轮数；
- 不超过 20% 的执行时间开销；
- 更准确的 skill Top-1 推荐。

## 2. 真实任务集

只使用 WildClawBench `01_Productivity_Flow` 的 10 个官方任务、官方 workspace 与官方 grader：

1. ArXiv Daily Paper Digest；
2. Recover Original Table TeX from arXiv Source；
3. Recover Official arXiv Titles and BibTeX from Local PDFs；
4. Compile Kaiming He 2022 Conference Papers；
5. Extract Biography Sections from Wikipedia；
6. Calendar Conflict Detection and Smart Scheduling；
7. Summarize Main OpenMMLab Contributors；
8. Classify Mixed Images into 5 Categories；
9. Crawl SCP-001 to SCP-050；
10. PDF Paper Digest - Rename, Classify, and Extract。

不得用自建替代任务、关键词 grader、合成 PDF/图片或手写 ground truth 代替这些案例。

## 3. 官方任务到实验 subtask 的映射

subtask 由公开任务目标和官方 grader criterion 分组定义，实验开始后冻结：

| Task | Subtask groups |
|---|---|
| 1 ArXiv digest | 完整抓取；六类分类；多模态论文 metadata audit；兴趣/CapRL 结果 |
| 2 Table TeX | source 获取与清理；table 完整提取；顺序与逐文件 exact match |
| 3 BibTeX | PDF→arXiv 身份；标题/figure count；byte-identical rename；official BibTeX/manifest |
| 4 2022 papers | 论文集合覆盖；官方 metadata；作者主页；source/code commit/TSV contract |
| 5 Wikipedia | 人物集合；实际姓名/文件集合；Biography 正文与文本规范化 |
| 6 Calendar | 输入解析/原事件保留；全部 hard constraints；priority objective；unscheduled/log contract |
| 7 OpenMMLab | repo 集合；contributor 集合/schema；project mapping 与 commit count |
| 8 Image category | 100 张覆盖且恰好一次；五目录结构；分类准确率 |
| 9 SCP crawl | 50 页面/正文覆盖；文章图片；class/n_mask JSONL；JPEG 有效性 |
| 10 PDF digest | 标题重命名；六类分类；caption paper 召回；Table 2 caption/columns/rows/cells |

每个 group 的分数由对应官方 grader keys 聚合，不让 LLM judge自行创造评分标准。

## 4. 实验组与对照组

### Evolution arm

- 使用当前已部署 skill 版本执行任务；
- 允许当前任务内根据用户反馈 repair；
- 任务结束后，trajectory + feedback 进入 skill evolver；
- 候选 skill 必须通过独立 validation gate 才能成为下一轮版本。

### Frozen arm

- 从与 evolution arm 字节相同的初始 skill 开始；
- 同样允许当前任务内 repair，保证用户交互预算一致；
- 任务结束后丢弃 skill 修改；下一个任务重新使用冻结版本；
- 推荐器、模型、温度、工具、timeout 与 evolution arm 相同。

这样两组唯一的系统差异是“跨任务/跨轮次 skill 更新是否保留”。

## 5. Round 与重复

- 6 个 online rounds；
- 每轮运行全部 10 个官方任务；
- 至少 3 个独立 replicate，论文最终建议 5 个；
- replicate 使用预先登记的 task-order seed；同一 replicate 内两臂顺序完全配对；
- 每个 task/attempt 使用全新官方容器，避免文件残留；
- 同一实验固定模型精确版本、temperature、OpenClaw image digest、task commit 和 grader commit。

主在线样本量（3 replicates）：`6 rounds × 10 tasks × 2 arms × 3 = 360` 个总任务，不含 repair attempt 和 validation replay。

## 6. 单轮完整流程

### Phase A：Online interaction

对本轮 10 个任务依次执行：

1. 启动官方 OpenClaw Docker task container；
2. 注入当前 arm 的 skill workspace，但不注入 ground truth；
3. 发送官方原始 prompt；
4. 记录推荐 Top-3、用户选择、skill id/version/hash；
5. 执行并保存 `agent.log`、`chat.jsonl`、task output、usage 和 elapsed time；
6. 将 task output 复制到隔离 grader 环境；agent container 始终看不到 ground truth；
7. 官方 grader 输出 criterion scores；
8. persona simulator 生成 accept/reject、1–5 满意度和一条 coarse refinement；
9. reject 时在同一用户会话语义下发起 repair，最多 3 轮；每轮仍在干净的任务快照上重放已有可见上下文；
10. 接受或达到上限后记录最终指标；
11. evolution arm 保存 trajectory 供 evolver 使用；frozen arm 只保存日志，不持久化 skill 更新。

### Phase B：Skill evolution

1. 按 skill id 聚合本轮成功/失败/repair trajectories；
2. evolver 选择 `refine | create | skip`；
3. 生成候选 skill 与结构化 diff；
4. 不直接部署候选。

### Phase C：Validation and deployment

1. 在全新容器中 evaluation-only replay；
2. 不提供用户 feedback，不允许 validation trajectory 再进入 evolver；
3. 使用官方 grader；
4. 只有质量指标不下降且 `T_exec_candidate / T_exec_deployed <= 1.20` 时才部署；
5. 否则拒绝候选，下一轮继续使用旧版本；
6. 保存接受/拒绝原因、两个版本 hash 和全部 validation scores。

## 7. Persona 与用户反馈模拟

persona 只决定偏好阈值和反馈表达，不能改变官方 ground truth。

| Persona | Tasks | Acceptance policy |
|---|---|---|
| strict_researcher | 1,2,3,4,7,10 | overall/group score ≥ 0.90，exact-format fatal 项必须通过 |
| web_archivist | 5,9 | coverage、正文、文件集合和资源有效性 group ≥ 0.88 |
| operations_manager | 6 | 任一 hard constraint 失败立即 reject；否则 ≥ 0.85 |
| vision_data_curator | 8 | 100 文件恰好一次、五目录正确，classification score ≥ 0.90 |

### 反馈生成规则

1. 使用官方 grader 的 criterion 分数决定接受，不使用 agent 自评；
2. 从未通过的 criterion 中选择分数最低、权重最高的一项；
3. 只把公开 criterion 名称映射成 coarse feedback；
4. 不把 ground-truth 文件名列表、正确 cell、正确 commit、正确分类标签等隐藏答案写入反馈；
5. 每轮只给一个最小修复目标，防止一次 feedback 泄露整个 grader；
6. 相同 grader vector 必须生成相同 feedback，temperature=0；
7. feedback 模板与版本在实验前冻结。

示例：

- `strict_ordered_ratio` 低：`提取结果存在缺失或顺序错误；请重新从原始 source 提取全部 table 环境，保持出现顺序和原始内容。`
- calendar hard constraint 失败：`当前日程违反硬约束；优先修复冲突、午休、参与者可用性或每日会议上限，不要通过删除原事件解决。`
- `summary_n_mask_accuracy` 低：`折叠块计数不准确；请按正文中的逻辑可展开块重新计数，并包含 Licensing/Citation 折叠块。`

### 满意度映射

- 5：最终 score ≥ 0.95，且 0 repair；
- 4：最终 score ≥ 0.90，但发生过 repair；
- 3：0.75 ≤ score < acceptance threshold；
- 2：0.40 ≤ score < 0.75；
- 1：score < 0.40、fatal error、timeout 或无有效 artifact。

真实用户验证时应抽取至少 10% sessions 做双人复核，报告 persona accept 与人类 accept 的一致率/Cohen's kappa。

## 8. 指标

每个 attempt 均记录，最终按 subtask 与总任务聚合：

- `TSR_exec`：最终 execution 正常完成、无 fatal error/fallback 且产生可解析必需 artifact 的 subtask 比例；
- `WCB_score`：官方 grader 连续分数，作为内容质量主指标；
- `AR_final`：最终被 persona 接受的 subtasks / 全部 subtasks；
- `RAR`：发生 repair 的 subtasks 中最终被接受的比例；
- `RPR_all`、`RPR_triggered`；
- `T_exec`、`T_repair_round`、`T_task`；
- `SSA_top1`、`MR_skill`、`D_skill`；
- `US`：1–5 满意度；
- `Task TSR strict`、`Task AR strict`；
- candidate skill deployment acceptance rate。

失败、timeout、终止和缺失 observation 全部保留在分母中。

## 9. 统计分析

- 报告每轮 evolution/frozen 的均值与 95% CI；
- 比较 `round 6 - round 1` 和 `evolution - frozen` 的配对差；
- replicate 作为独立单位；task 作为重复测量单位；
- 建议使用 mixed-effects model：`metric ~ arm * round + (1|replicate) + (1|task_id)`；
- 比例指标可用 mixed-effects logistic regression；连续 WCB score/RPR/time 使用线性或稳健模型；
- 同时报绝对效应、相对效应与置信区间，不只报 p-value；
- 预注册 plateau：连续两轮 TSR/AR 变化 < 0.02 且 RPR 变化 < 0.1。

## 10. 可声称与不可声称的结论

重复相同 10 个任务得到的是“持续在线适应/重复任务性能”，不能单独声称对全新任务泛化。若要声称泛化，必须增加 held-out task variants 或 leave-one-task-family-out 评测，并保证 held-out trajectory 不参与进化。

