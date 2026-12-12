# 平台端到端验收

> **读取时机**：选择平台用户流程、运行边界或插件网关的回归前。
> **适用路径**：`frontend/e2e/**`、`docker/verify_deployment.py`、`backend/tests/test_durable_runtime*.py`

## 验收标准

A01–A18 是当前产品的可观察执行与证据合同。

| 编号 | 产品验收合同 |
| --- | --- |
| A01 | 接入第三个非金融插件，仅增加插件制品和配置即可被 Agent 使用；不修改或重新交付核心业务代码；插件可独立部署和升级。 |
| A02 | 未启用插件配置无效或启动失败时，通用 API、历史读取和无关 Agent 仍可使用；历史读取不初始化该插件。 |
| A03 | 同一 Agent 定义用于不同节点和 Workflow；修改依赖只修改节点；模型策略与确定性策略均通过统一契约执行，Agent 递归调用被拒绝。模型次数、工具次数和时间始终有界；累计模型用量可明确不设限，单次输出策略独立配置，调用间无隐式会话。 |
| A04 | 仅通过 inputMapping 或条件引用即可形成调度边；额外 dependsOn 与推导边合并；合并图中的环或无效引用在编译时被定位，编辑器显示边及来源。节点输入、Agent 输出及最终 Workflow 输出映射也遵守 schema 和显式缺失值语义。 |
| A05 | 独立分支实际并行；节点自身依赖满足后即可运行，无关慢分支不构成全局屏障；Workflow 并行不依赖模型并行工具能力。 |
| A06 | 依赖失败、条件跳过、允许缺失的汇聚和取消均具有确定结果；未产出的输出不被伪造，运行图能区分失败、依赖阻断和跳过。 |
| A07 | 在模型或工具结果确认保存后中断 Worker，恢复保留已确认调用和成功兄弟节点；Agent 后续工作继续执行，重试证据能区分节点、操作和网络尝试。 |
| A08 | 写操作响应丢失时保留同一 operationId 并记录 unknown；通过查询或去重核实效果；无法核实时保持可见未知状态，不盲目重复写入。并发投递不重复执行同一逻辑写入；后续尝试失败不会把既有 unknown 错记为效果未发生。 |
| A09 | 关闭浏览器不影响运行；取消请求阻止新调度并传播到活动调用，显示实际停止情况；重试不延长总 deadline，已发生效果不被描述为已撤销。重复取消只转发一次，终态提交保持完整；MCP 停止通知在有限时间内发送。 |
| A10 | 修改定义或发布插件后，已有 Run 仍使用冻结的定义、契约、授权和制品；绑定制品缺失时明确失败；成功输出不能被后续执行覆盖。冻结范围包括模型配置、非敏感资源及核心执行制品；不承诺外部数据或模型答案恒定。 |
| A11 | 同 Run 恢复可复用已确认结果；新 Run、rerun 和定时运行默认获取新数据；跨 Run 缓存只在显式策略允许时命中，并可检查来源及新鲜度。 |
| A12 | 在平台事务提交后、引擎启动前制造中断，恢复后启动命令不会丢失；重复投递不会产生第二个逻辑 Run；查询投影不能独立领取或恢复任务。 |
| A13 | 工具目录、模型声明和执行分发使用同一契约；同名工具跨插件不冲突；未经授权工具、资源或不符合 schema 的输入输出在边界被拒绝。 |
| A14 | 模型消息、快照、执行引擎 payload、读取、导出、日志及诊断不含原始凭据；模块间不传 ORM/Session 或万能 Context；Plugin 不直读核心私有表。Core 与插件双向保持私有数据和访问凭据边界。 |
| A15 | 可按 Run、节点、Agent 尝试、模型调用、工具操作和网络尝试检查输入输出与错误；依赖和产物来源可单独追溯，大产物通过不可变引用读取。外部追踪服务停止时，平台证据和内容寻址产物仍可读取。 |
| A16 | Temporal 是唯一执行引擎；它与 Prefect、Hatchet 的同场景比较及各探针的覆盖范围和限制见[执行引擎比较](adr/0001-temporal-for-durable-execution.md)，未测能力不记为验收通过。 |
| A17 | 定时触发按明确时区、重叠和错过策略运行，实际工作尚未完成时仍被计入重叠判断；每次触发保留来源和独立运行身份。 |
| A18 | 核心领域不依赖 HTTP/ORM/MCP 具体实现或插件业务代码；策略可通过小接口替换；业务差异通过定义和组合表达，执行状态与查询投影保持单向事实边界。 |

所有模式和独立插件页面还须满足以下操作合同。

| 范围 | 操作验收合同 |
| --- | --- |
| 任务与连接 | 符合公开契约的工作流可从普通表单开始并读到其声明的正文或保存回执；缺少连接时保留输入并可就地补齐；开始前自动展示本次有效设置，变更绑定需要可见确认，响应丢失后重试不重复创建 Run。 |
| 显示模式与输入复用 | 模式切换不写入任务、资源或计划，也不丢失已填字段、未完成输入或执行策略；离开返回保留内存草稿，刷新关闭前提示保存，服务器任务草稿可刷新恢复；命名配置、仅收藏和显式 `null` 输入可区分；定义变化保留旧输入并要求重新核对；复用历史输入保留原修订和来源。 |
| 结果与历史 | 正文、保存确认、缺失信息和真实状态优先显示；未知效果和取消请求可辨认，可能写入的未知结果重跑前需明确核实；跨页搜索、当地日期筛选、进入执行过程后返回及刷新均保留应有查询上下文；未确认重跑刷新后沿原命令身份恢复。 |
| 自动执行 | 从任务或结果继承输入，只有保存才启用；常用频率、组合日历、固定间隔、时区和执行策略通过控件可往返保留；时间预览区分待保存与已生效安排；暂停、手动触发、修改失败和来源按实际状态展示。 |
| 专家制作 | 字段、步骤、条件、来源、服务、预算和流程图共享同一工作流定义，文件导入导出无需源码编辑。 |
| 产品语言与恢复 | 所有页面、对话框、提示、错误、空状态、加载状态、结果及插件页面均不暴露平台实现细节，专家或折叠区域无例外；每一步说明当前状态、所需操作及后果，错误保留可执行的恢复方式，用户原文和业务附件不改写。 |

### 解耦验收

| 编号 | 可观察合同 |
| --- | --- |
| D01 | 导入一个使用全新包名、Workflow 名和业务字段的合法包后，任务自动可发现，可完成输入、准备、执行、阅读结果及设置重复执行；无需修改 Core/前端代码或注册任务名单。 |
| D02 | 同一包经显式外部目录导入或普通导入得到相同内容修订及执行语义；重复初始化不覆盖操作者修订。平台默认不导入工作流，构建、启动与测试不依赖或引用 `demo/` 及其中内容；没有该目录时仍可导入和执行任意有效包。 |
| D03 | 表单标签、帮助和默认值随定义更新；保留未填、显式 null、空值及用户已填值的区别。合法但普通表单不支持的输入仍可完整编辑，不能导致任务消失或丢字段。 |
| D04 | 业务字段改名并同步声明后，结果仍按声明呈现；平台不因某个字段恰好叫 includeRisk、reportId 或 collection 而附加业务含义。正常跳过可选分支不自动等于业务资料不完整；真实失败、取消及 unknown 证据始终可见。 |
| D05 | 仅更新独立分发的工作流数据，不改变 Core 可执行制品 digest，也不要求重新构建前端；历史 Run 保留原包、展示声明、资源/插件绑定及 Core 制品身份。 |
| D06 | 插件离线时，已确认输出、通用产物与执行证据仍可读取；业务页面链接及专用业务解释由公开声明或插件提供，Core 不拼接 Finance/Notes 专用路由或读取其业务表。 |

## 验证边界

本地受控服务上的测试不证明外部模型与金融 provider 的真实可用性、额度和费用，执行成功也不代表研究质量。Playwright 自动化和代理浏览器演练只证明实际演练过的场景，不代表真实用户研究。

## 执行层与场景选择

- [后端验证](../backend/tests/AGENTS.md)用真实 PostgreSQL；验证恢复、取消和未知写入时包含真实 Temporal 与相关插件进程，外部 provider 均受控。按场景在 `backend/` 运行 `uv run pytest <测试路径>`。
- [默认 Playwright](../frontend/playwright.config.ts)覆盖任务到证据的用户流程，包含插件离线但不停止 Temporal；改动插件 host、挂载或页面走[同源集成配置](../frontend/playwright.integrated.config.ts)；更改引擎停止后仍须读取的历史路径走[故障配置](../frontend/playwright.fault.config.ts)，只停止启动器自有进程。
  在 `frontend/` 分别用 `pnpm test:e2e`、`pnpm exec playwright test --config playwright.integrated.config.ts` 或 `pnpm exec playwright test --config playwright.fault.config.ts`。
- 网关安全相关改动验证真实 Nginx：`python3 docker/test_plugin_gateway.py`。改动镜像或 Compose 运行边界时另按[运维](operations.md#健康检查与本地验证)隔离验证；健康探针不能替代运行和证据回归。
- 按[贡献指南](../CONTRIBUTING.md#检查测试与构建)准备并执行检查。用户流程需人工复核时，以可见 UI 完成正常和恢复路径；夹具 API 仅用于准备，代码与 API 可辅助诊断。保留前后截图交付证据。

## 浏览器场景

| Spec（[frontend/e2e](../frontend/e2e/)） | 覆盖合同 |
| --- | --- |
| `tasks.spec.ts` | 任务就地补连接、同身份重试、结果阅读与 Markdown 下载、输入复用及四宽度。 |
| `history.spec.ts` | 非 UTC 浏览器的当地日期筛选、零点跳时和结束日期的微秒边界、服务端分页快照、详情或执行过程返回时的查询上下文。 |
| `result-reading.spec.ts` | 五种视口下用鼠标滚轮和键盘阅读长结果，并能到达执行证据操作。 |
| `runs.spec.ts` | 取消最终停止，无虚构结果。 |
| `faults.spec.ts` | 取消后写入效果未知、重跑需核实、插件离线后仍可读和导出结果；故障配置再停止 Temporal。 |
| `scheduled-tasks.spec.ts` | 时区与重叠、补做、同步失败与来源；删除后从 Run 回到只读触发记录；普通与专家模式往返自定义安排。 |
| `parameters.spec.ts` | 根数组手动及定时启动、精确保留显式 null 根。 |
| `decoupling.spec.ts` | 批量导入、schema/2 默认、提示排序、旧配置显式补齐、改名与类似业务字段、冻结结果及并发 missing-only（D01–D04、D06）。 |
| `workflow-packages.spec.ts` | 导入、控件编辑、日期形文本往返、依赖图与循环诊断、关闭浏览器后继续执行。 |
| `expert.spec.ts`、`expert-resources.spec.ts` | 草稿跨页面或模式保留但不提交，文件往返与诊断定位，图缩放和四宽度；服务草稿不保存凭据到浏览器持久存储。 |
| `resources.spec.ts` | 保存和刷新时凭据只写。 |
| `model-usage.spec.ts` | 输出预算、草稿复原、绑定变化拒绝启动后丢失解锁回执及同请求恢复、结果和执行过程中的冻结预算、继承设置进入重复安排及可读用量。 |
| `shell.spec.ts` | 通用主站导航、非安全上下文、复制和导出一致、失败 chunk 只重载一次、四宽度溢出。 |
| `integrated-plugins.spec.ts` | 通用宿主导航和深链、Finance 草稿与四宽度、Notes 在 HTTP 下复制、被禁用或缺失的挂载。 |

## 当前验收记录

A01–A18、D01–D06 与上述操作及浏览器场景均无可核实的逐场景通过提交，也没有“已评估至”基点；按[记录规则](../CONTRIBUTING.md#验证改动)选择场景。以下是最近一次本地验收（2026-12-12）。

受验对象是基于 `2a7b88029d126c0b49e1258773fef8d408ad75ea` 的未提交工作树，初始 `main` 工作树干净。各表按[验收标准](#验收标准)核对可观察行为，不是该提交的通过记录，也不是生产或外部服务验收。

### 流程清单

“已实现”仅指该行描述的路径。“部分”会列出未覆盖的能力。代码依据与原有回归分开列；最后一列是首批实际检查。**P** 为后端 pytest（涉及持久化时使用新 PostgreSQL 库），**V** 为 Vitest 组件或纯函数，**B** 为本机 Chromium，**I** 为独立镜像冒烟。B 中的插件进程、数据库和 Temporal 在本机实际运行，外部模型和行情受控；组件模拟、协议模拟不代表外部服务可用。

| 入口与状态 | 代码确认：关键交接与失败收敛 | 已有测试依据 | 本次验证与可见结果 |
| --- | --- | --- | --- |
| 工作流制作、文件导入导出 · 已实现 | [编辑器](../frontend/src/pages/platform/packages.tsx) → [包 API](../backend/app/api/platform_packages.py) → 解析、编译、规范化、不可变修订。错误文件保留原稿，已有包更新需确认。 | [平台 API](../backend/tests/test_platform_api.py)、[专家制作](../frontend/e2e/expert.spec.ts) | P/V/B：日期形文本保存和重开不换类型；编辑器不能读取的文件不会替换原稿；标识 `new` 的已有包与新建草稿分开。 |
| 开机导入与独立分发 D01、D02、D05 · 已实现，局部验证 | [目录入口](../backend/app/infrastructure/package_seeds.py)与[逐项导入](../backend/app/application/package_import.py)复用包修订；坏文件独立报错，默认只补缺失定义。 | [导入与并发用例](../backend/tests/test_platform_api.py)、[制品](../backend/tests/test_core_artifacts.py) | P/B：同一包并发导入分别返回 `created`、`preserved`；改定义后原 Run 保留旧快照。未对已有安装目录做启动演练。 |
| DAG、参数映射、条件 A03–A06 · 已实现 | [编译器](../backend/app/domain/compiler.py) → [执行工作流](../backend/app/infrastructure/temporal_workflows.py)。合并顺序、输入及条件边，拒绝环、递归、错误引用；跳过不虚构输出。 | [编译](../backend/tests/test_dag_compiler.py)、[真实引擎](../backend/tests/test_durable_runtime.py)、[汇聚](../backend/tests/test_durable_runtime_boundaries.py) | P/B：独立分支并发，已就绪的下游不等无关慢分支；显式缺失回退得到预期输出，循环可定位且未保存。 |
| 任务发现、生成表单 D01、D03、D04 · 已实现 | [任务页](../frontend/src/pages/platform/task-page.tsx) → [声明驱动的控件](../frontend/src/components/platform-authoring/generated-form/value-editor.tsx) → 准备。已有输入不自动补默认。 | [输入](../frontend/src/pages/platform/task-inputs.test.tsx)、[根类型](../frontend/e2e/parameters.spec.ts) | V/B：改名字段、根数组、显式 null 保留；旧配置补齐后最终 Run 保留原摘要、显式空对象和十进制值，原配置没被改写。 |
| 草稿、配置、收藏 · 已实现 | [任务启动页](../frontend/src/pages/platform/task-launch.tsx) → [草稿](../backend/app/infrastructure/task_draft_store.py)或[常用配置](../backend/app/infrastructure/task_preset_store.py)。草稿可不完整，过期修订拒绝覆盖，收藏不执行。 | [草稿](../backend/tests/test_task_drafts.py)、[配置](../backend/tests/test_task_presets.py) | P/V/B：未填、空值和仅收藏可区分；类型变化升版，待确认时修改拒绝；名称自动适配长度，重投保留原名。 |
| 连接、插件登记 A01、A02、A13、A14 · 已实现，受控验证 | [资源 API](../backend/app/api/platform_resources.py) → 加密配置和发布指针 → [准备检查](../backend/app/application/task_preparation.py)。不探测上游；授权、凭据或发布变化需重新核对。 | [凭据](../backend/tests/test_encrypted_jsonb.py)、[发布隔离](../backend/tests/test_durable_runtime_dynamic_catalog.py)、[连接](../frontend/e2e/resources.spec.ts) | P/V/B：缺连接就地补齐，秘密不回填；换凭据不改用新值，旧核对令牌被拒；未启用的异常插件不阻止无关任务。 |
| 开始、重跑、修改输入 A10–A12 · 已实现 | [启动服务](../backend/app/application/launch.py) → [Run、快照与命令](../backend/app/infrastructure/platform_run_store.py) → [投递](../backend/app/application/dispatch.py)。同意图重试用原身份，冲突报 409；重跑另建 Run。 | [任务 API](../backend/tests/test_task_experience.py)、[持久化](../backend/tests/test_platform_persistence.py)、[任务浏览器](../frontend/e2e/tasks.spec.ts) | P/V/B：主动丢首个响应后同一身份重投；新 Run 继承原修订、来源和预算，旧输出不变，绑定变化拒绝启动。 |
| 中断、取消、恢复 A07–A10、A12、A16 · 已实现，局部验证 | dispatcher → 固定 Core 队列 → Temporal；[终态投影](../backend/app/infrastructure/platform_projection_store.py)只接收事实。取消不撤销已产生的效果。 | [Worker 恢复](../backend/tests/test_durable_runtime.py)、[取消](../backend/tests/test_durable_runtime_cancel.py)、[停止投影](../backend/tests/test_execution_projection.py) | P/B：中断测试 Worker 后复用已确认结果；关闭浏览器仍完成；引擎及测试插件停止后仍能读历史。仅测所选 Temporal，不重做候选引擎对比。 |
| 工具调用、缓存和效果核对 A08、A11、A13–A15 · 已实现 | [工具网关](../backend/app/application/tool_gateway.py) → [MCP 传输](../backend/app/infrastructure/mcp_transport.py) → [独立 runtime](../plugins/runtime/plugin_runtime/server.py)。检查授权和线格式；写入丢响应先核实，不能确认时保留 `unknown`。 | [重投](../backend/tests/test_operation_redelivery.py)、[并发写](../backend/tests/test_tool_gateway_overlap.py)、[缓存](../backend/tests/test_durable_runtime_cache.py)、[插件进程取消](../backend/tests/test_durable_runtime_plugin_stop.py) | P/B/I：同一逻辑写不重复执行；作用域或声明类型变化被拒；已确认结果不可改写；显式读缓存有来源和时效。 |
| 用量与预算 A03、A15 · 已实现，受控验证 | [预算解析](../backend/app/domain/budgets.py) → [模型调用](../backend/app/infrastructure/model_runtime.py) → [用量汇总](../backend/app/infrastructure/model_usage.py)。缺失计量与零分开。 | [模型上限](../backend/tests/test_model_output_enforcement.py)、[用量](../backend/tests/test_model_usage.py)、[预算浏览器](../frontend/e2e/model-usage.spec.ts) | P/V/B：每次助手按冻结值执行；结果、执行过程与继承安排一致；受控两次调用计 6 个输入、4 个输出 token。额度不足有失败及调整入口，不是供应商账单。 |
| 结果、证据与附件 A06、A15、D04、D06 · 已实现 | [结果投影](../backend/app/application/result_projection.py) → [详情](../frontend/src/pages/platform/result-view.tsx)及[执行过程](../frontend/src/pages/platform/runs.tsx)。仅确认内容提升为结果，失败、跳过、未知分别表示。 | [展示声明](../backend/tests/test_result_declarations.py)、[故障浏览器](../frontend/e2e/faults.spec.ts) | P/V/B：尝试数按实际助手记录计算；未确认读取不提示已写，网络尝试不取代操作终态。附件不重复显示成引用正文，普通业务文件元数据仍可读。 |
| 复制、导出、比较 · 已实现，轮询交错用模拟验证 | [来源选择](../frontend/src/pages/platform/result-delivery.ts) → [附件读取](../frontend/src/hooks/use-result-delivery.ts) → [导出](../frontend/src/pages/platform/result-export.tsx)或[比较](../frontend/src/pages/platform/result-compare.tsx)。 | [导出](../frontend/src/pages/platform/result-export.test.tsx)、[比较](../frontend/src/pages/platform/result-compare.test.tsx) | V/B：前插分节、同摘要不同来源、迟到响应不串项；不完整投影阻止复制并可取消选择；无法可靠定位的旧序号链接要求重选，附件不自动读取。 |
| 历史搜索与分页 · 已实现 | [历史页](../frontend/src/pages/platform/result-history.tsx) → [服务端筛选](../backend/app/infrastructure/run_history.py)。以当地日历日筛选；返回保留页码，刷新重取首页。 | [历史浏览器](../frontend/e2e/history.spec.ts)、[历史 API](../backend/tests/test_task_experience.py) | P/V/B：27 条记录翻页、进入执行过程后返回，新增一条刷新为 28；零点跳时的结束日显示不漂移，日末最后 1 微秒计入、次日排除。 |
| 个人标记、备注与执行更新 · 已实现，交错用模拟验证 | [个人标记](../frontend/src/pages/platform/result-metadata.tsx) → [标记事务](../backend/app/infrastructure/result_metadata_store.py)与[更新列表](../backend/app/infrastructure/attention_store.py)。同一事实不重复生成更新。 | [更新和冲突](../backend/tests/test_result_organizer.py)、[备注](../frontend/src/pages/platform/result-metadata.test.tsx) | P/V：旧回执不清掉新编辑，失败可恢复，多窗口修改仍须核对；刷新保留视图、不请求旧页；已查看的未知效果仍待核实。 |
| 设置重复执行、预览与修改 A17 · 已实现 | 任务或结果 → [安排编辑器](../frontend/src/pages/platform/schedules.tsx) → [计划 API](../backend/app/api/platform_schedules.py) → Temporal 预览与同步。新请求与业务输入变更按当前定义校验。 | [安排控件](../frontend/src/pages/platform/schedules.test.tsx)、[日历与重叠](../backend/tests/test_target_schedules.py) | P/V/B：读取失败可重试，不用空输入代替原结果；时区、补做和重叠策略往返；旧输入失效仍可暂停或调整时间，改预算或输入仍校验。 |
| 触发、暂停、删除与来源 A10、A17 · 已实现，历史列表有限 | [列表和详情](../frontend/src/pages/platform/use-schedule-trigger.ts) → [同步与触发](../backend/app/infrastructure/temporal_schedules.py) → [fire](../backend/app/workers/schedule_fire.py) → Run 或可读启动失败。 | [计划浏览器](../frontend/e2e/scheduled-tasks.spec.ts)、[触发存储](../backend/tests/test_target_schedules.py) | P/V/B：无效日历拒绝不遗留新命令；未交付命令按当前队列确认；丢回执重投只执行一次；跨页暂停不被旧草稿撤回。删除后只读最近 50 条，不提供全部 fire 的翻页查询。 |
| 独立应用与 Notes A01、A02、A14、D06 · 已实现 | [主站宿主](../frontend/src/features/plugin-host/plugin-host.tsx) → [同源桥接](../frontend/src/plugin-ui/bridge.ts) → [Notes](../plugins/notes/notes_plugin/main.py)。工具受集合授权约束，来源、笔记和回执同事务。 | [Notes 工作区](../backend/tests/test_notes_workspace.py)、[独立插件](../backend/tests/test_independent_plugins.py)、[同源浏览器](../frontend/e2e/integrated-plugins.spec.ts) | P/B/I：跨集合引用拒绝，写失败回滚；从确认结果打开、复制并返回；受控第三方页面深链、旧挂载、禁用和缺失挂载分别验证。 |
| Finance 格式与报告 · 已实现 | [页面](../plugins/finance/web/app.js) → [编译器](../plugins/finance/finance_plugin/services/template_compiler_service.py) → 报告保存与下载。预览变化拒绝，任务报告不可覆盖。 | [HTTP](../backend/tests/test_finance_api.py)、[浏览器](../backend/tests/test_finance_page.py)、[独立检查](../plugins/finance/tests/test_finance_ux.py) | P/B/I：可选证券留空不选全局最新，旧预览报 409；切页延迟、503、写入中回退不混用报告与格式。 |
| Finance 数据工具 · 已实现，数据源仅模拟 | 授权范围 → [日线事件](../plugins/finance/finance_plugin/price_event_tools.py)、[持仓](../plugins/finance/finance_plugin/holder_tools.py)、[预期](../plugins/finance/finance_plugin/estimate_tools.py)等工具。 | [事件扫描](../backend/tests/test_finance_price_event_tool.py)、[持仓与预期](../backend/tests/test_finance_holders_estimates_tools.py)、[行情适配](../backend/tests/test_finance_yahoo_quote_provider.py) | P/B：确定性行情、授权证券与基准、未完成交易日、缺口和截断、线格式验证。未验证任何外部实时数据。 |
| Oracle 采集与研究合并 · 已实现，来源仅模拟 | [Oracle](../plugins/digital_oracle/oracle_plugin/main.py) → [原文](../plugins/digital_oracle/oracle_plugin/research_documents.py) → [Finance 合并](../plugins/finance/finance_plugin/research_collection.py)。过截止时刻或无可靠时间的证据不提升为已核实。 | [原文与事件](../backend/tests/test_research_sources.py)、[宏观序列](../backend/tests/test_research_sources_macro.py)、[市场合并](../backend/tests/test_research_market_collection.py) | P：模拟目录、HTML、纯文本和合并，核对接收时间、证据来源与覆盖；缺配置不调用，未用真实 SEC 或宏观服务。 |
| 研究监测、报告与回执 · 已实现 | [监测](../plugins/finance/finance_plugin/research_monitor.py)冻结截止、选有效基线 → [报告工具](../plugins/finance/finance_plugin/research_tools.py)核对同一 Run 的快照 → 保存不可变正文。 | [监测](../backend/tests/test_research_monitor.py)、[预测合约](../backend/tests/test_research_monitor_prediction.py)、[报告](../backend/tests/test_research_tools.py) | P：无可用证据不建基线；可选失效来源不触发或污染下次对比；有效规则变化触发，旧快照晚完成不回退头指针；回执重放不重写报告。 |
| 平台边界 A14、A18 · 局部核实 | [架构](../ARCHITECTURE.md)与[数据库模型](data-model.md)。Core 与插件不直接导入彼此业务代码，表归属与凭据读取分离。 | [数据库隔离](../backend/tests/test_independent_plugins.py)、[schema 检查](../backend/tests/test_schema_compatibility.py) | P/静态：隔离角色无法读取 Core 私表；缺列或不可省略的额外列被拒。AST 只检查直接导入，不等同于全量数据流审计。 |

### 补齐的流程及影响

| 原有缺口与依据 | 当前可观察结果 | 调用方与契约 |
| --- | --- | --- |
| 任务控件按 `inputHints` 的顺序渲染，专家制作却只能删除、重建提示才能改顺序。 | 可整项上移，控件种类、示例和引用随之移动。已声明展示但没有分节时，提示添加或恢复，不能误导用户认为仍会显示通用结果。 | [制作控件](../frontend/src/pages/platform/package-presentation.tsx)和使用同一输入声明的任务、安排；沿用 `signaldeck.presentation/1`。 |
| 已保存的输入不自动补默认。旧配置缺少合法的必填空对象时没有子控件可填，无法通过准备。 | 用户可显式确认空对象、列表或文字。未操作仍缺失，不满足最低数量/长度仍拒绝。浏览器回归从旧配置走到已确认结果，查回的原配置不变。 | [共享表单](../frontend/src/components/platform-authoring/generated-form/value-editor.tsx)、[跨栈场景](../frontend/e2e/decoupling.spec.ts)。不改变已有包、草稿或 Run。 |
| 已删除安排的结果和执行更新仍有来源链接，详情返回 404，而保留的 `/fires` 仍能读取。 | 可回到只读记录，查看失败原因或打开结果。未知标识、历史不可读、创建恰好完成三种情况不误报删除。 | [只读历史](../frontend/src/pages/platform/schedule-fire-history.tsx)、[导航测试](../frontend/src/pages/platform/schedule-fire-history.test.tsx)。复用既有 GET，不恢复任何写操作。 |
| 整体存为附件的通用结果曾有重复的引用分节；插件响应与节点映射后的展示并不等价。 | 附件只作为附件出现。无展示声明的成功工具输出可按自身证据显式读取、选入；无法确认来源或已声明其他展示时，不将工具响应当作节点正文。 | [结果 API](../backend/app/application/result_projection.py)、[阅读与导出](../frontend/src/pages/platform/result-artifact-presentation.test.tsx)、[比较](../frontend/src/pages/platform/result-compare.test.tsx)。通用分节数量可能减少，混合附件的旧位置链接需重选。 |
| SEC 自动发现已取得接收时间，但传到原文时只用于 HTML，受支持的纯文本丢失时间。 | 纯文本与 HTML 同样按接收时间判定；恰好截止或更晚的原文没有正文、摘录或证据。直接指定且无时间的文件仍不认定为已核实。 | [原文与合并用例](../backend/tests/test_research_sources.py)；沿用 `research-sources/v1`，未新增来源。 |

### 首批验证

macOS arm64，Python 3.13.13、uv 0.12.22、Node 24.21.0、pnpm 10.30.1、Playwright 1.62.1、Temporal CLI 1.8.3（Server 1.31.2）。在清空继承环境后使用本地依赖，uv 与包管理器离线运行。PostgreSQL 16.16 使用新建、仅绑定回环地址的 `pgvector/pgvector:pg16` 容器和临时内存卷；`TEST_DATABASE_URL`、`DATABASE_URL` 只指向该目标，pytest 和浏览器启动器各自创建独立数据库。复跑前须另设隔离目标及 [Temporal 可执行文件](../CONTRIBUTING.md#temporal-cli)，不能沿用在用实例。各轮浏览器测试独占端口、临时构建目录和引擎。表内省略临时目录实值、测试连接串和重复的环境前缀。

| 工作目录 | 实际命令 | 结果与边界 |
| --- | --- | --- |
| `backend/` | `uv sync --frozen --check --offline` | 108 个包，`Would make no changes`。 |

首批的其余检查在第 10 轮以相同命令重跑，结果以[第 10 轮本地检查与交接](#第-10-轮本地检查与交接)为准。受控服务的 `plugin_operation_error`、`Scheduled launch was rejected` 属于明确断言的故障路径。

### 未验证与受阻边界

- **未实现的接口能力**：安排触发查询没有分页参数，详情只覆盖最近 50 条。执行更新是当前事实列表，不提供完整事件回放；没有以这两项为由改动历史数据或扩大接口。
- **尚未核实**：未枚举所有合法包、设备、第三方插件或动态导入组合，未评判外部回答的研究质量。工作流与本仓库 runtime 的数字回归不证明任意外部 SDK 的数字解析精度。
- **本轮不允许验证**：真实 Gateway、外部真实服务、真实账户、服务器、在用数据与生产模式部署验收均未触达。依赖 `compose.production.yml` 的 `docker/verify_deployment.py` 未执行，不能据本地镜像冒烟断言生产模板可用。若要补这一项，最小条件是单独允许仅在新建本地临时栈上运行该生产模板验证器；不需要访问现有服务器或真实凭据。
- **工程阻塞**：上述本地代码、隔离测试、构建和镜像冒烟均无遗留失败。没有改变工作流格式、数据库列、依赖锁文件或已存在的 Run；共享 runtime 改动使三个插件的制品身份变化，已登记的发布未被替换。
- **未定位的日志**：第 9 轮默认 Playwright 配置的服务日志出现一次 `BrokenPipeError: [Errno 32] Broken pipe`，未导致断言失败，未单独定位断连原因；第 10 轮记录未提及。

### 未提交工作树复审：回归核对表

以下记录与上文的首批验收结果分开。基点仍为本节开头的提交，未更新通过提交或“已评估至”。P、V、B、I 含义同上；同一测试可能覆盖多项。表内列出可观察的判据，实际运行范围、失败与复验结果见[第 10 轮本地检查与交接](#第-10-轮本地检查与交接)。命令交错使用受控响应，不代表外部服务验收。

R40 是测试定位不唯一，修复前的重复运行也通过，不作为产品故障复现。第 10 轮从相同基点重新读取了 129 个已跟踪修改、8 个未跟踪文件；该轮新增 9 项，复发 R04、R33、R37、R46、R53（不重复计入新增），其中 R04、R46 经单独确认重开。下表 R01–R64 的状态为已修复并通过对应本地检查。已到第 10 轮上限，未再开展新一轮完整复审，不能据此认定已收敛。

| 编号 | 入口、触发和可观察判据 | 复核依据 |
|---|---|---|
| R01 | 手动触发先同步；命令登记后 RPC 拒绝仍保留原身份。重复核对只有一次引擎动作。 | P [调度](../backend/tests/test_target_schedules.py) |
| R02、R03 | 从详情返回旧列表不丢编辑。暂停回执丢失、旧 GET 迟到或离线时，不能把暂停状态改回旧值。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R04 | 另一窗口可修复失效日历。触发已接受、回读失败时只重试读取；读回后改名或暂停不撤销已修复的时间。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R05、R06 | 恢复待确认草稿按原身份和实际提交的名称重投，常用配置改名不改变重投内容，重试保存冲突不能证明原启动被拒。其他窗口已启动时另存副本保留本地名称。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx) |
| R07 | 导入文件不因服务端字段别名或标量类型转换覆盖原稿；同名业务键仍可用。 | V [制作](../frontend/src/pages/platform/platform.test.tsx) |
| R08、R09 | 比较链接不打断离开。执行详情和结果投影分别迟到时，按不一致的方向重读；只有确认后才提供正文，读取附件仍需主动选择。 | P [迟到附件](../backend/tests/test_task_experience.py)，V [结果](../frontend/src/pages/platform/result-view.test.tsx)、[比较](../frontend/src/pages/platform/result-compare.test.tsx) |
| R10、R11 | 嵌入页面写入后尊重宿主返回；刷新失败、旧目录迟到 503 不抹去已经收到的上传确认。 | B [Finance 浏览器](../plugins/finance/tests/browser.mjs) |
| R12、R13 | 历史包、草稿、链接、挂载和预算可读，仍核对摘要，新声明严格校验；大数声明保存后仍接受原值。 | P [历史输入](../backend/tests/test_task_json_values.py)、[结果声明](../backend/tests/test_result_declarations.py)、[挂载](../backend/tests/test_plugin_pages.py) |
| R14、R15 | 不因其他安排刷新重新锁定已核实的操作。数值相等、顺序、约束、映射与重投跨 JSONB 保持一致，布尔值区别于数字。 | V [安排](../frontend/src/pages/platform/schedule-navigation.test.tsx)，P [编译](../backend/tests/test_dag_compiler.py)、[网关](../backend/tests/test_tool_gateway_target.py) |
| R16、R17 | 新建格式也能加载报告；过期选项不可插入。安装保留原始数字、拒绝重复键和摘要篡改，不从文件自动启用服务。 | B [格式](../plugins/finance/tests/browser.mjs)、[登记](../frontend/e2e/expert-resources.spec.ts)，P [线格式](../backend/tests/test_plugin_wire_contracts.py) |
| R18、R19 | 缺失的同名继承属性不是回执；比较等待详情时不报空。 | V [附件](../frontend/src/pages/platform/result-artifact-presentation.test.tsx)、[比较](../frontend/src/pages/platform/result-compare.test.tsx) |
| R20、R21 | 数值表示变化不破坏重跑或旧命令重投；真正不同的输入仍被拒。旧读缓存不合当前声明时重新读取，不吞缓存完整性错误。 | P [身份](../backend/tests/test_task_json_values.py)、[缓存](../backend/tests/test_tool_gateway_target.py) |
| R22、R23 | 同一任务保留本地编辑；改变任务时不能拼接另一任务的输入和预算。轮询使用显示的修订。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R24、R25 | 仅存于内存的输入与备注在离页后仍有刷新保护；提交中继续编辑、清空或丢回执时不丢草稿。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx)、[备注](../frontend/src/pages/platform/result-metadata.test.tsx) |
| R26 | 长节点名、长调用 ID 的模型工具写入可查询；重投一份笔记，冲突拒绝，末尾不同的调用不合并。 | P [Notes 与 MCP](../backend/tests/test_notes_workspace.py)，模拟模型调用上下文，实际 PostgreSQL |
| R27–R29 | 已存安排与新建身份分离；数字形和日期形文本保存重开仍是文本；必填对象只认自有字段。 | V [安排](../frontend/src/pages/platform/schedule-navigation.test.tsx)、[制作](../frontend/src/pages/platform/platform.test.tsx)、[输入](../frontend/src/lib/platform-authoring/schema/input-values.test.ts) |
| R30、R31 | 嵌套对象省略闭合标识时目录与调用一致，拒绝多余输入和输出；并发启动指定不同修订时只创建一条运行，另一请求返回 409。 | P [MCP](../backend/tests/test_plugin_wire_contracts.py)、[并发启动](../backend/tests/test_task_experience.py) |
| R32 | 同一命令中仍在途的尝试不被单次拒绝清除。旧回执既不清新命令，也不抢占导航。 | V [重跑](../frontend/src/pages/platform/result-view.test.tsx) |
| R33 | 历史查询按字段和值字面匹配，包括引号、换行和反斜线，排除附件引用。 | P [历史 API](../backend/tests/test_task_experience.py) |
| R34、R35 | 草稿、来源运行、常用配置与新建使用不同键空间；准备缓存保留所有业务键。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx)、[缓存键](../frontend/src/lib/api/task-experience.test.ts) |
| R36 | 目录迟到后恢复指定报告名称，保留编辑、反向选区和原始引用表达式。 | B [页面](../plugins/finance/tests/browser.mjs)，[表达式](../plugins/finance/tests/authoring.mjs) |
| R37、R38 | 溢出数字不能写为 null 或冒充已存请求；缓存更新不丢 `__proto__`，也不因 `constructor: null` 失败。 | P [输入拒绝](../backend/tests/test_task_json_values.py)，V [应用缓存](../frontend/src/App.test.tsx) |
| R39 | 普通草稿的旧成功回执只推进已保存修订，不清后续编辑；旧拒绝不推进修订。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx) |
| R40–R42 | 注册测试按本次唯一标题定位；切回格式时保留仍有效的报告选择，失效不替换；原 JSON 的单独回车换行可读。 | B [安装](../frontend/e2e/expert-resources.spec.ts)、[格式](../plugins/finance/tests/browser.mjs)，V [安装文件](../frontend/src/pages/platform/plugins.test.tsx) |
| R43 | 数字键不得被静默改写或合并。校验、逐项导入和保存都拒绝，字符串键保留。 | P [制作 API](../backend/tests/test_task_experience.py) |
| R44、R46 | 跨页仍可看到对应触发已接受，旧回执不在下一次无关失败后重新出现。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R45 | 已离开启动表单或目标页面仍在加载时，迟到的普通保存、启动前保存或启动回执不抢占导航，原启动仍只提交一次。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx) |
| R47 | 开始时仍须重新准备的旧编辑器离开后，迟到的准备结果不再发起写入。已经提交时从原任务或恢复地址重新进入，接收同一回执，不重新提交已确认的请求；失联保留原身份。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx) |
| R48 | 旧版无可用证据的观察不遮挡有效基线；分别验证回溯、无基线和历史记录不变。 | P [监测](../backend/tests/test_research_monitor_prediction.py) |
| R49 | 重新预览立即停止使用旧正文。查询列表不丢当前预览的缺失报告诊断；重新取得有效预览后才可生成并保存。 | B [Finance 浏览器](../plugins/finance/tests/browser.mjs)，缺失报告由受控响应模拟 |
| R50 | 同一手动触发的多个尝试中，单次拒绝不清除在途或失联的请求；全部拒绝才解除这一锁定。接受后回读失败时禁写，恢复后暂停保留新日历。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R51 | 工作流制作保存时离开、重开再编辑后，旧回执不抢导航或抹掉新编辑。离页保留刷新提示，重新保存已存在的工作流仍须确认。 | V [制作会话](../frontend/src/pages/platform/package-session.test.tsx) |
| R52 | Finance 写入中后退时，导航不吞掉写入未确认提示。失败后原稿仍在，迟到的目录读取不覆盖后来查询的拒绝信息。 | B [Finance 浏览器](../plugins/finance/tests/browser.mjs)，受控 503、403 |
| R53 | 新建安排丢回执后，读到同一身份的详情即能继续新建；同名的另一条、404 不解除原请求锁定。 | V [安排恢复](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R54 | 创建、保存、删除安排的回执不抢占已完成或加载中的离页导航，不清除后来新建的草稿。 | V [跨页安排](../frontend/src/pages/platform/schedule-navigation.test.tsx) |
| R55 | 先选的安装文件读取较慢，或上一份文件的登记回执较迟时，仍显示最新选择。旧请求成功或拒绝均不替代新选择的确认，实际提交核对两份发布身份。 | V [安装文件](../frontend/src/pages/platform/plugins.test.tsx) |
| R56 | 离开后重开插件管理页，同一服务的登记与启停仍互斥。可选新文件，不能在上次写入前提交；回到页面仍能看到对应文件的拒绝结果。 | V [插件页](../frontend/src/pages/platform/plugins.test.tsx) |
| R57 | 制作页选第二份工作流后，第一份文件迟到的读取或错误不能替换确认内容。最新文件不合要求时保留原稿。 | V [文件导入](../frontend/src/pages/platform/platform.test.tsx) |
| R58 | 离开页面仍保护未提交的安排、未确认的新建或触发身份、连接和安装文件。会话存储不可用时保护重跑身份；插件忙碌或脏时不触发页面自动重载。 | V [列表](../frontend/src/pages/platform/schedule-list.test.tsx)、[意外刷新](../frontend/src/hooks/use-unsaved-work.test.tsx)、[宿主](../frontend/src/features/plugin-host/plugin-host.test.tsx)、[重跑](../frontend/src/pages/platform/result-view.test.tsx) |
| R59 | 登记新版本后，旧目录或读取失败不能授权启用。重读后只可启用当前发布；安装文件确认绑定所核对的已有制品。 | V [插件管理](../frontend/src/pages/platform/plugins.test.tsx) |
| R60 | 带附件的结果中，旧位置链接先等冻结展示声明；此时新增结果不改变首次观察到的来源。无法确认的通用位置需重选。 | V [结果比较](../frontend/src/pages/platform/result-compare.test.tsx) |
| R61 | 第 9 轮 R05 保留重试冲突锁后，已明确拒绝启动但释放回执丢失可反复 409。重开后只重试相同的释放 PUT，冲突仍锁定，成功后使用正确修订，解锁不再发启动 POST。 | V [任务](../frontend/src/pages/platform/tasks.test.tsx)，P [草稿](../backend/tests/test_task_drafts.py)，B [绑定变更、释放与重新启动](../frontend/e2e/model-usage.spec.ts) |
| R62 | 执行详情已报告写入未知时，旧结果不能免除新重跑前的核实。回读失败保留警告，导出与比较同步显示；只读未知无需核实保存。 | V [核实与重跑](../frontend/src/pages/platform/result-view.test.tsx)、[比较](../frontend/src/pages/platform/result-compare.test.tsx) |
| R63 | 新建格式保存后迁移试填内容及未保存标记，另一份格式不继承旧值；移除字段后不复用原填写值。失败保留原稿，成功后核对生成的两份正文。 | B [Finance 编辑](../plugins/finance/tests/browser.mjs) |
| R64 | 两窗口先后写入草稿、配置或连接，先提交方的 HTTP 回执仍为本次内容。配置预算不混用，草稿旧修订再写返回 409，最新内容不变。 | P [并发写回执](../backend/tests/test_task_experience.py)，实际隔离 PostgreSQL |

### 第 10 轮本地检查与交接

使用新建的回环 PostgreSQL 16、独立的 Temporal 和浏览器启动目录、独立端口及本地测试镜像。仅使用虚构数据。核对了三个测试副本与工作树中 134 个非文档改动文件的内容。下表修复前的失败检查退出码为 1，复验退出码为 0。计数含重叠，不相加。V 是组件或内存请求模拟，不是服务器验收。

| 问题 | 关键失败输出及修复依据 | 复验 |
|---|---|---|
| R04、R46 | 延迟的创建 POST 被当成 GET，回读 503 时保存按钮误解锁：`Received element is not disabled`；暂停、恢复或触发后新操作失败：`expected document not to contain element`，旧成功提示仍在。 | V 调度 5 文件 110 通过。创建回执不再写入详情查询；回读恢复后仅改名仍提交 18:30，只有一次触发；后续操作清理过时提示。 |
| R33、R37 | 成功输出根 `null` 在历史中返回 `[]`；两种溢出资源范围均 `200 == 422`。MCP 的目录、工具结果、执行前校验共 13 失败；原始 HTTP 请求另复现 3 次把非有限值作为 `None` 交给写工具。 | P 在隔离 PostgreSQL 复验搜索与资源 3 通过，未产生输出不命中；无效更新不改范围，原准备令牌仍能启动。MCP 定向 25 通过；原始 JSON + ASGI 4 通过，显式 null 可用，溢出不分派。 |
| R53 | 归档已确认、创建成功回执到达重开页，仍 `Received element is not enabled`。 | V 调度 3 文件 93 通过；按创建身份通知重开页面。单次 404、历史或复查失败不结算。 |
| R56、R59 | 旧请求未完成仍能登记，或可在错误的发布上启用，6 失败，含 `Received element is not disabled`。 | V 插件与请求 2 文件 26 通过；含登记、启停、离页、丢回执、旧读取迟到和恢复。互斥限同一应用会话，不是跨标签页的写入前置条件。 |
| R57 | 读取乱序，3 失败，含 `Received: 先选的工作流`。 | V 制作及离页 2 文件 35 通过。 |
| R58 | 安排、插件安装及连接在离页后仍可能丢失；宿主忙碌时仍允许自动重载，重跑无法保存会话身份时刷新无提醒，含 `expected true to be false`。 | V 8 文件 170 通过；另在结果组核对会话存储被拒时仍保留同一身份，确认后解除提醒。 |
| R60、R62 | 位置误选 `Unable to find an element with the text: 最早确认的正文`；已知写入未知时重跑 `Received element is not disabled`，比较页未显示警告。 | V 结果组 5 文件 99 通过。读回失败不丢警告，恢复后重新核对；只读未知不锁新重跑。 |
| R61 | 4 失败，释放重试发送 `pending: true` 和原令牌，或再次发起启动。 | V 任务页 87 通过。B 改动临时模型连接，Core 实际拒绝过期绑定（409），只模拟丢弃已提交的解除锁定响应；两次释放均返回修订 2，重试后 0 个 Run，再次明确启动后恰为 1 个成功 Run，保留输入、128 的单次输出上限及新连接的 42 秒设置。 |
| R63 | 新建格式输入原为 `完成体验走查`，移除字段后重用槽位原为 `EXAMPLE`，预期均为空；原稿生成后仍提示未保存。 | B 两次修复前均 1 失败、1 通过，修复后页面组各 2 通过。核对实际生成正文、字段拒绝移除、重名拒绝及删除失联。 |
| R64 | 两次事务隔开提交与 HTTP 回执，三条路径均 `assert {'text': 'Second'} == {'text': 'First'}`。 | P 3 通过，相关 API 和持久化 7 文件 120 通过。第一窗口拿回自己的修订，再用过时修订改写得到 409，第二窗口的值未受影响。 |

#### 本轮命令

命令均在隔离副本执行。后端命令前缀为 `uv run --frozen --no-sync`，前端为仓库锁定的 pnpm。省略清空继承环境后的测试连接串、临时目录实值。以下最终检查退出码均为 0。

- `backend/`：`ruff check app tests`、`black --check app tests`、`isort --check-only app tests`、`mypy app`，Black 212 文件、mypy 114 文件。修正首次 Ruff 的 `E501 Line too long (103 > 100)` 和 Black 的 `2 files would be reformatted` 后复验。另按后端配置检查 6 个插件 Python 文件，Ruff、Black、isort 通过。
- `backend/`：`pytest -q --tb=short`，**1382 passed, 3 warnings**。两条 Temporal 的 `annotated_types` 导入警告，另一条为非整数计量夹具的 Pydantic 序列化提示。定向运行同命令加 `tests/test_task_experience.py tests/test_task_json_values.py tests/test_task_drafts.py tests/test_task_presets.py tests/test_platform_persistence.py tests/test_platform_api.py tests/test_encrypted_jsonb.py`。插件组加 `tests/test_plugin_wire_contracts.py tests/test_tool_gateway_target.py tests/test_plugin_sessions.py tests/test_mcp_cancellation.py tests/test_notes_workspace.py tests/test_independent_plugins.py tests/test_finance_api.py tests/test_finance_page.py tests/test_research_monitor.py tests/test_research_monitor_prediction.py tests/test_research_sources.py`，199 通过；最新 Finance 页面另定向及随全量复验。
- `frontend/`：定向 `pnpm exec vitest run <对应测试文件> --maxWorkers=1`，对应上表及问题链接；`pnpm lint`、`pnpm typecheck`、`pnpm build`、`pnpm test:run --maxWorkers=2` 均通过，构建 2489 模块、Vitest **86 文件、761 项**。
- `frontend/`：`pnpm exec playwright test e2e/model-usage.spec.ts -g 'lost draft release receipt' --workers=1`，1 通过。补入后重跑 `pnpm exec playwright test --workers=1`：默认 **34 通过、7 跳过**。同源配置 `--config playwright.integrated.config.ts` 15 通过（包括默认跳过的 7 项），故障配置 `--config playwright.fault.config.ts` 1 通过。各使用独立的 `--reporter=list --output=<临时目录>`，均为单 worker。同源与故障配置未包含新增的模型用量用例，沿用本轮相同应用代码的运行结果。
- 仓库根：`PYTHONPATH=plugins/finance:plugins/runtime backend/.venv/bin/python -m pytest -q plugins/finance/tests/test_finance_ux.py` 4 通过；`docker buildx build --pull=false --load --progress=plain -t sd-r10:obhevoeg-final .`，`SIGNALDECK_IMAGE=sd-r10:obhevoeg-final backend/.venv/bin/python plugins/tests/image_smoke.py`，Finance 1.7.1 / 21、Digital Oracle 1.1.0 / 10、Notes 1.3.1 / 2 均通过。仅为本地制品，未刷新在用发布。
- `git diff --check`、8 个未跟踪文件的空白核对及 11 个 Markdown 文件中的 340 项本地引用核对通过。Python AST 直接导入检查覆盖 Core 114、共享 runtime 12、Finance 78、Notes 2、Oracle 44 个文件，未见受检的跨层或插件业务互引。职责自检不通过文件：无。没有改动数据库列、冻结历史、外部状态或生产模板。

<details>
<summary>复审对象与实际修复文件（第 10 轮）：137 个已跟踪修改、8 个未跟踪文件</summary>

下列清单来自 `git status --short --untracked-files=all`。前两列为 Git 状态，另标 `10` 的文件在第 10 轮有修改（49 个），`*` 表示只在较早复审轮次有修改。合计 98 个文件有复审改动，未标记者仅核对。

```text
 M    backend/README.md
 M  * backend/app/api/platform_packages.py
 M  * backend/app/api/platform_runs.py
 M  * backend/app/api/platform_schedules.py
 M  * backend/app/api/plugin_pages.py
 M  * backend/app/application/launch.py
 M  * backend/app/application/result_projection.py
 M    backend/app/application/task_preparation.py
 M  * backend/app/application/tool_gateway.py
 M  * backend/app/domain/budgets.py
 M  * backend/app/domain/compiler.py
 M  * backend/app/domain/definitions.py
 M  * backend/app/domain/launch_bindings.py
 M  * backend/app/domain/mappings.py
 M 10 backend/app/domain/resources.py
 M  * backend/app/domain/schema_contract.py
 M  * backend/app/domain/tool_contracts.py
 M    backend/app/infrastructure/evidence_records.py
 M    backend/app/infrastructure/evidence_store.py
 M    backend/app/infrastructure/mcp_cancellation.py
 M 10 backend/app/infrastructure/mcp_transport.py
 M    backend/app/infrastructure/platform_models.py
 M  * backend/app/infrastructure/platform_run_store.py
 M 10 backend/app/infrastructure/platform_store.py
 M 10 backend/app/infrastructure/run_history.py
 M    backend/app/infrastructure/schedule_store.py
 M 10 backend/app/infrastructure/task_draft_store.py
 M 10 backend/app/infrastructure/task_preset_store.py
 M  * backend/app/infrastructure/temporal_agent.py
 M  * backend/app/infrastructure/temporal_schedules.py
 M  * backend/tests/test_dag_compiler.py
 M    backend/tests/test_finance_api.py
 M    backend/tests/test_mcp_cancellation.py
 M  * backend/tests/test_notes_workspace.py
 M    backend/tests/test_platform_persistence.py
 M  * backend/tests/test_plugin_pages.py
 M 10 backend/tests/test_plugin_wire_contracts.py
 M    backend/tests/test_research_monitor.py
 M  * backend/tests/test_research_monitor_prediction.py
 M    backend/tests/test_research_sources.py
 M  * backend/tests/test_result_declarations.py
 M  * backend/tests/test_target_schedules.py
 M 10 backend/tests/test_task_experience.py
 M 10 backend/tests/test_tool_gateway_target.py
 M 10 docs/data-model.md
 M 10 docs/platform-e2e.md
 M    docs/plugins/sec.md
 M 10 docs/product.md
 M  * docs/workflow-contract.md
 M 10 docs/writing-extensions.md
 M  * frontend/ARCHITECTURE.md
 M 10 frontend/docs/browser-runtime.md
 M    frontend/e2e/decoupling.spec.ts
 M  * frontend/e2e/expert-resources.spec.ts
 M    frontend/e2e/history.spec.ts
 M 10 frontend/e2e/model-usage.spec.ts
 M    frontend/e2e/scheduled-tasks.spec.ts
 M    frontend/e2e/workflow-packages.spec.ts
 M  * frontend/src/App.test.tsx
 M  * frontend/src/App.tsx
 M  * frontend/src/components/platform-authoring/generated-form/value-editor.test.tsx
 M    frontend/src/components/platform-authoring/generated-form/value-editor.tsx
 M 10 frontend/src/features/plugin-host/plugin-host.test.tsx
 M 10 frontend/src/features/plugin-host/plugin-host.tsx
 M    frontend/src/hooks/use-result-delivery.ts
 M    frontend/src/hooks/use-result-metadata.ts
 M 10 frontend/src/hooks/use-results.ts
 M 10 frontend/src/hooks/use-unsaved-work.test.tsx
 M 10 frontend/src/hooks/use-unsaved-work.ts
 M 10 frontend/src/hooks/use-workflow-platform.ts
 M  * frontend/src/lib/api-client.ts
 M  * frontend/src/lib/api/task-experience.test.ts
 M  * frontend/src/lib/api/workflow-platform.ts
 M  * frontend/src/lib/platform-authoring/package-source.ts
 M    frontend/src/lib/platform-authoring/schema/codec.test.ts
 M    frontend/src/lib/platform-authoring/schema/constraints.ts
 M  * frontend/src/lib/platform-authoring/schema/input-values.test.ts
 M  * frontend/src/lib/platform-authoring/schema/input-values.ts
 M  * frontend/src/lib/query-keys.ts
 M 10 frontend/src/lib/retained-work.ts
 M    frontend/src/pages/platform/attention.test.tsx
 M    frontend/src/pages/platform/attention.tsx
 M    frontend/src/pages/platform/budget-summary.tsx
 M    frontend/src/pages/platform/evidence.tsx
 M    frontend/src/pages/platform/package-list.tsx
 M    frontend/src/pages/platform/package-presentation.test.tsx
 M    frontend/src/pages/platform/package-presentation.tsx
 M 10 frontend/src/pages/platform/packages.tsx
 M 10 frontend/src/pages/platform/platform.test.tsx
 M 10 frontend/src/pages/platform/plugins.test.tsx
 M 10 frontend/src/pages/platform/plugins.tsx
 M  * frontend/src/pages/platform/result-artifact-presentation.test.tsx
 M  * frontend/src/pages/platform/result-artifact-presentation.ts
 M 10 frontend/src/pages/platform/result-compare.test.tsx
 M 10 frontend/src/pages/platform/result-compare.tsx
 M    frontend/src/pages/platform/result-content.test.tsx
 M    frontend/src/pages/platform/result-content.tsx
 M 10 frontend/src/pages/platform/result-context.ts
 M    frontend/src/pages/platform/result-delivery.test.ts
 M    frontend/src/pages/platform/result-delivery.ts
 M    frontend/src/pages/platform/result-export.test.tsx
 M  * frontend/src/pages/platform/result-export.tsx
 M    frontend/src/pages/platform/result-history-query.ts
 M  * frontend/src/pages/platform/result-metadata.test.tsx
 M  * frontend/src/pages/platform/result-metadata.tsx
 M  * frontend/src/pages/platform/result-repeat.tsx
 M  * frontend/src/pages/platform/result-run-ux.test.tsx
 M    frontend/src/pages/platform/result-section-groups.test.tsx
 M    frontend/src/pages/platform/result-section-groups.ts
 M    frontend/src/pages/platform/result-sections.tsx
 M 10 frontend/src/pages/platform/result-view.test.tsx
 M 10 frontend/src/pages/platform/result-view.tsx
 M  * frontend/src/pages/platform/runs.tsx
 M 10 frontend/src/pages/platform/schedule-drafts.ts
 M    frontend/src/pages/platform/schedule-fire-history.test.tsx
 M 10 frontend/src/pages/platform/schedule-fire-history.tsx
 M 10 frontend/src/pages/platform/schedule-list.test.tsx
 M 10 frontend/src/pages/platform/schedule-list.tsx
 M 10 frontend/src/pages/platform/schedules.test.tsx
 M 10 frontend/src/pages/platform/schedules.tsx
 M    frontend/src/pages/platform/task-catalog.ts
 M 10 frontend/src/pages/platform/task-launch.tsx
 M  * frontend/src/pages/platform/task-page.tsx
 M 10 frontend/src/pages/platform/tasks.test.tsx
 M 10 frontend/src/pages/platform/use-connection-draft.ts
 M    frontend/src/routes.test.tsx
 M    frontend/src/routes.ts
 M    plugins/digital_oracle/oracle_plugin/research_documents.py
 M    plugins/finance/README.md
 M  * plugins/finance/finance_plugin/research_monitor.py
 M    plugins/finance/finance_plugin/research_monitor_compare.py
 M    plugins/finance/finance_plugin/services/template_compiler_service.py
 M  * plugins/finance/tests/authoring.mjs
 M 10 plugins/finance/tests/browser.mjs
 M 10 plugins/finance/web/app.js
 M  * plugins/finance/web/authoring.js
 M 10 plugins/runtime/plugin_runtime/server.py
?? 10 backend/tests/test_task_json_values.py
?? 10 docs/acceptance/2026-12-12.md
??    frontend/src/lib/editor-path.ts
??  * frontend/src/pages/platform/package-session.test.tsx
?? 10 frontend/src/pages/platform/schedule-navigation.test.tsx
?? 10 frontend/src/pages/platform/task-draft-session.ts
?? 10 frontend/src/pages/platform/use-schedule-trigger.ts
?? 10 plugins/runtime/plugin_runtime/wire_validation.py
```

</details>
