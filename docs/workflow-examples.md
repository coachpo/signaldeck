# 工作流示例

示例[独立于平台](product.md#工作流与平台解耦原则)，不会随启动安装。任选一份 YAML，使用工作流包界面或[导入 API](workflow-contract.md#独立数据导入与分发)导入，按下表准备资源，再从任务目录选择同名工作流。带链接的工作流名指向各自的使用说明。

| 包 | 工作流 | 保存内容 | 所需连接与插件 |
| --- | --- | --- | --- |
| [资料整理与归档](../demo/research_notes.yaml) | 保存原文 | 逐字归档，不调用模型 | Notes、`notes-workspace` |
| [资料整理与归档](../demo/research_notes.yaml) | [整理笔记](#整理笔记) | 带检索来源的不可变派生笔记 | Notes、`notes-workspace`、`research-model` |
| [美国个股研究](../demo/us_equity_research.yaml) | [美股证据变化监测](#美股证据变化监测) | 观察快照与证据变化，符合条件时另存深研究报告 | Finance、Digital Oracle、`finance-market-data`、`equity-research-model` |
| [美国个股研究](../demo/us_equity_research.yaml) | [美股多空研究](#美股多空研究) | 有限多空讨论、独立风险复核、方向判断及可选的上次报告对比 | Finance、Digital Oracle、`finance-market-data`、`equity-research-model` |
| [自选股扫描](../demo/watchlist_price_events.yaml) | [自选股 K 线扫描](#自选股-k-线扫描) | 已完成交易日的事件摘要，符合条件时存 Finance 报告 | 支持整表扫描的 Finance（1.5.0 起）、`finance-market-data` |

模型工作流要求中文输出。运行成功只证明数据链路，不证明[模型判断正确](platform-e2e.md#验证边界)。

## 配置资源

两套 Compose 只补缺失的默认插件与工具资源。自行登记时核对[默认授权](../docker/plugin-defaults.json)和[插件范围](plugins.md#资源范围)。

- 模型连接使用表中对应身份。凭据单独填写，不放进包、提示词或资源范围；单独的研究连接便于服务端隔离模型设置。
- 研究标的须在 `finance-market-data` 的 `allowedSymbols` 中。新建草稿的默认标的 `NVDA` 不在默认授权里。
- 访问 SEC 和 FRED 前分别核对[插件环境配置](plugins.md#外部数据配置)，不要把服务凭据填入业务输入。

## 跨运行缓存

示例默认不复用其他 Run 的工具结果，恢复同一 Run 时仍复用已确认结果。[策略](../backend/app/domain/tool_contracts.py)只适用于已授权的只读工具，见[笔记检索示例](#复用检索结果)。

## 整理笔记

一次最多使用 20 条字面匹配，默认排除已整理的派生笔记。正文留空时仍按标题整理，不以命中代替相关性。

只有带依据的明确更正才算修订，其他冲突保持未决；只用原文中的日期，不按笔记 ID 或检索顺序断定先后。

关闭整理仍保存有检索来源的派生笔记；仅归档请选“保存原文”。

### 复用检索结果

需要复用只读笔记检索时，在 `find_notes` Agent 下设置：

```yaml
toolCache:
  example/notes/search:
    ttlSeconds: 60
    scope: resource
    key: release_input_resources
```

以上示例可能返回 60 秒内的旧检索结果。

## 美股证据变化监测

指定 `monitorKey` 和 `scope`。每次触发重新冻结截止时刻，只用所选来源与同范围最近的有效基线比较；不使用 `previousReport`。

仅在首次建立有效基线或证据发生实质变化时触发深研究。必需证据无效时不更新基线也不触发研究。报价变化只按显式规则触发，预测的规则、状态、到期变化另列，不跨不兼容规则比较概率。更换范围或规则时更新 `ruleVersion` 并建立新基线；取数时间、顺序或重复采集不触发研究。

采集窗口固定为七天行情和新闻、最近四个可用财务期间。可选持仓与预期快照只在触发深研究时补取，不参与比较。报告只绑定本次观察，见[基线与存储](data-model.md#插件业务数据)。

## 美股多空研究

行情、公司、宏观与新闻政策分析使用同一份冻结证据。多空双方各提最多三条论点，按编号逐项回应；风险复核和裁决再逐项处理。角色分工参考 [TradingAgents](https://github.com/TauricResearch/TradingAgents)。

Finance 校验数值论断和阈值，保存与下载使用同一规范正文；模型叙述和方向仍是未核实的推断。见[研究证据](writing-extensions.md#financeoracle-研究合同)与[争议处理](writing-extensions.md#finance-研究争议合同)。

- 按纽约日期填写 `asOfDate`，不能用已跨日的本地日期提交美国市场的未来日期。
- 自带资料注明来源、期间与单位，不包含凭据；这些材料未经独立核实。延长判断期限不会扩大采集窗口。字段与限制见[研究包](../demo/us_equity_research.yaml)。
- 社交、内部人和预测证据须显式选择。预测还需提供具体事件或合约、假设和选择理由。缺少可选来源时保留缺口。
- 持仓和分析师预期快照须分别启用，只交给公司分析师作定性参考，可能晚于截止日，不纳入数值论断、阈值和证据校验。
- `previousReport` 需手工粘贴，保留标的、日期、期限、判断与来源。仅最终裁决进行定性对比，区分新事实、更正与假设变化；不可比时说明原因。流程不自动读取历史报告。

分清 SEC 期间与申报版本、累计和季度现金流、新闻摘要与政策原文。按申报股数推算的估值未经核实。工作流不交易、不管理持仓、不回测，也不给出校准胜率。见[来源边界](plugins.md#来源边界)。

## 自选股 K 线扫描

自选股是 `finance-market-data` 的 `allowedSymbols`，与个股研究共用；为研究增加的证券也会被扫描。名单为空或超过 50 只会失败，见 [K 线事件合同](writing-extensions.md#finance-k-线事件合同)。

改规则须编辑[扫描包](../demo/watchlist_price_events.yaml)，不是修改平台默认值。

只有最新完成交易日是扫描当天，且窗口内事件总数达到 `minEvents` 才保存。休市或纽约时间 16:30 之前可看到先前交易日的摘要，但不重复保存；按周运行可把 `windowSessions` 设为 5。

重复安排可选纽约时区工作日 16:45。到历史记录查看摘要和报告链接，不会另发推送。事件只描述历史价格。
