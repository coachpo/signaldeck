# Core API 与模型预算

> **读取时机**：改动 Core 对外 HTTP、模型输出预算或凭据读取前。
> **适用路径**：`backend/app/api/**`、`backend/app/schemas/**`、`backend/app/infrastructure/model_runtime.py`

## 预算与模型输出上限

- `maxTokens`（每次 Agent 执行的累计 token 额度）接受正整数或 `unlimited`；可选的 `maxOutputTokens`（单次输出上限）接受正整数、`auto` 或 `provider_default`。显式 `null` 和非正数一律拒绝，不能冒充省略或不限额。
- 省略 `maxOutputTokens` 时按 `auto` 执行。`auto` 在累计额度有限时使用剩余额度，不限时不发送输出上限；数值在累计额度有限时取它与剩余额度中较小的一个；`provider_default` 从不发送输出上限参数，也不发送 `null`。
- 模型资源的可选 `providerCapabilities` 是闭合对象，必填的 `outputTokenLimitParameter` 取 `max_tokens`、`max_completion_tokens` 或 `max_output_tokens`：前两者只用于 `apiStyle: chat_completions`，后者只用于 `responses`，组合不匹配时拒绝。省略时 Chat Completions 使用 `max_completion_tokens`，Responses 使用 `max_output_tokens`；显式 `null` 拒绝。该配置随模型绑定冻结，由 I/O adapter 选择实际 HTTP 字段，不按 endpoint 或模型名推断，读取时也不探测服务。部分 OpenAI 兼容网关忽略 `max_completion_tokens` 而遵守 `max_tokens`，超出上限的输出会以 `model_output_limit_exceeded` 失败；这类服务应配置为 `max_tokens`。

## 外部合同与凭据

- 对外 JSON 使用 camelCase，内部 Python 使用 snake_case；请求和响应 schema 继承 [`CamelModel`](../app/schemas/common.py)，不在路由里手写转换。`CamelModel` 设 `extra="forbid"`，请求中的未知字段按请求校验失败处理。
- [`main.py`](../app/main.py) 把应用错误（`ApplicationError`、`ApiError`、Core 制品不可用、定义与配置校验）、请求校验错误（422 `validation_error`）和框架 HTTP 错误统一映射为 `{code, message, details[]}`：未匹配的路由为 404 `route_not_found`，不允许的方法为 405 `method_not_allowed`（保留 `Allow` 头），其他为 `http_error`。新增的错误详情必须经过 [`errors.py`](../app/core/errors.py) 的现有安全过滤，并且不得包含 API key、password、token、secret、authorization、内部堆栈、数据库凭据或个人数据。
- 金额、数量和市值跨 API 边界以十进制字符串传输，不用浮点数；时间以 UTC ISO 8601 字符串传输并以 `Z` 结尾（`CamelModel` 分别序列化 `Decimal` 和 `datetime`）；请求中的时间（包括 `snapshotAt`、`createdFrom` 和 `createdTo` 查询参数）须带时区偏移，缺少时按请求校验失败处理。
- 资源凭据只写：通过写入表单提交，加密保存并带 revision；读取只返回是否存在和 revision，不回填到表单，也不出现在错误详情、日志或下载内容中。Run 冻结 credential revision，只有 I/O adapter 按该 revision 解析凭据；revision 已轮换时明确失败，不改读当前版本。凭据值不得进入模型消息、工具参数、定义、快照、引擎 payload、日志、诊断或产物。

## 准备、启动与重投

[工作流路由](../app/api/platform_packages.py)的 `prepare` 只从已保存配置和调用证据生成核对结果与 `bindingToken`，不会探测服务或创建 Run。令牌覆盖修订、工作流、输入、资源配置及凭据 revision、插件发布和有效预算；Core 制品在 Launch 另行冻结，不属于该令牌。启动携带令牌时若绑定已变，返回 409 `binding_changed`，调用方重新准备并让用户核对。响应不确定时保留同一 `launchId` 与原意图，重投先复用已提交命令而不按当前配置重新绑定；不同意图不能复用同一身份。

## 连接预设

连接选择是部署方提供的只读非敏感表单预设，不探测服务、不改资源，resource ID 由所选工作流的公开声明确定，不使用平台预置名单，也不自动选一项。未配置文件时返回空列表；文件不可读或无效时返回 503。凭据单独填写，不进入预设。API 读取 `SIGNALDECK_CONNECTION_PRESETS_FILE`。本地 Compose 只读挂载该文件，服务器模板不挂载。请求与响应字段以[路由](../app/api/connection_presets.py)和[模型](../app/schemas/connection_presets.py)为准。
