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

详见[Notes 来源与检索合同](writing-extensions/notes-provenance.md)。

## Finance/Oracle 研究合同

详见[Finance/Oracle 研究合同](writing-extensions/research-evidence.md)。

## Finance 研究争议合同

详见[Finance 研究争议合同](writing-extensions/research-discussion.md)。

## Finance K 线事件合同

详见[Finance K 线事件合同](writing-extensions/price-events.md)。

## Finance 持仓、分析师预期与内部人交易合同

详见[Finance 持仓、分析师预期与内部人交易合同](writing-extensions/holder-estimate-snapshots.md)。

## 独立接入与升级

1. 构建独立服务，发布上述身份与工具合同，在插件端完成 schema、scope 和 effect 校验。
2. 为有状态插件配置自己拥有的数据库/角色，为所需资源配置非敏感 scope 及独立凭据。
3. 启动可由 Worker 访问的 MCP endpoint，获取发布描述，通过 Core 通用插件目录登记。
4. 在 Workflow Package Agent 中授予限定工具与资源；确定性策略或模型策略使用同一工具合同。
5. 验证 schema/grant/owner 拒绝、发布身份、故障隔离及真实 MCP 调用。写工具还须验证响应丢失、进行中查询、冲突去重和不可变结果。

升级使用新不可变制品和新 endpoint。安装新发布只移动当前指针；已有 Run 固定原 descriptor，必须在其恢复需求结束前保留旧服务和制品。原地换掉旧 endpoint 会导致明确 release mismatch，不能自动回退到新代码。

参考 [Notes 插件](../plugins/notes/README.md)及[独立插件回归](../backend/tests/test_independent_plugins.py)、[工具网关测试](../backend/tests/test_tool_gateway_target.py)、[协议测试](../backend/tests/test_plugin_wire_contracts.py)。平台验收见[验收标准](platform-e2e.md#验收标准)。
