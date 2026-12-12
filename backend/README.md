# SignalDeck Backend

SignalDeck 的 FastAPI Core 负责接收定义、准备和启动任务，并提供历史与结果读取。执行由 Temporal 驱动，插件业务 API 不属于 Core 路由。

[完整本地栈](../README.md#快速开始) · [进程启动](../CONTRIBUTING.md#开发启动) · [验证](CONTRIBUTING.md) · [架构与专题](ARCHITECTURE.md) · [持久化](../docs/data-model.md)

## 进程与运行模式

- API：启动时初始化 Core 表，导入 `SIGNALDECK_WORKFLOW_DATA_DIR` 中缺失的工作流（未设置时跳过），并发布当前 Core 制品。
- dispatcher：把启动与取消命令投递到 Temporal，重试未完成的计划同步与手动触发，投影执行终态和 fire 结果。
- worker：为 Core 制品目录中每个保留且核验通过的制品建立独立执行环境，并在该制品的任务队列 `sd-core-<hex>` 上运行一个 Temporal worker。

API 保存配置、Run 和启动/取消命令，但不投递命令，只启动 API 不会执行已入队的 Run；计划的保存、删除、预览和手动触发则由 API 直接调用 Temporal 完成，见[计划接口](#计划接口)。三者的共享配置与启动命令见[开发启动](../CONTRIBUTING.md#开发启动)。

Run 在 worker 执行第一个 activity `prepare_run` 时才投影为 `running`；停在 `queued` 时按投递链路排查。本地栈先运行 `./start.sh status`，再运行 `./start.sh logs dispatcher worker`（服务器部署见[部署说明](../docs/operations.md#健康检查与本地验证)）；这两个服务没有健康检查，容器在运行不代表能投递或执行。dispatcher 反复输出 `Delivery remains pending; the original commands will be retried` 表示投递到 Temporal 失败，命令保留并重试。worker 为每个制品输出 `{"coreArtifact": …, "workerState": …}`，正常为 `started`；`bootstrap_failed`（执行环境无法安装或核验，首次安装需访问锁文件中的公共包源）、`artifact_invalid`（制品核验失败）或反复的 `exited`（worker 进程退出后退避重启）时该制品的队列无人消费。之后在 Temporal UI 按 Run ID（即 Workflow ID）查看执行历史。`/ready` 不检查 Temporal、dispatcher 或 worker；读取 Run 详情和证据不会重新投递或调度。

`SIGNALDECK_RUNTIME_MODE`（[`app/core/config.py`](app/core/config.py)）：`production`、`prod` 和 `staging` 必须显式设置 `DATABASE_URL`（不能等于本地默认值）和 `AGENT_PLATFORM_ENCRYPTION_KEY`。应用镜像默认 `production`；根 Compose 的本地栈使用 `local`。

## HTTP 接口

命名、错误和凭据见 [Core API 合同](docs/api-contract.md)。

业务接口由 [`app/api/platform_router.py`](app/api/platform_router.py) 挂载在 `/api` 下。完整方法、路径和请求模型以 OpenAPI 为准：`app.openapi()`，或直接访问 API 进程端口上的 `/docs`、`/openapi.json`（应用镜像的 Nginx 只把 `/api/`、`/health` 和 `/ready` 转发给 API）。写入身份与冲突代码见[数据模型](../docs/data-model.md#写入身份与冲突)。

## 计划接口

- 创建与 PATCH 都提交完整定义（[`ScheduleDefinition`](app/domain/schedules.py)，含 `executionOptions`）；PATCH 不是部分更新，省略的可选字段恢复默认值。PATCH 只修改已有且未删除的安排，对已删除（包括删除尚待同步）或不存在的安排返回 404 `schedule_not_found`。
- `cron` 不能包含 `TZ=` 或换行，时区只用独立的 IANA `timeZone` 字段。
- 只有任务、输入或 `executionOptions` 变化时才按当前包校验：只改名称、日历、重叠策略、补触发窗口或暂停状态的 PATCH，以及已提交 `requestId` 的创建重试，都不读取当前包，因此原任务删除后仍能修复、暂停或确认原安排。
- 新的手动触发先同步安排再登记命令。日历被拒绝时不会留下修复后自动补投的手动请求。响应丢失时沿用同一 `triggerId` 核对，已接受的回执不因后续安排修改而重新触发。
- 安排完成删除后，`GET /api/schedules/{id}` 返回 404，`GET /api/schedules/{id}/fires` 仍返回最近的执行记录（最多 50 条）；从未创建的安排两个接口都返回 404。
- 创建、修改、删除、触发和预览要求 API 进程能连接 `TEMPORAL_ADDRESS`，连接失败或超过 10 秒返回 503 `engine_unavailable`；读取不连接 Temporal。
