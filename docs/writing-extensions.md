# 编写独立插件

> **读取时机**：改动独立插件、MCP、结果深链或插件挂载之前。
> **适用路径**：`plugins/**`、`frontend/src/plugin-ui/**`、`frontend/gateway/**`、`backend/app/domain/tool_contracts.py`

SignalDeck 插件是独立发布、独立进程的业务服务。Core 通过数据库保存的发布描述和 MCP Streamable HTTP 调用插件，不在 `backend/app` 内注册 Python 业务代码；登记插件描述不会部署业务服务。Finance、Digital Oracle 和 Notes 的构建、配置与本地运行见 [`plugins/README.md`](../plugins/README.md)。

## 单一工具契约

工具身份为 `publisher/plugin/tool`，前缀必须是所属插件，例如 `signaldeck/finance/reports_create` 和 `example/notes/create`。发布的 `ToolDefinition` 同时用于目录、模型工具声明、dispatch、输入校验和输出校验；模型声明和插件实现不得另行维护约束不同的 schema。

每个工具声明 owner、description、inputSchema、outputSchema、`effect: read|write`、resourceRequirements、timeoutSeconds 和 maxAttempts，输入输出都必须是 object schema。有效工具由启用的发布、Agent 的 tools 选择及其 resource grants 共同决定：确定性 Agent 所选工具必须在其 tools grant 中，模型 Agent 只能看见授权工具；Gateway 在每次调用前仍校验授权与参数，不依赖模型遵守指令。

合同的 Core 依据是 [`tool_contracts.py`](../backend/app/domain/tool_contracts.py) 和 [`schema_contract.py`](../backend/app/domain/schema_contract.py)，插件侧 wire 与 dispatch 实现见 [`plugins/runtime/plugin_runtime`](../plugins/runtime/plugin_runtime/)。

## 固定协议与 schema 子集

MCP protocol 固定为 `2025-11-25`。Schema dialect 为 JSON Schema 2020-12，子集标识为 `signaldeck.schema/1`：

支持的关键字以 [schema 子集实现](../backend/app/domain/schema_contract.py) 为准。未知关键字一律拒绝，不能静默丢弃；所有对象均闭合。

schema/1 拒绝 `default` 和 `examples`。需要这两个注解的 schema 节点显式声明 `x-signaldeck-schema: signaldeck.schema/2`；标记不向子节点继承，每个带注解的节点各自声明，便于单独作为字段合同校验。`examples` 必须是数组；每个示例和 `default` 都须通过该节点完整闭合 schema 的校验，对象值同样受闭合字段、`required` 与嵌套约束，因此 `default: null` 只在该节点本身接受 null 时合法，不能借默认值引入 nullable 联合。服务端不会据注解改写工具参数或 Workflow 输入；表单何时物化默认值见[输入与标题](workflow-contract.md#输入与标题)。

## 发布描述

发布描述 `PluginRelease` 包含：

- `pluginId`、`releaseId`、`artifactDigest`：插件及不可变制品身份；
- `endpoint`、可选 `pageUrl`：MCP 和业务页面的 HTTP(S) 地址，不允许 URL 凭据、query 或 fragment；页面也可使用下述受限的 `/apps/<mountKey>/` 相对基址；
- 可选 `ui`：闭合的 `signaldeck.pluginUi/1` 页面入口，要求同时提供 `pageUrl`；省略时不序列化，显式 null 拒绝；
- `protocolVersion`、`tools`、`contractDigest`：固定协议和完整工具定义；contract digest 是按工具身份排序后规范化工具声明的散列；
- `configSchema`：资源非敏感 scope 的固定合同；
- `supportsOperationQuery`、`supportsOperationDeduplication`：写恢复能力声明。

插件以 `GET /release` 提供描述，`GET /health` 返回 `{status, releaseId}`。Core 通过 `POST /api/plugins` 登记描述，`PATCH /api/plugins/{publisher}/{plugin}` 修改 enabled；同一插件与制品身份不能登记不同描述（`release_conflict`）。目录读取只返回保存的描述和已有 operation 健康观测，不连接插件；禁用的无关插件不参与 launch 解析。

每次调用的 `_meta["signaldeck/release"]` 携带四字段精确身份：pluginId、releaseId、artifactDigest、contractDigest。MCP adapter 验证协议、工具集合与发布绑定，插件也拒绝身份不符的业务调用。制品摘要在进程启动时对插件目录和共享 runtime 下的全部文件计算，包括 VERSION、代码、web assets、锁文件和随包文档，只排除 `__pycache__`、`.venv` 和 `.git`；三个插件与应用共用一个镜像，但摘要只覆盖自己的目录和共享 runtime，因此各自的制品身份仍然独立；Finance 和 Oracle 还绑定已解析的非敏感 provider 设置。因此修改随包文档或这些设置同样会产生新的制品身份。

### 声明结果页面链接

工具可选声明 `resultLinks`，每项为闭合的 `{version: "signaldeck.resultLink/1", key, label, path, query}`，同一工具内 key 唯一，label 非空。`query` 把非空 URL 参数名绑定到该工具 output schema 中存在的 `tool.output.<字段>` 标量引用；`path` 只能是安全相对路径（允许空串），不能以 `/` 开头，不能包含 scheme、authority、query、fragment、反斜杠、控制字符或 `.`、`..` 段。发布的 `pageUrl` 提供页面基址，Core 只按确认的工具输出绑定和编码参数，不理解报告或笔记参数。

resultLinks 属于工具 contract digest，新增或修改链接须发布新制品，不改动已冻结的发布；页面路径与参数由插件自己的发布声明，Core 不推断业务路由。Workflow 如何选择、绑定并在历史中读取这些链接见[插件链接](workflow-contract.md#插件链接)。

## 统一插件页面

插件保持独立进程、业务 API、数据库和页面所有权。主站只提供常驻布局和通用页面宿主，Nginx 负责固定上游转发；Core 不代理业务数据，也不从插件 ID 推导上游。

发布可以声明一个入口：

```json
{"ui": {"version": "signaldeck.pluginUi/1", "title": "资料"}}
```

`title` 为非空业务名称，最长 120 字符；未知字段、版本和显式 null 均拒绝。进入页面目录的发布，其 `pageUrl` 路径须精确为 `/apps/<mountKey>/`，可以是 HTTP(S) 绝对 URL 或该相对基址；没有 `ui` 的发布不进入目录，其 `pageUrl` 作为普通链接打开。页面声明不进入工具 contractDigest，但随完整不可变发布保存和冻结，修改它必须发布新制品。

部署文件由 `SIGNALDECK_PLUGIN_MOUNTS_FILE` 指定，Core 与网关读取同一份内容：

```json
{
  "version": "signaldeck.pluginMounts/1",
  "mounts": [{
    "mountKey": "archive-release-1",
    "pluginId": "example/archive",
    "artifactDigest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "upstream": "http://archive-release-1:8000"
  }]
}
```

根对象与每个挂载均闭合。挂载键为 1–64 个小写字母、数字、下划线或连字符，首字符为字母或数字；同一文件不允许重复键或重复的插件制品绑定。上游只允许 HTTP(S) origin，不带凭据、路径、query、fragment 或 Nginx 指令。只有部署方登记的可信插件获得同源挂载，登记插件描述不会自动创建代理。挂载键终身绑定同一插件制品，升级时不能改指向另一个版本。

`GET /api/plugin-pages` 只联结已保存的发布、当前启用状态和部署文件，返回 `{mountKey, pluginId, artifactDigest, title, pageUrl, enabled}` 数组，不访问插件。`pageUrl` 为相对主站的入口；`enabled` 只标记当前启用的发布，决定是否进入菜单。已登记的历史发布和已停用发布仍可通过深链接打开；没有保存描述、页面路径不匹配或没有 `ui` 的挂载不进入目录。未配置文件时目录为空。app 镜像启动时网关生成器读取同一文件，文件不可读或非法时 app 容器（Nginx 与 API）无法启动；运行中的 API 读到不可读或非法的文件时，该目录返回 503 `plugin_mounts_unavailable`，其他接口和历史读取不受影响。

| 路径 | 所有者与行为 |
| --- | --- |
| `/apps/<mountKey>/…` | 主站浏览器路由，承载插件内容及返回来源入口 |
| `/_plugins/<mountKey>/…` | 网关运输路径，转发插件页面、静态资源及业务 API |
| `/api/…` | Core HTTP API，保留运行/命令身份与错误合同 |

插件的静态资源、请求和下载使用自己的传输基址，不能使用指向 Core 的根 `/api`。网关只转发 `/`、`/ui/`、`/assets/` 和 `/api/`，前三者只允许 GET 和 HEAD；公开业务 API 和下载无需访问口令，转发时清除 Authorization 与 Cookie 请求头并隐藏上游的 Set-Cookie，MCP、发布描述和健康检查不经插件路径开放。上游按请求解析，未启用或离线的插件不会让 Nginx 无法启动。同源插件共享浏览器信任，iframe 不是不可信代码的沙箱。

已访问的插件实例留在本标签页内，切换路由只隐藏内容；打开另一业务详情由插件解释路径，不通过重设 iframe src 销毁页面。停用或目录更新不销毁旧实例，新菜单指向新发布。页面刷新重新装载深链接，未保存输入不承诺刷新恢复。Run 结果始终使用冻结的 pageUrl/resultLinks，不随当前目录改写；旧服务下线时显示明确的不可用状态并保留 Core 已确认的结果，不把旧地址重定向到新版本。

嵌入桥接消息的根为 `{protocol: "signaldeck.pluginUi/1", type, ...}`，每类消息只接受列出的字段。双方必须同时校验同源 origin、指定父/子窗口 source 和消息结构，发送时指定精确 origin。

| 方向 | type 与字段 | 用途 |
| --- | --- | --- |
| 插件 → 主站 | `ready` | 内容入口已装载，主站随后同步当前位置及偏好 |
| 插件 → 主站 | `state`：`dirty`, `busy` 布尔值 | 刷新/关闭提醒及禁止破坏性重载 |
| 插件 → 主站 | `navigate`：`path`，可选 `replace`，可选 `target: "platform"` | 请求宿主变更历史；平台目标仅用于返回来源 |
| 主站 → 插件 | `preferences`：`theme`, `expertMode`，可选 `returnTo` | 同步 light/dark/system、专家展示及返回上下文 |
| 主站 → 插件 | `location`：`path` | 按插件自有语义恢复路径、query 和 fragment |

iframe 从传输根入口启动，以 `embedded=1` 明确启用嵌入模式；主站在 ready 后发送业务位置。嵌入子页面使用 replaceState，用户可见历史由主站写入；独立模式继续使用自身导航。路径不得跳出当前挂载。消息不携带业务正文、草稿内容或凭据，插件自行保存编辑内存和处理忙碌时的业务导航。

## 资源、凭据与业务数据

Agent 的 resources 是显式授权集合，工具的 resourceRequirements 必须是其子集。工具资源配置固定所属 pluginId、scope、maxConcurrentCalls 和 requestsPerSecond；launch 验证 owner 和 configSchema，插件在自身业务查询中继续执行 scope 约束。现有插件的资源与 scope 见[插件说明](../plugins/README.md#resource-scopes)。

MCP `_meta["signaldeck/context"]` 携带 runId、nodeId、invocationId、operationId、deadline、toolGrants、resourceGrants 和 resourceBindings（本工具所需资源的非敏感 scope）。工具资源的凭据加密保存在资源中，只在最终网络调用时按冻结 revision 解析为发往插件 endpoint 的 HTTP 请求头，键名不能是 `MCP-*`、`traceparent`、`tracestate` 或 `baggage`；凭据不得出现在工具参数、模型消息、描述、scope、快照、证据、日志、错误或插件响应中。插件自己的 provider 凭据只在插件部署的 I/O 边界读取，同样不得返回；现有插件的变量见[插件说明](../plugins/README.md#build-and-run)。

Core 的 MCP 请求只传播 W3C `traceparent`，不发送 baggage 或 tracestate（追踪机制见[架构说明](../backend/ARCHITECTURE.md#运行与证据)）；插件接入自己的追踪时只记录安全身份，不把工具参数、scope、凭据、输出或异常文本写入 span 属性。

Core 与插件只交换值合同，不交换 ORM、Session 或万能 Context。有状态插件使用自己拥有的数据库和角色，不回退到 Core 数据库；Core 不创建、读取或代理这些业务表，现有插件的表见[数据模型](data-model.md#插件业务数据)。业务 API 与页面属于插件，新增业务能力不需要在 Core 增加 router 或导航定义。

## 写操作与恢复

发送网络请求前，Core 保留 operation 和 attempt。插件必须如实声明 `effect`，不能把写操作声明为 read 来获得自动重试或缓存。写响应丢失、超时或取消时可能已有外部效果，Core 保留 `unknown`，并用同一个 operationId 查询或去重。Core 对同一 operation 的互斥不能替代插件在自身事务中的去重；查询返回 `not_found` 必须能证明该操作没有产生效果，不能把仍在处理或暂时不可见当作不存在。

Finance 的 Agent 报告写入和 Notes 写入在同一 PostgreSQL 事务中保存业务效果和不可变的 operation result，operation advisory lock 防止并发重复；相同 operationId 携带不同参数、工具或资源 scope 时拒绝。`signaldeck/operations/query` 在事务进行中返回 `unknown`，提交后返回原成功结果，确认回滚或不存在后返回 `not_found`，并再次校验调用的工具授权与 scope。这种去重只覆盖插件自己的事务效果，不能宣称任意外部远程写恰好执行一次。Agent 产出的 Finance 报告与 Notes 记录不可覆盖，后续修改产生新的业务记录和操作。

取消使用标准 MCP `notifications/cancelled`：`requestId` 必须匹配当前活动的 `tools/call`，协议和会话身份与该调用一致；共享 runtime 保留会话内的请求关联，使通知能到达正在执行的调用。插件应尽力停止对应工作，但同步 provider 调用或已提交事务可能继续完成，收到通知或 HTTP 断开都不能证明效果已回滚。Core 只在有界时间内尝试发送通知，失败时保留原 operationId 和未确认的写效果，不触发盲目重写。

读操作默认取新数据；跨 Run 缓存只由 Agent 显式声明并由 Core 处理，插件不得在新 Run 的 provider 失败时悄悄返回先前 Run 的值。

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

参考实现和验证入口为 [`plugins/notes`](../plugins/notes/)、[`test_independent_plugins.py`](../backend/tests/test_independent_plugins.py)、[`test_tool_gateway_target.py`](../backend/tests/test_tool_gateway_target.py) 和 [`test_plugin_wire_contracts.py`](../backend/tests/test_plugin_wire_contracts.py)；平台验收标准见[产品说明](platform-e2e.md#验收标准)。
