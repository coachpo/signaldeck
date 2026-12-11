# SignalDeck 架构

SignalDeck 是模块化单体加独立业务插件。工作流是依据[版本化合同](docs/workflow-contract.md)读取的包数据，不是平台模块。Core、前端、构建和测试都不引用 `demo/`。

## 模块与部署边界

| 模块 | 职责与依赖方向 |
| --- | --- |
| [Core](backend/ARCHITECTURE.md) | FastAPI 接受任务与配置；PostgreSQL 保存定义、启动命令、查询投影和运行证据；dispatcher 投递命令；固定 Core 制品的 Worker 随 Temporal 历史执行 DAG。查询投影只接收事实，不能调度执行。 |
| [前端](frontend/ARCHITECTURE.md) | React SPA 解释通用工作流字段与结果合同。通过同源网关访问 Core 和受信插件挂载；插件业务页面不编入主站路由。 |
| [独立插件](plugins/README.md) | [Finance](plugins/finance/README.md) 拥有格式、报告和金融数据；[Notes](plugins/notes/README.md) 拥有笔记与只读资料页；[Digital Oracle](plugins/digital_oracle/) 提供无状态研究工具。插件共用窄 MCP runtime，互不导入，不导入 Core 或读取 Core 私有表。 |
| [部署与工具](docs/operations.md) | 同一个应用镜像承载 API、dispatcher、worker 与插件角色；角色在不同进程中运行，插件保有独立制品、环境和升级时序。PostgreSQL 与 Temporal Server 独立于应用镜像。 |

## 执行、读取和存储

1. **定义**：浏览器或导入客户端提交 YAML。Core 用同一解析与编译路径验证闭合 schema 并确定 DAG；保存只推进当前包修订指针。
2. **启动**：手动、重跑和定时复用 Launch。启动与本次输入、包修订、有效预算、资源绑定、凭据修订及 Core/插件制品一起冻结；Run、快照和启动命令同事务提交。
3. **执行**：dispatcher 把已提交命令交给 Temporal，按冻结 Core digest 路由。Worker 经模型 API 或 MCP 调用外部服务；工具、资源和发布身份在 I/O 边界核验。已确认调用不重做，写入效果无法确认时不盲目重投。
4. **读取**：PostgreSQL 保存执行事实，内容寻址存储保存大值及引擎 payload。主站历史、结果和证据使用冻结声明及已确认事实，不连接插件或 Temporal，不解析凭据。插件自有页面单独处理业务数据；离线不影响 Core 的历史阅读。

## 契约与决策

- [产品行为](docs/product.md)、[术语](docs/glossary.md)、[端到端验收](docs/platform-e2e.md)
- [工作流版本合同](docs/workflow-contract.md)、[可独立导入的示例](docs/workflow-examples.md)
- [数据所有权、恢复与演进](docs/data-model.md)、[独立插件合同](docs/writing-extensions.md)
- [Temporal 选型](docs/adr/0001-temporal-for-durable-execution.md)、[共享镜像与独立插件发布](docs/adr/0002-shared-image-independent-plugin-releases.md)
