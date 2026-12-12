# 数据所有权与演进

> **读取时机**：修改存储、执行证据、加密凭据或 schema 兼容门禁前。
> **适用路径**：`backend/app/infrastructure/**`、`docker/init-target-databases.sh`、`docker/init-temporal-databases.sh`

恢复执行需要同时保留 Core 与插件数据库、Temporal 历史、产物目录和 Core 制品目录，只备份查询表不足以恢复；执行环境缺失时 worker 按制品的锁文件重新安装。需保留的卷见[部署说明](operations.md)。

## Core 数据所有权

表、字段与约束以 [SQLAlchemy 模型](../backend/app/infrastructure/platform_models.py)、[持久化适配器](../backend/app/infrastructure/)和[兼容检查](../backend/app/infrastructure/schema_compatibility.py)为准。

包修订、插件发布、Run 的 `spec`、已确认的证据和 operation 结果都不可改写，这由事务、身份 advisory lock 和写入边界校验保证，而不是数据库约束，JSONB 列本身可以更新。业务标题、结果阅读模型、执行更新和模型用量汇总都在读取时从 Run、`spec`、证据和 fire 记录派生；读取路径见[架构说明](../backend/ARCHITECTURE.md#运行与证据)。

删除计划只设置 `desired_deleted` 并递增修订，计划、触发和 fire 行都保留。读缓存行只在新获取时间更晚时替换；命中时有效期取存储的过期时间与 `fetchedAt` 加本次 TTL 中较早者，且不返回给来源 Run 自身。

## 写入身份与冲突

下列写入由身份或乐观修订防止重复和覆盖，冲突返回 409 和表中的错误代码。

| 写入 | 身份或修订 | 幂等与冲突 |
| --- | --- | --- |
| 启动、重跑、修改输入后启动 | 请求中的 `launchId`；`launch_digest` 覆盖包与 Workflow key、参数、来源和非空的预算覆盖 | 同一 `launchId` 且意图相同返回原 Run；意图或包修订不同为 `launch_identity_conflict`。 |
| 保存包修订 | (`package_key`, `package_hash`) | 同身份定义不同为 `revision_conflict`；定义相同时保留已存的规范化源码和计划。 |
| 登记插件发布 | (`plugin_id`, `artifact_digest`) | 同身份描述不同为 `release_conflict`。 |
| 创建计划 | 请求中的 `requestId` 成为 schedule ID | 同定义重试返回原记录且不增加修订；定义不同为 `schedule_identity_conflict`。 |
| 手动触发计划 | (`schedule_id`, `triggerId`) | 同一 `triggerId` 返回原回执。 |
| 保存草稿 | 客户端 ID 与 `revision`（新草稿为 0，每次内容变化加 1） | 内容相同的重复写入幂等；修订过期为 `draft_conflict`；`pending` 期间除 `pending`、`bindingToken` 外的变化为 `draft_pending`。 |
| 删除草稿 | 查询参数 `revision`（≥1） | 修订过期为 `draft_conflict`；`pending` 且其 `launchId` 还没有 Run 时为 `draft_pending`。 |
| 保存常用配置 | 请求的 `packageHash` 须等于当前包指针；保持原 `packageHash`、输入和预算覆盖、只改名称、收藏或置顶的更新除外 | 不等为 `preset_package_changed`。 |
| 修改结果标记 | `expectedRevision`（无记录时为 0），至少一个非 null 字段 | 修订过期为 `result_metadata_conflict`。 |
| 标记执行更新 | 更新身份与 `expectedRevision` | 该身份已不是当前状态为 `attention_changed`；修订过期为 `attention_read_conflict`。 |

把结果标为已读会在同一事务为该 Run 当前的执行更新写入已读回执。Run 的执行更新身份排除网络 attempt；观察时间不参与，所以重复读取不产生新身份，`unknown` 核实后的状态变化会产生新身份。

业务 JSON 按值比较，对象键顺序无关，数组保留顺序。布尔值不是数字：即使在嵌套字段中，`false` 改为 `0` 也属于修改。输入校验、配置变更核对、可变 JSONB 列的更新检测和已确认结果的重放检查都要保留这个区别。

草稿、常用配置和连接的保存回执只确认本次事务写入的内容，不能把另一窗口稍后保存的修订、预算或连接范围返回给本次写入方。读取常用配置时，参数及预算覆盖来自同一次查询。

已应用的参数及资源范围必须是有限 JSON；解析后溢出为无穷大的数字不能写为 `null`，也不能据此匹配旧启动命令或已有安排。这个要求不限制草稿中尚未应用的原文。

准备令牌与启动意图摘要中的参数统一按数值核对：`12.0` 与 `12`、`-0.0` 与 `0`、`1e23` 与展开的十进制整数分别表示同一个值。核对旧命令时，若原摘要不同，仍须按同一规则核对冻结快照中的完整启动意图；不改写快照或原摘要，也不重新解析当前连接。

## 任务草稿

草稿的 `jsonText` 是尚未应用的原稿，可以是非法 JSON。保存时检查所引用的包修订和 Workflow 存在，以及 `sourceRunId` 与原 Run 的包、Workflow 和修订一致（否则 422 `draft_source_mismatch`），不按 Workflow schema 校验参数，启动时照常校验。`pending` 表示用该草稿的 `launchId` 发出的启动尚待核实，此时草稿必须带准备得到的 `bindingToken` 且没有 `jsonText`；非 pending 草稿不保留 token。草稿和常用配置都拒绝参数中（草稿还包括 `jsonText` 中）的凭据类键名，错误不回显值。

## 常用配置与收藏

`platform_task_presets.parameters` 是可空 JSONB，用三种值区分含义：JSON `null` 表示只收藏任务、不含输入；SQL NULL 表示显式保存的 `null` 输入；其他 JSON 值原样保存。请求省略 `hasParameters` 时按 `parameters` 是否非 null 推断，因此保存 `null` 输入必须显式发送 `hasParameters: true`；`hasParameters: false` 同时带非 null 输入会被拒绝。

保存时在包锁内核对 `packageHash`，按当前定义校验输入 schema 和预算覆盖，并把覆盖写入 `platform_task_preset_execution`；没有该行视为没有覆盖。读取按当前定义重新校验；失效的输入或覆盖只报告为 `invalid`，不改写或删除。

## 快照与凭据版本

Run 的不可变快照就是 `platform_runs.spec` 中的 `ResolvedRunSpec`，与 Run 和 start command 同事务写入，没有单独的快照行。它包含 `definition`（整个包定义）、`plan`（只含所选 Workflow 的编译计划）。

重跑和省略 `executionOptions` 的修改输入继承原 Run 的有效预算，没有预算字段的旧快照按其冻结定义解析；显式 `{}` 恢复包默认值。重跑或修改输入沿用同一 `launchId` 重试时，使用原命令记录的覆盖，不重新推导。

只改 config 保留原 revision；提交 credentials（包括空对象）生成新的 UUID revision。I/O 由 [`resolve_bound_credentials`](../backend/app/infrastructure/platform_store.py) 按 Run 绑定的 revision 取值，revision 已变时返回 409 `resource_binding_changed`；系统不保留历史凭据。凭据规则见[开发规范](../backend/docs/api-contract.md#外部合同与凭据)。

## 执行证据与内容寻址存储

`platform_evidence` 按 ID 写入：身份字段不可更改（`evidence_identity_conflict`），进入终态的证据不可更改状态、输出、错误代码和 metadata（`evidence_result_conflict`）。父记录必须属于同一 Run 和节点。

调用归属树与编译计划的依赖图分开保存：多上游汇聚节点只有一条 Run/节点/Agent 归属链，多个来源由计划中的边和输入引用关联，不伪造多个父级。同一工具 operation 的执行所有权使用会话级 `pg_try_advisory_lock`；锁只防止存活调用重叠执行，不能证明外部写入没有发生，等待与恢复见[架构说明](../backend/ARCHITECTURE.md#运行与证据)。取得所有权时，停止的前一所有者留下的 `running` 网络 attempt 记为 `unknown`，错误代码 `worker_interrupted`。

模型和工具请求在发送前必须登记网络 attempt，且只能在 Run 与所属 Agent 仍可执行时登记。登记和 Agent 结束都按 Run 行、Agent 证据、子证据的顺序取锁；Agent 终态和未完成子证据在同一事务提交。引擎直接结束 Run 时则先锁 Run 再收尾。未登记 attempt 的 `pending` 工具调用记为 `cancelled`，不计入未知效果或未知结果。已经登记但未确认的请求仍按在途处理，可记为 `unknown`；之后到达的真实结果仍可确认，但迟到的投递不能登记新的 attempt。

模型证据与其网络 attempt 在同一事务确认。最近观察按含凭据修订的 `modelBindingDigest` 对应当前配置。没有 `metadata.usage` 的旧证据从成功响应里的 SDK 用量读取，只采用正数，零值视为未知。HTTP 失败只按状态码和结构化错误标识归类，不保存供应商错误正文。Agent 预算耗尽记为 `agent_budget_exceeded`，读取时归为 `budget_exceeded`。

证据输入输出、operation 参数与结果、Run 输出和引擎间传递的值序列化后超过 64 KiB 时写入产物目录（sha256 寻址，单个对象不超过 64 MiB），原位置只保留单键引用，因此 Workflow schema 不能声明 `$artifact` 字段。超过同一阈值的 Temporal payload 也写入产物目录，引擎历史只保留引用。读取核验大小与 digest，拒绝缺失、篡改、符号链接和非普通文件。Core 制品保存在另一目录，见[架构说明](../backend/ARCHITECTURE.md#持久执行与升级)。

## 插件业务数据

插件表不属于 Core metadata，由各插件启动时在自己的数据库执行 `create_all`，同样只创建缺失表，也不在下文的兼容检查范围内。Finance 与 Notes 各持有自己的业务表和操作日志，Digital Oracle 没有业务持久化。以 [Finance 模型](../plugins/finance/finance_plugin/models/)和 [Notes 模型](../plugins/notes/notes_plugin/)为准。两个 Compose 共用的 [`init-target-databases.sh`](../docker/init-target-databases.sh) 让每个数据库归对应角色所有并撤销 PUBLIC 的连接权限，插件角色因此不能连接 Core 数据库。该脚本挂载为 PostgreSQL 的 initdb 脚本，只在数据目录首次初始化时执行，不论启用哪些插件都创建 Core、Finance 和 Notes 的数据库与角色；已有实例不会执行之后修改过的脚本，新增有状态插件的数据库和角色需要另行创建。

`plugin_operations` 是各插件的 operation journal：以 operation ID 为主键；业务效果与结果在该 operation 的事务级 advisory lock 下同事务提交。重放、去重和 `not_found` 语义见[写操作与恢复](writing-extensions.md#写操作与恢复)。

模型工具调用的 operation ID 由助手调用身份、模型步次和工具调用 ID 一起确定。组合结果超过插件回执和查询的 200 字符上限时，Core 使用完整组合值的 SHA-256 摘要作为身份，不截断任何一段。证据、执行、查询和重投使用同一身份。已有 Run 仍按启动时绑定的 Core 制品恢复。

`note_provenance` 与笔记及 operation 结果同事务写入；没有该行的笔记读取为 `unclassified` 和空引用，不按内容推断。字段与检索规则见 [Notes 来源与检索合同](writing-extensions.md#notes-来源与检索合同)。

`research_monitor_snapshots` 每行是一次显式观察。`research_monitor_heads` 以 (`monitor_key`, `scope_hash`) 为主键，指向最新有效观察的快照和截止时刻。三个 monitor 工具共用该键的事务级 advisory lock。

`monitor_begin` 在新快照中冻结截止时刻：已提交的调用重放时返回原结果，提交前回滚的调用重试时取得新的截止。`monitor_observe` 对每个快照只执行一次，与截止更早的最近一次有效观察比较，结果为 `invalid`、`no_baseline`、`changed` 或 `unchanged`。只有有效观察推进头指针，而且只在截止更晚时推进，较旧的快照后完成不会使它倒退；无效观察不会成为基线，之后的模型或报告失败也不会让有效观察失效，`unchanged` 推进基线但不需要报告。比较只覆盖范围选定的来源，额外采集的资料可以保存，但不影响该范围的新鲜度和变化判断。

必需来源无效或全部选定来源都没有可用证据时，观察为 `invalid`。其他来源仍有可用证据时，不完整或过期的可选来源只产生提示，其记录不用于本次或下一次比较。预测合约的规则、状态和到期变化同样要求前后两次都有可用证据。

旧观察即使未标为 `invalid`，按其冻结的来源范围和警告过滤后若没有可用记录，也不作基线。继续按截止时间倒序选择更早的有效观察；没有候选时，当前有效观察为 `no_baseline`。不改写旧观察、证据或回执。

研究写工具保存报告时，`metadata.researchSnapshotId` 只能指向同一 Run 中需要研究且报告仍为 `pending` 的快照。`monitor_report_attach` 只能设置一次报告状态；成功时核对报告由同一 Run 创建并带有该快照 ID，再记录 `report_id` 和正文摘要。

## 初始化与 schema 演进

`create_all` 只创建缺失的表，从不修改已有表；项目没有迁移框架，也不回填数据。因此持久化变更以新增表承载，例如以父记录 ID 为主键的附属表：给已有表的模型增加列（即使可空）会让现有数据库不兼容；模型只能停止写入可空，或有默认值、identity、computed 值的已有列。

[`schema_compatibility.py`](../backend/app/infrastructure/schema_compatibility.py) 由新镜像在切换前对现有数据库运行（命令见[部署说明](operations.md)），只读比对 `app.infrastructure` 下全部声明式 base 的表，忽略同一进程中插件或测试声明的 base。数据库中缺失的表报告为 `created_on_start`；已有表缺少模型列，或包含模型不写入、`NOT NULL` 且没有默认值、identity 或 computed 值的列时判为 `incompatible`；数据库里的其他表只列出，不判失败。

Core 没有 Run、产物或 Core 制品的自动保留清理。
