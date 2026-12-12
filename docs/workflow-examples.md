# 工作流示例

示例[独立于平台](product.md#工作流与平台解耦原则)，不会随启动安装。任选一份 YAML，使用工作流包界面或[导入 API](workflow-contract.md#独立数据导入与分发)导入，按下表准备资源，再从任务目录选择同名工作流。带链接的工作流名指向各自的使用说明。

| 包 | 工作流 | 保存内容 | 所需连接与插件 |
| --- | --- | --- | --- |
| [资料整理与归档](../demo/research_notes.yaml) | 保存原文 | 逐字归档，不调用模型 | Notes、`notes-workspace` |
| [资料整理与归档](../demo/research_notes.yaml) | [整理笔记](workflow-examples/research-notes.md) | 带检索来源的不可变派生笔记 | Notes、`notes-workspace`、`research-model` |
| [美国个股研究](../demo/us_equity_research.yaml) | [美股证据变化监测](workflow-examples/us-equity-monitor.md) | 观察快照与证据变化，符合条件时另存深研究报告 | Finance、Digital Oracle、`finance-market-data`、`equity-research-model` |
| [美国个股研究](../demo/us_equity_research.yaml) | [美股多空研究](workflow-examples/us-equity-research.md) | 有限多空讨论、独立风险复核、方向判断及可选的上次报告对比 | Finance、Digital Oracle、`finance-market-data`、`equity-research-model` |
| [自选股扫描](../demo/watchlist_price_events.yaml) | [自选股 K 线扫描](workflow-examples/watchlist-price-events.md) | 已完成交易日的事件摘要，符合条件时存 Finance 报告 | 支持整表扫描的 Finance（1.5.0 起）、`finance-market-data` |

模型工作流要求中文输出。运行成功只证明数据链路，不证明[模型判断正确](platform-e2e.md#验证边界)。

## 配置资源

两套 Compose 只补缺失的默认插件与工具资源。自行登记时核对[默认授权](../docker/plugin-defaults.json)和[插件范围](plugins.md#资源范围)。

- 模型连接使用表中对应身份。凭据单独填写，不放进包、提示词或资源范围；单独的研究连接便于服务端隔离模型设置。
- 研究标的须在 `finance-market-data` 的 `allowedSymbols` 中。新建草稿的默认标的 `NVDA` 不在默认授权里。
- 访问 SEC 和 FRED 前分别核对[插件环境配置](plugins.md#外部数据配置)，不要把服务凭据填入业务输入。

## 跨运行缓存

示例默认不复用其他 Run 的工具结果，恢复同一 Run 时仍复用已确认结果。[策略](../backend/app/domain/tool_contracts.py)只适用于已授权的只读工具，见[笔记检索示例](workflow-examples/research-notes.md#复用检索结果)。
