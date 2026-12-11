# 前端架构

Web 单元负责通用工作流的制作、启动、结果阅读和计划管理，以及独立业务插件的宿主。路由与进程入口见 [Vite 脚本](package.json)；可独立构建，整体部署见[运维](../docs/operations.md)。

| 路径（`frontend/` 下） | 职责 |
| --- | --- |
| [`src/routes.ts`](src/routes.ts)、[`src/components/layout.tsx`](src/components/layout.tsx) | 浏览器路径与路由 handle；布局渲染外壳和导航，并在页面 Outlet 旁常驻插件宿主。 |
| [`src/pages/platform`](src/pages/platform/) | 任务、结果、执行更新、自动执行、工作流制作、服务连接和扩展页面。`launch-inputs.tsx`、`budget-controls.tsx` 和 `connection-config.tsx` 是跨页面共用的输入、预算和连接控件；`dependency-graph.tsx` 只布局服务端编译计划；`result-*` 模块把服务端结果阅读模型组织为阅读、交付、导出、比较和差异。 |
| [`src/hooks`](src/hooks/) | 按功能划分的 hook：读取与变更使用 TanStack Query，查询键与失效范围来自 `lib/query-keys.ts`；`use-display-mode.ts` 只保存专家显示开关和默认时区，`use-unsaved-work.ts` 在刷新或关闭前提醒内存中的未保存输入，`use-task-drafts.ts` 读写服务器任务草稿。 |
| [`src/lib`](src/lib/) | API 客户端与线类型（`api-client.ts`、`api/`、`types/`）、查询键、错误到恢复说明的映射（`user-facing-error.ts`）、计划频率与日历编解码，以及浏览器运行时辅助（`chunk-recovery.ts`、`retained-work.ts`、`random-uuid.ts`、`clipboard.ts`，使用规则见[开发规范](docs/browser-runtime.md)）。 |
| [`src/lib/platform-authoring`](src/lib/platform-authoring/)、[`src/components/platform-authoring`](src/components/platform-authoring/) | 不依赖 React 的 schema、值和包源码转换（`package-source.ts` 定点修改同一 YAML AST），以及由 schema 生成的递归表单、schema 编辑器和值检查控件。 |
| `src/components/ui`、`src/components/shared`、`src/styles` | 基础组件、管理外壳与展示控件、主题 token；视觉规则见 [`DESIGN.md`](docs/design-system.md)。 |
| [`src/features/plugin-host`](src/features/plugin-host/) | `/apps/:mountKey/*` 的通用插件宿主。 |
| [`src/plugin-ui`](src/plugin-ui/) | Finance 与 Notes 页面共用的页面外壳、宿主桥接（`bridge.ts` 实现 `signaldeck.pluginUi/1` 消息与挂载相对 URL）、展示组件、主题和剪贴板写入；`pnpm build:plugin-ui` 输出到 `plugins/runtime/plugin_runtime/web`，由插件 `/ui` 提供并计入插件制品摘要。 |



- 插件宿主通过同一份挂载登记协调 Core 页面目录与 Nginx 转发；禁用或失联的嵌入页不影响主站其他路由。桥接、同源信任和冻结深链见[插件页面合同](../docs/writing-extensions.md#统一插件页面)。
- [schema 与 YAML 转换](src/lib/platform-authoring/)不依赖 React、DOM、网络或 query cache，只修改同一 YAML AST，保持遗漏、显式 null、空和默认值分离。Core 的闭合 schema 与编译结果才是权威；编辑器可解析 `$ref` 和判别 `anyOf`，但 Core 拒绝它们；编辑器不能制作的 `type: null` 节点不代表 Core 禁止该类型。
- 任务表单与专家控件复用同一编辑和校验语义。未确认启动时，从普通任务转入 `draftId` 地址也不能解除输入锁或丢失启动身份。未应用的历史输入由用户明确恢复、下载或丢弃，不替换成原始 JSON 编辑器。流程图只呈现编译计划，不在浏览器调度 DAG。

## 入口

[视觉系统](docs/design-system.md) · [浏览器运行合同](docs/browser-runtime.md) · [平台验收](../docs/platform-e2e.md) · [前端检查](../CONTRIBUTING.md#检查测试与构建)
