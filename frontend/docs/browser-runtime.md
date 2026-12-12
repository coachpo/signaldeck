# 浏览器运行合同

> **读取时机**：修改业务草稿、未确认命令、浏览器存储或需安全上下文的能力前。
> **适用路径**：`frontend/src/lib/**`、`frontend/src/hooks/**`、`frontend/src/pages/platform/**`、`frontend/src/plugin-ui/**`、`frontend/src/features/plugin-host/**`

- 业务草稿只放在应用内存，刷新或关闭前由 `beforeunload` 提醒；需要跨刷新保留时使用服务器任务草稿接口。浏览器存储不保存业务输入、准备配置或凭据：`localStorage` 只存主题、专家显示开关和新安排的默认时区，`sessionStorage` 只存插件页面返回主站所需的平台地址，以及未确认重跑的 `launchId`、包/工作流身份和核对令牌。
- 新增模块级的保留草稿或未确认命令身份时，必须调用 [`retained-work.ts`](../src/lib/retained-work.ts) 的 `registerRetainedWork`。页面文件因重启或重新部署无法加载时，`chunk-recovery.ts` 只在没有登记内容时自动重新加载；存在登记内容，或重新加载后首次打开仍失败时，保留路由错误页。
- 刷新保护应覆盖内存内容的整个保留期，而不是只覆盖编辑器挂载期间。仅存内存的安排草稿、触发身份、连接和安装文件选择登记时启用 `warnOnUnload`；插件宿主在有未保存内容或操作未完成时也禁止自动重载。重跑身份无法写入会话存储时，当前页面会话仍可重试，刷新会丢失身份，需提示用户。
- 经 HTTP 以非本机地址打开的页面（局域网地址或可信反向代理）不是安全上下文，浏览器不提供 `crypto.randomUUID`、`crypto.subtle` 和 `navigator.clipboard`；`localhost` 和 `127.0.0.1` 属于安全上下文，本机检查发现不了这类问题。随机标识使用 [`random-uuid.ts`](../src/lib/random-uuid.ts)；剪贴板写入使用 [`clipboard.ts`](../src/lib/clipboard.ts) 的 `copyText`（插件页面通过 `window.SignalDeckUI.copyText` 调用），它在缺少 `navigator.clipboard` 时改用浏览器复制命令，只在同一次点击处理中有效，因此调用前不能先等待其他异步操作。其他只在安全上下文可用的能力必须先检测可用性或捕获失败并提供替代路径，不能让页面渲染失败。单元测试用 `frontend/src/test/insecure-context.ts` 的 `stubInsecureContext()` 去掉 `crypto.randomUUID` 和 `crypto.subtle`。
