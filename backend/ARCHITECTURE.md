# Backend 架构

Core 按 Ports and Adapters 分层。调用传领域值和只读投影，不传 ORM 实例、Session 或万能 Context。

| 路径 | 职责 | 依赖边界 |
| --- | --- | --- |
| [`backend/app/domain`](app/domain/) | Workflow Package 定义与解析、受限 schema、映射、合并 DAG 与确定性编译、预算解析，以及工具、资源、计划、执行和展示的值合同。 | 只用标准库、pydantic、jsonschema、ruamel.yaml 和 `schemas/common.py` 的 `CamelModel`。 |
| [`backend/app/application`](app/application/) | 定义保存与导入、准备与 Launch、命令投递、Tool Gateway 与显式读缓存、执行投影、结果与效果投影、用量汇总。 | `domain`、本层和 `schemas` 的阅读模型；存储与传输只经本层的小型 `Protocol` 端口。 |
| [`backend/app/infrastructure`](app/infrastructure/) | 端口实现：PostgreSQL 存储与查询投影、Temporal Workflow/Activity/Schedule 与 Pydantic AI 集成、模型与 MCP I/O、凭据解析、资源许可、内容寻址存储和 Core 制品。 | `application`、`domain`、`schemas`、`core`、`db` 和外部 SDK。 |
| [`backend/app/api`](app/api/)、[`backend/app/main.py`](app/main.py) | HTTP 路由、请求校验和响应投影；`main.py` 负责中间件、错误映射、健康端点和挂载 `/api`；`api/platform_dependencies.py` 提供共享的持久化与 Launch 依赖，计划存储与 Temporal schedule 服务由 `api/platform_schedules.py` 装配。 | 组合根，可依赖以上各层；与 `workers` 互不导入，其他模块不导入二者。 |
| [`backend/app/workers`](app/workers/) | dispatcher、固定制品监管、持久 Worker 和 `ScheduleFireWorkflow` 的进程入口与组合根。 | 同上。 |
| [`backend/app/schemas`](app/schemas/) | HTTP 请求与响应模型；`common.py` 提供与传输无关的 `CamelModel`。 | `domain` 值类型和 `core/formatting.py`。 |
| [`backend/app/core`](app/core/) | 进程配置、凭据加密封装、API 错误与浏览器安全详情、数值与时间格式化、Logfire 配置。 | 不依赖其他 `app` 模块。 |
| [`backend/app/db`](app/db/) | SQLAlchemy engine 与 Session 工厂，供 API、持久 Worker 和 `schema_compatibility.py` 使用；dispatcher 以 `create_engine` 自建 engine，不经其中的 URL 规范化。 | `core/config.py`。 |
| [`backend/experiments`](experiments/) | 按需运行的[机制消融](experiments/ablation/README.md)（复用 `tests` 设施）和执行引擎选型探针（`engines/`，见[执行引擎比较](docs/engine-probes.md)）；不是产品入口。 | 产品代码不导入。 |

## 运行与证据

- [编译器](app/domain/compiler.py)合并显式依赖、输入映射与条件引用；编辑器和调度器只用同一个编译计划。就绪节点不等无关分支，整节点自动重试仅限全部工具显式只读的 Agent，且不延长总期限。
- [执行适配器](app/infrastructure/temporal_workflows.py)从 Temporal 历史恢复确认调用和已成节点；取消传播并等待终止，不撤销已发生的外部效果。已完成节点持久化终态后再传播取消；心跳超时或 worker 中断不冒充操作员取消。
- [模型网关](app/infrastructure/model_runtime.py)核验冻结凭据版本、输出上限及计量，记录已报告而非推算的用量。[工具网关](app/application/tool_gateway.py)区分逻辑 operation 与网络重试；重复投递等待当前所有者并重新读取结果，不并发执行同一写操作。所有者在得到插件结果前停止或失去租约时，只读工具重新读取，这类中断不占用其尝试次数；已发出过 attempt 的写工具仍先查询或去重核实，不盲目重投；每次请求前先记下 attempt，没有 attempt 的写调用从未发出，直接执行。只在冻结授权、发布及显式策略都允许时使用跨 Run 读缓存。
- [工具资源限制器](app/infrastructure/resource_limiter.py)用 PostgreSQL 在 Worker 间协调并发许可和请求间隔；未声明资源的工具使用 `plugin:<pluginId>` 的默认限制。没有取得许可的调用不发请求，记为失败而不是未知效果。这与节点并行、Agent 工具并发及模型 provider token 配额分别计算。
- [结果投影](app/application/result_projection.py)只读确认输出与冻结展示；旧快照无声明时保留通用值和产物。不原地改写旧定义来改变展示。[效果投影](app/application/effect_projection.py)只有冻结 effect 明确证明只读时才排除写入未知，冲突或缺失时按可能写入对待。历史查询只读已有证据，冻结分页的时间上界，不连接外部服务。
- [追踪](app/infrastructure/execution_tracing.py)传播 W3C `traceparent` 以关联运行，span 不是产品证据或业务耗时，不记录输入输出和原始异常。追踪服务不可用不妨碍读取产品证据。

## 持久执行与升级

[计划适配器](app/infrastructure/temporal_schedules.py)先保存期望定义再与引擎对账。只有 Temporal 计算日历、夏令时、重叠和补做；预览不写计划或启动 Run。Fire 等待所关联 Run 的实际终态，因此长任务仍参与重叠判断。等待尝试因租约丢失、暂停、重置或 worker 停止而结束时不取消 Run，由下一次尝试继续等待；fire 本身被取消时，先等进行中的启动或等待尝试在 Temporal 中有结果（取消、超时或失败都算），再以带重试的清理步骤按启动身份查找它启动的 Run：找到时照常记录取消请求，与收到取消的排队 Run 一样先交付仍未交付的启动、再交付取消，等到终态后结束；启动被拒时把 fire 记为失败并结束。找不到 Run 时，清理按同一身份登记 fire，把尚未结束的记为启动前取消（已因启动被拒结束的保留原因）；超时后仍在运行的启动尝试随后见到 fire 已结束便不再创建 Run，若已提交了 Run 则为它请求取消。Core 升级后 dispatcher 按原修订重写未来 action 的目标队列，不再创建用户修订；已触发的 fire 和 Run 保留原队列，失败的重绑定由下一轮重试。

Temporal 找不到关联 Run 的执行历史时，计划优先采用已保存的 fire 或 Run 终态。若读取前已确认启动但没有保留终态，fire 记为 `engine_history_unavailable` 并结束等待或清理，不推断 Run 结果。启动尚未确认且没有终态时仍可重试。已观察到开始执行的 Run 不因启动回执丢失而再次向引擎投递启动。

[Core 制品清单](app/infrastructure/core_artifacts.py)把可执行源码、依赖锁、运行时版本与应用版本绑定为 digest；Markdown 与外部 Workflow 数据不进入清单。Worker 为每个保留的闭包运行核验后的独立环境，不从当前 checkout 补代码。保留更多闭包会增加磁盘、环境和进程开销；删掉仍被引用的制品会阻止相关执行继续。恢复范围见[数据模型](../docs/data-model.md)。

## 入口

[进程及 API](README.md) · [HTTP 和模型预算合同](docs/api-contract.md) · [引擎探针](docs/engine-probes.md) · [机制消融与复现](experiments/ablation/README.md)
