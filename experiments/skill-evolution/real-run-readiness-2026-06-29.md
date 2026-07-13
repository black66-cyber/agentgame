# WildClawBench Real-Run Readiness — 2026-06-29

## 当前机器检查

| Requirement | Status |
|---|---|
| Disk free | PASS — about 225 GiB available |
| WildClawBench task definitions | PASS — official task ids and prompts identified |
| Docker CLI/runtime | BLOCKED — not installed |
| Docker Desktop / OrbStack / Colima | BLOCKED — not installed |
| Official OpenClaw image `wildclawbench-ubuntu:v1.3` | BLOCKED — cannot load without Docker |
| Official Hugging Face workspace | BLOCKED — not downloaded |
| Model API key | BLOCKED — no OpenRouter/OpenAI/custom proxy key found in current environment |
| OpenClaw CLI | PARTIAL — executable exists, but local gateway was unavailable in the sandboxed probe |
| Disk capacity for HF dataset | LIKELY PASS — repository reports 57.7 GB total, but Docker image expansion also needs space |

## 结论

目前不能生成论文可用的 WildClawBench 成绩。任何在缺少 Docker image、官方 workspace 和真实模型的条件下给出的 Productivity Flow 数值都不是真实 benchmark 数据。

## 启动真实跑数的最小外部条件

1. 安装并启动 Docker Desktop（或兼容 Docker runtime）；
2. 下载并加载官方 OpenClaw v1.3 image；
3. 下载官方 workspace；
4. 提供固定模型 endpoint/API key；
5. 固定 judge model 和相应 key；
6. 确认预算后执行至少 360 个总任务 run，另加 repair 与 validation。

官方数据仓库总文件量约 57.7 GB。下载镜像和 workspace 会产生明显网络、磁盘和模型费用，因此必须在真实跑数前得到资源授权。

