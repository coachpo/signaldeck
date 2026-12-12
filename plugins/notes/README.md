# Notes 资料工作区

按[插件运行说明](../../docs/plugins.md#构建与运行)启动后打开 `/`，或通过[平台网关](../../docs/writing-extensions.md#统一插件页面)进入。页面能浏览所有集合，**不是**按 Agent 授权隔离的视图；MCP 的创建和检索仍限绑定集合，见[来源与检索合同](../../docs/writing-extensions.md#notes-来源与检索合同)。

## 只读查询

- [业务 HTTP 接口](notes_plugin/web.py)按名称列集合，查询必须指定集合。
- 标题与正文按不区分大小写的字面子串检索。HTTP 默认包含整理结果，页面默认不包含；`includeDerived=false` 仍返回未分类资料。续读时把 `nextCursor` 作为下一次的 `after`，值为 `null` 时结束。按不可变 ID 排序，不是时间序或快照；游标之前的新记录要从第一页重查。
- 详情 ID 可能含 `/`、`?`、`#` 或 Unicode；作为查询参数编码，不要拼进路径。找不到时返回 404。

读取不创建操作或修改笔记；HTTP 业务接口不提供编辑、删除或其他写入入口。

页面链接保留集合、查询、筛选和翻页位置。正文按原文显示，可直接复制。整理结果没有来源链接时须核查正文依据；某条来源读取失败仍可阅读主笔记，按标题或重试链接再查该来源。

工作流的[创建结果](notes_plugin/main.py)用 `noteId` 直达保存的笔记。

## 验证

准备[隔离 PostgreSQL](../../CONTRIBUTING.md#backend-测试数据库)、前端依赖和 Playwright Chromium。在 `backend/` 运行 `uv run pytest tests/test_notes_workspace.py tests/test_notes_browser.py tests/test_independent_plugins.py tests/test_result_declarations.py -q`，覆盖真实 MCP、共享 UI 构建和浏览器导航。
