# 持久执行候选探针

这是[选型 ADR](../../docs/adr/0001-temporal-for-durable-execution.md)的复现入口，不是产品验收。不需要 Docker、真实模型、账号或应用数据库；每个探针独立锁定依赖。

从仓库根目录运行：

```bash
# Temporal
uv venv /tmp/sd-temporal-probe-venv --python 3.13
uv pip install --python /tmp/sd-temporal-probe-venv/bin/python --require-hashes \
  -r backend/experiments/engines/temporal/requirements.lock
/tmp/sd-temporal-probe-venv/bin/python backend/experiments/engines/temporal/probe.py

# Prefect：参数为新的证据目录，可省略
backend/experiments/engines/prefect/run.sh [EVIDENCE_DIR]

# Hatchet
backend/experiments/engines/hatchet/run.sh
```

Temporal 使用与 E2E 默认相同的本地 17233 端口，请勿并行运行。安装 CLI 见[贡献指南](../../CONTRIBUTING.md#temporal-cli)。退出码 0 仅说明该探针的正向断言通过；Prefect 的无自动恢复对照、Hatchet 的父子取消等负向观测需读实际输出的报告。端口、可覆盖环境变量和输出位置以[探针源码](../experiments/engines/)为准。
