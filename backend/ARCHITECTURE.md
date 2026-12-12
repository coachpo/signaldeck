# Backend 架构

Core 按 Ports and Adapters 分层。调用传领域值和只读投影，不传 ORM 实例、Session 或万能 Context。

| 模块 | 职责 | 依赖边界 |
| --- | --- | --- |
| [`backend/app/domain`](app/domain/) | 定义与编译工作流、执行和工具合同。 | 只用标准库、pydantic、jsonschema、ruamel.yaml 和 `schemas/common.py` 的 `CamelModel`。 |
| [`backend/app/application`](app/application/) | 准备与启动、投递、工具调用及查询投影。 | `domain`、本层和 `schemas` 的阅读模型；存储与传输只经本层的小型 `Protocol` 端口。 |
| [`backend/app/infrastructure`](app/infrastructure/) | 将端口接入 PostgreSQL、Temporal、模型和 MCP。 | `application`、`domain`、`schemas`、`core`、`db` 和外部 SDK。 |
| [`backend/app/api`](app/api/)、[`backend/app/main.py`](app/main.py) | HTTP 组合入口，负责请求校验、响应与错误映射。 | 组合根，可依赖以上各层；与 `workers` 互不导入，其他模块不导入二者。 |
| [`backend/app/workers`](app/workers/) | 命令投递、制品监管、持久执行与计划触发。 | 组合根，与 API 层互不导入。 |
| [`backend/app/schemas`](app/schemas/) | 声明 HTTP 读写模型和协议别名。 | `domain` 值类型和 `core/formatting.py`。 |
| [`backend/app/core`](app/core/) | 配置、加密、错误与序列化。 | 不依赖其他 `app` 模块。 |
| [`backend/app/db`](app/db/) | 构造数据库引擎和 Session。 | `core/config.py`。dispatcher 以 `create_engine` 自建 engine，不经 `db` 的 URL 规范化。 |
| [`backend/experiments`](experiments/) | [机制消融](docs/ablation.md)（复用 `tests` 设施）和执行引擎选型探针（`engines/`，见[执行引擎比较](docs/engine-probes.md)） | 产品代码不导入。 |

## 运行与证据

- [编译器](app/domain/compiler.py)的计划由编辑器和调度器共用。就绪节点不等无关分支，整节点自动重试仅限全部工具显式只读的 Agent，且不延长总期限。
- [执行适配器](app/infrastructure/temporal_workflows.py)从 Temporal 历史恢复确认调用和已成节点；取消传播并等待终止，不撤销已发生的外部效果。已完成节点持久化终态后再传播取消；心跳超时或 worker 中断不冒充操作员取消。
- [模型网关](app/infrastructure/model_runtime.py)核验冻结凭据版本、输出上限及计量，记录已报告而非推算的用量。[工具网关](app/application/tool_gateway.py)区分逻辑 operation 与网络重试；重复投递等待当前所有者并重新读取结果，不并发执行同一写操作。所有者在得到插件结果前停止或失去租约时，只读工具重新读取，这类中断不占用其尝试次数；已发出过 attempt 的写工具仍先查询或去重核实，不盲目重投；每次请求前先记下 attempt，没有 attempt 的写调用从未发出，直接执行。只在冻结授权、发布及显式策略都允许时使用跨 Run 读缓存。
- [工具资源限制器](app/infrastructure/resource_limiter.py)用 PostgreSQL 在 Worker 间协调并发许可和请求间隔；未声明资源的工具使用 `plugin:<pluginId>` 的默认限制。没有取得许可的调用不发请求，记为失败而不是未知效果。这与节点并行、Agent 工具并发及模型 provider token 配额分别计算。
- [结果投影](app/application/result_projection.py)只读确认输出与冻结展示；旧快照无声明时保留通用值和产物。不原地改写旧定义来改变展示。[效果投影](app/application/effect_projection.py)只有冻结 effect 明确证明只读时才排除写入未知，冲突或缺失时按可能写入对待。历史查询冻结分页的时间上界。
- [追踪](app/infrastructure/execution_tracing.py)传播 W3C `traceparent` 以关联运行，span 不是产品证据或业务耗时，不记录输入输出和原始异常。追踪服务不可用不妨碍读取产品证据。

## 持久执行与升级

[计划适配器](app/infrastructure/temporal_schedules.py)先保存期望定义再与引擎对账。Fire 等待所关联 Run 的实际终态，因此长任务仍参与重叠判断。等待尝试因租约丢失、暂停、重置或 worker 停止而结束时不取消 Run；fire 本身被取消时，先等进行中的启动或等待尝试结束，再按启动身份查找 Run：找到时照常记录取消请求，先交付仍未交付的启动、再交付取消，等到终态后结束；启动被拒时把 fire 记为失败并结束。找不到 Run 时，把尚未结束的 fire 记为启动前取消；超时后仍在运行的启动尝试随后见到 fire 已结束便不再创建 Run，若已提交了 Run 则为它请求取消。Core 升级后 dispatcher 按原修订重写未来 action 的目标队列，不再创建用户修订；已触发的 fire 和 Run 保留原队列，失败的重绑定由下一轮重试。

Temporal 找不到关联 Run 的执行历史时，计划优先采用已保存的 fire 或 Run 终态。若读取前已确认启动但没有保留终态，fire 记为 `engine_history_unavailable` 并结束等待或清理，不推断 Run 结果。启动尚未确认且没有终态时仍可重试。已观察到开始执行的 Run 不因启动回执丢失而再次向引擎投递启动。

[Core 制品清单](app/infrastructure/core_artifacts.py)把可执行源码、依赖锁、运行时版本与应用版本绑定为 digest；Markdown 与外部 Workflow 数据不进入新清单，但 [Dockerfile](../Dockerfile) 和[包元数据](pyproject.toml)依赖 `backend/README.md` 路径。Worker 为每个保留的闭包运行核验后的独立环境，不从当前 checkout 补代码。删掉仍被引用的制品会阻止相关执行继续。恢复范围见[数据模型](../docs/data-model.md)。

## 入口

[进程及排障](README.md) · [本地验证](CONTRIBUTING.md) · [HTTP 和模型预算合同](docs/api-contract.md)
