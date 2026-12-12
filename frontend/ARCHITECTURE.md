# 前端架构

Web 提供工作流制作、任务启动、结果和计划管理。主站消费 Core 的读模型，业务页面由独立插件提供。整体部署见[运维](../docs/operations.md)。

- [`src/routes.ts`](src/routes.ts)、[`src/components/layout.tsx`](src/components/layout.tsx)：布局在页面 Outlet 旁常驻插件宿主。工作流集和重复安排的详情链接用 [`editorPath`](src/lib/editor-path.ts) 生成，避免合法标识 `new` 与新建入口冲突。
- [业务页面](src/pages/platform/) 通过 [hooks](src/hooks/) 读取与提交数据，查询键与失效范围来自 [query-keys.ts](src/lib/query-keys.ts)。准备查询的键保留所有自有字段；[平台查询缓存](src/App.tsx)按整份响应替换，避免深合并将 `constructor`、`__proto__` 等业务字段当作对象内部属性。
- [`src/plugin-ui`](src/plugin-ui/)：`pnpm build:plugin-ui` 输出到 `plugins/runtime/plugin_runtime/web`，由插件 `/ui` 提供并计入插件制品摘要。
- 插件宿主通过同一份挂载登记协调 Core 页面目录与 Nginx 转发；禁用或失联的嵌入页不影响主站其他路由。桥接、同源信任和冻结深链见[插件页面合同](../docs/writing-extensions.md#统一插件页面)。
- [schema 与 YAML 转换](src/lib/platform-authoring/)不依赖 React、DOM、网络或 query cache，只修改同一 YAML AST，保持遗漏、显式 null、空和默认值分离。Core 的闭合 schema 与编译结果才是权威；编辑器可解析 `$ref` 和判别 `anyOf`，但 Core 拒绝它们；编辑器不能制作的 `type: null` 节点不代表 Core 禁止该类型。
- 任务表单与专家控件复用同一编辑和校验语义。未确认启动时，从普通任务转入 `draftId` 地址也不能解除输入锁或丢失启动身份。流程图只呈现编译计划，不在浏览器调度 DAG。
- [任务草稿会话](src/pages/platform/task-draft-session.ts)按来源区分新建、已存草稿、原运行和常用配置。尚未落库的修改在编辑器卸载后仍提供刷新提醒；收到草稿回执后，待核实的启动请求仍保留原身份。

## 入口

[视觉系统](docs/design-system.md) · [浏览器运行合同](docs/browser-runtime.md) · [平台验收](../docs/platform-e2e.md) · [前端检查](CONTRIBUTING.md)
