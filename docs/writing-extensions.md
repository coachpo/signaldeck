# 编写独立插件

> **读取时机**：改动独立插件、MCP、结果深链或插件挂载之前。
> **适用路径**：`plugins/**`、`frontend/src/plugin-ui/**`、`frontend/src/features/plugin-host/**`、`frontend/gateway/**`、`backend/app/domain/tool_contracts.py`、`backend/app/domain/plugin_pages.py`、`backend/app/infrastructure/mcp_*.py`

Core 通过冻结的发布描述和 MCP Streamable HTTP 调用独立插件。登记描述不会部署服务，也不在 `backend/app` 注册业务代码。内置插件的运行与配置见[插件说明](plugins.md#构建与运行)。

## 单一工具契约

工具身份为 `publisher/plugin/tool`，前缀必须属于发布者和插件。[工具声明](../backend/app/domain/tool_contracts.py)同时约束目录、模型、调度及输入输出校验，不另建宽松的模型版本。

插件工具的输入和输出都必须是对象。启用的发布与 Agent 的工具、资源授权共同决定可用工具，确定性策略也不例外。模型只能看到授权工具；Gateway 每次调用前仍须核验权限与参数。

插件侧 wire 与分派入口见[共享 runtime](../plugins/runtime/plugin_runtime/server.py)。

## 固定协议与 schema 子集

MCP 固定为 `2025-11-25`。工具使用 JSON Schema 2020-12 的闭合子集，见[校验器](../backend/app/domain/schema_contract.py)；未知关键字一律拒绝。

`signaldeck.schema/1` 不接受 `default` 或 `examples`。含注解的节点逐个声明 `x-signaldeck-schema: signaldeck.schema/2`，不继承父标记。默认值和各示例都必须满足本节点合同，不能借 `default: null` 放宽类型。服务端不按注解改写输入；见[表单默认值](workflow-contract.md#输入与标题)。

[共享 runtime](../plugins/runtime/plugin_runtime/wire_validation.py) 校验工具入参和结果，Core 另按 Run 冻结的工具声明核对目录及结果。数值步长遵循[工作流的十进制规则](workflow-contract.md#输入与标题)，不能以浮点商的近似值代替整倍数判断。独立实现的插件或客户端应在各自的协议边界验证相同样例；接入回归见[工具线格式测试](../backend/tests/test_plugin_wire_contracts.py)。

工具目录、请求及结果中的数字必须有限。不能将解析溢出的数值当作合法的 `null`。Core 不分派目录与冻结声明不符的调用；共享 runtime 还会核对原始 HTTP 请求中的数值，在调用业务处理器前拒绝溢出。

## 发布描述

[发布模型](../backend/app/domain/tool_contracts.py)区分不可变制品身份和工具合同。`contractDigest` 基于按工具 ID 排序、规范化后的完整声明，不是制品摘要。

共享 runtime 生成新发布的摘要前，将工具输入输出 schema 中数值为整数的浮点数写作十进制整数（含负零），不改变 `timeoutSeconds` 等协议字段的类型。Core 将大指数按序列化十进制值展开后再核对摘要。安装页接受发布对象或包含 `release` 的文件，按原 JSON 提交发布对象，不经浏览器数值重写。即使外层指定 `enabled: true`，登记后也仍须单独启用。摘要不匹配的声明会被拒绝；历史页面与结果链接仍验证冻结发布摘要和链接约束，不用当前发布替换旧声明。

工具目录和调用校验都将每层对象省略的 `unevaluatedProperties` 补为 `false`，省略的 `properties` 补为空对象。这个显式闭合的视图不改写发布描述或合同摘要。

MCP 地址和绝对页面地址只接受不带凭据、查询或片段的 HTTP(S) URL；页面还可用下述挂载基址。

通过[Core 插件目录](../backend/app/api/platform_resources.py)登记 `GET /release` 的完整描述并管理启用状态。同一插件与制品身份不能登记不同描述（`release_conflict`）。读取目录不探测上游，不能据此推断服务在线；无关插件被禁用不阻止启动。

[调用元数据](../backend/app/infrastructure/mcp_transport.py)必须精确匹配 `pluginId`、`releaseId`、`artifactDigest`、`contractDigest`，双方校验发布绑定，Core 还要核验协议及工具集合。打包文件和配置对摘要的影响见[内置插件](plugins.md)。

### 声明结果页面链接

工具可选[声明](../backend/app/domain/tool_contracts.py) `resultLinks`，同一工具内 key 唯一。路径相对发布的 `pageUrl`，不能携带查询或跳出页面基址；查询参数只能绑定已确认工具输出的标量字段，由 Core 编码。

`resultLinks` 进入工具合同摘要；新增或修改链接须发布新制品，不改动冻结的版本。业务路由由插件声明，工作流如何选取及读取见[插件链接](workflow-contract.md#插件链接)。

## 统一插件页面

插件自有业务 API、数据库和页面。主站提供通用宿主，Nginx 转发到部署方指定的上游，不从插件 ID 推断路由。

在[发布模型](../backend/app/domain/tool_contracts.py)中声明 `ui` 时须同时提供 `pageUrl`；不声明则省略该字段，不写 `null`。页面目录要求路径精确匹配 `/apps/<mountKey>/`；无 `ui` 的页面只作普通链接。页面声明不进入工具合同摘要，但随完整发布冻结，改动也须发布新制品。

Core 和网关必须读取同一份 `SIGNALDECK_PLUGIN_MOUNTS_FILE`，格式见[挂载模型](../backend/app/domain/plugin_pages.py)与[空登记](../docker/plugin-mounts.empty.json)。

只有部署方登记的可信插件可获同源挂载，安装插件不会自动创建代理。上游必须是无凭据和路径的 HTTP(S) origin。挂载键与制品绑定不可重复，键不能改指另一个版本。

[页面目录](../backend/app/api/plugin_pages.py)只联结已保存发布、当前启用状态和部署挂载，不访问插件。菜单只展示当前启用的匹配项；保留挂载和服务的历史或停用发布仍可深链。没配置挂载文件时目录为空；文件不可读或非法时 [app 启动](../docker/entrypoint.sh)失败，运行中的目录接口返回 503 `plugin_mounts_unavailable`，Core 历史读取不依赖该文件。

| 路径 | 所有者与行为 |
| --- | --- |
| `/apps/<mountKey>/…` | 主站浏览器路由，承载插件内容及返回来源入口 |
| `/_plugins/<mountKey>/…` | 网关运输路径，转发插件页面、静态资源及业务 API |
| `/api/…` | Core HTTP API，保留运行/命令身份与错误合同 |

插件资源、请求和下载必须使用自己的传输基址。按[网关规则](../frontend/gateway/generate.py)只转发静态入口和业务接口，静态内容只读，MCP、发布与健康接口不透传。业务 API 无访问口令；清除 Authorization、Cookie 并隐藏上游 Set-Cookie。插件离线不得阻断主站启动。同源 iframe 不是不可信代码的沙箱。

切换路由隐藏但不销毁已访问的插件，打开详情不要重设 iframe 地址。停用或换版保留旧实例，新菜单指向当前发布。刷新重新装载深链，不承诺恢复未保存输入。Run 结果按冻结链接打开；旧服务下线时明确提示不可用并保留已确认的 Core 结果，不重定向到新版本。

嵌入消息使用 `{protocol: "signaldeck.pluginUi/1", type, ...}`，仅接受表中字段。[主站](../frontend/src/features/plugin-host/plugin-host.tsx)和[插件](../frontend/src/plugin-ui/bridge.ts)都要校验同源 origin、指定父子窗口 source 和消息结构，发送时指定精确 origin。

| 方向 | type 与字段 | 用途 |
| --- | --- | --- |
| 插件 → 主站 | `ready` | 内容入口已装载，主站随后同步当前位置及偏好 |
| 插件 → 主站 | `state`：`dirty`, `busy` 布尔值 | 刷新/关闭提醒及禁止破坏性重载 |
| 插件 → 主站 | `navigate`：`path`，可选 `replace`，可选 `target: "platform"` | 请求宿主变更历史；平台目标仅用于返回来源 |
| 主站 → 插件 | `preferences`：`theme`, `expertMode`，可选 `returnTo` | 同步 light/dark/system、专家展示及返回上下文 |
| 主站 → 插件 | `location`：`path` | 按插件自有语义恢复路径、query 和 fragment |

iframe 从传输根入口启动，以 `embedded=1` 明确启用嵌入模式；主站在 ready 后发送业务位置。嵌入子页面使用 replaceState，用户可见历史由主站写入；独立模式继续使用自身导航。路径不得跳出当前挂载。消息不携带业务正文、草稿内容或凭据，插件自行保存编辑内存和处理忙碌时的业务导航。

## 资源、凭据与业务数据

工具要求的资源必须是 Agent 显式授权的子集。启动时核对所属插件及 scope 合同，插件在业务查询中仍要执行[范围限制](plugins.md#资源范围)。

[MCP 调用上下文](../plugins/runtime/plugin_runtime/server.py)只传工具所需资源的非敏感 scope。工具资源凭据加密保存，最终调用才按冻结的 revision 解析为发往插件的 HTTP 请求头，不得占用 `MCP-*`、`traceparent`、`tracestate` 或 `baggage`。凭据不得进入参数、模型消息、描述、scope、快照、证据、日志、错误或插件响应。插件的 [provider 凭据](plugins.md#外部数据配置)只在插件 I/O 边界读取，同样不得返回。

Core 的 MCP 请求只传播 W3C `traceparent`，不发送 baggage 或 tracestate（追踪机制见[架构说明](../backend/ARCHITECTURE.md#运行与证据)）；插件接入自己的追踪时只记录安全身份，不把工具参数、scope、凭据、输出或异常文本写入 span 属性。

Core 与插件只交换值，不交换 ORM、Session 或万能 Context。有状态插件须拥有自己的数据库和角色，不能回退到 Core 数据库；Core 不创建、读取或代理[业务表](data-model.md#插件业务数据)。

## 写操作与恢复

发送网络请求前，Core 保留 operation 和 attempt。插件必须如实声明 `effect`，不能把写操作声明为 read 来获得自动重试或缓存。写响应丢失、超时或取消时可能已有外部效果，Core 保留 `unknown`，并用同一个 operationId 查询或去重。Core 对同一 operation 的互斥不能替代插件在自身事务中的去重；查询返回 `not_found` 必须能证明该操作没有产生效果，不能把仍在处理或暂时不可见当作不存在。

Finance 的任务报告和 Notes 写入必须把业务效果与不可变回执同事务提交；相同 operationId 携带不同参数、工具或资源范围时拒绝。[查询](../plugins/runtime/plugin_runtime/operations.py)复核工具授权及范围，进行中返回 `unknown`，提交后返回原结果，确认未生效后才返回 `not_found`。该保证不延伸到任意远程写入。任务报告和笔记不可覆盖，后续修改须产生新记录与操作。

MCP `notifications/cancelled` 必须与当前 `tools/call` 的请求、协议和会话身份匹配。插件尽力停止对应工作，但同步调用或已提交事务仍可能完成。通知和断连都不证明已回滚；Core 只在有界时间内尝试发送，失败时保留操作身份和未确认效果，不盲目重写。

读操作默认取新数据；跨 Run 缓存只由 Agent 显式声明并由 Core 处理。缓存内容不符合当前输出声明时按未命中处理，重新读取并校验；缓存存储或完整性错误不按未命中处理。插件不得在新 Run 的 provider 失败时悄悄返回先前 Run 的值。

## Notes 来源与检索合同

[Notes 写入声明](../plugins/notes/notes_plugin/main.py)省略来源类别时记为 `unclassified`，不得从内容反推。只有 `derived` 可带非空引用；插件验证每项来源均是授权集合内已存在的不可变笔记，缺失或跨集合时整次拒绝。引用存在不代表模型读过或核实了其内容。来源、笔记和操作回执的事务边界见[数据模型](data-model.md#插件业务数据)。

MCP 检索默认包含整理结果，`includeDerived=false` 仍保留原始与未分类笔记。顶层 `sourceNoteIds` 精确标识本次返回的笔记，工作流应将其映射到派生笔记的来源，不让模型编造 ID。

## Finance/Oracle 研究合同

[Finance](../plugins/finance/finance_plugin/research_evidence.py) 与 [Oracle](../plugins/digital_oracle/oracle_plugin/research_documents_evidence.py) 独立实现同一闭合的 v1 证据合同。保留十进制值、单位、事实期间、来源定位、申报版本与派生引用。精确发布时间与日精度公开日期互斥；`availableByDate` 是版本可用上界，不是发布时间。`verified` 不代表独立审计，用户材料不能自行提升为已核实来源。

Finance 的申报事实与 Oracle 的原文、预测合约、宏观序列须保留[来源边界](plugins.md#来源边界)。同时提供证券代码和 CIK 时必须匹配，不能取其他发行人的申报。

[证据合并](../plugins/finance/finance_plugin/research_collection.py)同时返回完整证据和有界[模型投影](../plugins/finance/finance_plugin/research_context.py)。保留整体及单条截断标记，不能以投影覆盖完整集合或改写数字、单位、期间和原编号。按收盘价与申报股数推算的估值没有对账期间股数变化，只是未核实估计。

[报告编译](../plugins/finance/finance_plugin/research_report_validation.py)使用完整证据，限制公式、单位、期间和阈值来源。单条语义不成立的论断被排除并标记缺口，不修补原值，也不放宽外层、来源或数量校验。叙述和历史对比未经事实核实；规范正文由插件生成。去重来源数不等于独立事实数、印证强度或置信度。

[研究写入](../plugins/finance/finance_plugin/research_tools.py)按调用身份和资源范围去重。与其他任务报告一样不可覆盖；普通创建与上传不能伪造 `researchSnapshotId`。监测写入的原子性、基线与报告绑定见[数据模型](data-model.md#插件业务数据)。市场采集即使只读，也须验证证券授权。

## Finance 研究争议合同

`research_report_compile` 省略 `discussion` 时不生成争议章节，也不因此产生缺口。传入时将各阶段原始记录编入同一规范正文。

阶段和条目见[争议模型](../plugins/finance/finance_plugin/research_discussion_models.py)。未提供某阶段或传 `{}` 都表示阶段缺失，产生资料缺口；有集合则按实际记录校验，空论点集合不等于阶段失败。

证据数组可为空；给出的引用必须经过本次截止、证券及派生依赖检查。省略可选项时不要发送显式 `null`。

双方逐项回应对方原始论点，风险复核与裁决各自覆盖全部原始论点。编号重复、目标未知或对错方、遗漏及不可用证据进入 `dataGaps`，不删除原记录；明确未决本身不是结构错误。

各阶段由调用方分别提交原始输出，不能由裁决模型重新编造完整过程。编译器保证记录完整性与引用资格，不判断论证是否有说服力，也不验证预测方向。所有定性内容标为未核实；含数字或阈值的定性文字触发缺口检测，数值论断必须走 `claims/thresholds` 的校验路径。争议章节写入报告的 `content`，保存、读取、下载和监测报告绑定都使用同一正文。

## Finance K 线事件合同

`signaldeck/finance/price_events_lookup` 只读已完成交易日的美股日线，按闭合规则识别事件并可生成中文摘要。证券与相对强弱基准都须在[资源授权](plugins.md#资源范围)内。事件描述价格事实，不预测、回测或给出交易建议。

`asOfDate` 按纽约日期解释，省略时截至当前时刻，拒绝未来日期。`windowSessions` 只限制报告窗口。省略 `symbols` 会扫描全部授权证券，仅返回命中者；清单为空或规范化后超过 50 只时拒绝。完全相同的规则去重，多个相对强弱规则只能使用同一个基准。

规则参数、默认值和输出字段见 [闭合模型](../plugins/finance/finance_plugin/price_event_contracts.py)，计算语义见[规则实现](../plugins/finance/finance_plugin/price_event_rules.py)。

`minBaseSessions` 按被突破的前期极值距离当前的交易日数过滤，避免在趋势中连续重复报告突破。`engulfing` 与 `pin_bar` 按形态前一日与 `trendSessions` 个交易日前的收盘价比较前置趋势；设为 `0` 时取消趋势条件。

当日纽约时间到 16:30 才纳入计算，单次读取有[历史窗口限制](../plugins/finance/finance_plugin/price_event_tools.py)。按拆股和分红复权，并以最后一个完成交易日的价格为基准，早期价格可能因后续分红下调；[复权因子](../plugins/finance/finance_plugin/price_series.py)需容忍浮点噪声，以免凭空产生新高或新低。缺少任一正值复权收盘价时，该证券改用仅拆股调整的价格并告警；基准同理。事件方向指事件本身，例如向上缺口被回补是下行事件。

摘要和输出区分最近的**已完成**交易日、实际扫描证券和截断前命中数量；休市或未完成时注明。保留复权口径并给出原始收盘价用于对照。行情不可用、历史/成交量不足、基准缺日、缺少分红复权、异常与截断均显式告警，不生成替代数据；价格非正的数据剔除，其余异常 K 线保留并告警。

限制：只有日线；Yahoo 历史数据是当前版本，不是时点存档；分红复权依赖 provider 的复权收盘价，provider 未计入的公司行为仍可能表现为跳空；单根错误报价无法与真实波动自动区分。

## Finance 持仓、分析师预期与内部人交易合同

`holders_lookup`、`analyst_estimates_lookup` 和 `insider_data_lookup` 每次只读[获授权的证券](plugins.md#资源范围)。持仓与一致预期是取数当时的快照，不能据此回答过去某日的持仓或预期；结果不构成交易建议。

- [持仓模型](../plugins/finance/finance_plugin/holder_contracts.py)区分公司整体比例与 provider 列出的最大机构和基金持有人。其 `reportDate` 是各持有人最近一期定期申报的日期，彼此可以不同。
- [分析师预期模型](../plugins/finance/finance_plugin/estimate_contracts.py)采用 provider 在取数时的财季与财年定义，区分未来期间的预测、已公布季度的实际数据和评级变动。评级和预期有取数时间，不表示当时公开于历史任一日。
- `insider_data_lookup` 按交易日期从新到旧返回，`startDate` 和 `endDate` 限定的是交易日期。`transactionType` 和 `price` 取自 provider 的交易描述；描述给出价格区间时不填单一价格。provider 只给交易日期、没有申报时间时，结果省略 `filedAt` 并给出 `insider_filing_time_unavailable` warning。

百分比字段是百分数，例如 `7.97` 表示 7.97%。[持仓](../plugins/finance/finance_plugin/holder_tools.py)和[分析师预期](../plugins/finance/finance_plugin/estimate_tools.py)都区分上游读取失败和未返回数据：两者均告警，不生成替代数据。

## 独立接入与升级

1. 构建独立服务，发布上述身份与工具合同，在插件端完成 schema、scope 和 effect 校验。
2. 为有状态插件配置自己拥有的数据库/角色，为所需资源配置非敏感 scope 及独立凭据。
3. 启动可由 Worker 访问的 MCP endpoint，获取发布描述，通过 Core 通用插件目录登记。
4. 在 Workflow Package Agent 中授予限定工具与资源；确定性策略或模型策略使用同一工具合同。
5. 验证 schema/grant/owner 拒绝、发布身份、故障隔离及真实 MCP 调用。写工具还须验证响应丢失、进行中查询、冲突去重和不可变结果。

升级使用新不可变制品和新 endpoint。安装新发布只移动当前指针；已有 Run 固定原 descriptor，必须在其恢复需求结束前保留旧服务和制品。原地换掉旧 endpoint 会导致明确 release mismatch，不能自动回退到新代码。

参考 [Notes 插件](../plugins/notes/README.md)及[独立插件回归](../backend/tests/test_independent_plugins.py)、[工具网关测试](../backend/tests/test_tool_gateway_target.py)、[协议测试](../backend/tests/test_plugin_wire_contracts.py)。平台验收见[验收标准](platform-e2e.md#验收标准)。
