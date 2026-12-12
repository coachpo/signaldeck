# Finance/Oracle 研究合同

[Finance](../../plugins/finance/finance_plugin/research_evidence.py) 与 [Oracle](../../plugins/digital_oracle/oracle_plugin/research_documents_evidence.py) 独立实现同一闭合的 v1 证据合同。保留十进制值、单位、事实期间、来源定位、申报版本与派生引用。精确发布时间与日精度公开日期互斥；`availableByDate` 是版本可用上界，不是发布时间。`verified` 不代表独立审计，用户材料不能自行提升为已核实来源。

Finance 的申报事实与 Oracle 的原文、预测合约、宏观序列须保留[来源边界](../plugins.md#来源边界)。同时提供证券代码和 CIK 时必须匹配，不能取其他发行人的申报。

[证据合并](../../plugins/finance/finance_plugin/research_collection.py)同时返回完整证据和有界[模型投影](../../plugins/finance/finance_plugin/research_context.py)。保留整体及单条截断标记，不能以投影覆盖完整集合或改写数字、单位、期间和原编号。按收盘价与申报股数推算的估值没有对账期间股数变化，只是未核实估计。

[报告编译](../../plugins/finance/finance_plugin/research_report_validation.py)使用完整证据，限制公式、单位、期间和阈值来源。单条语义不成立的论断被排除并标记缺口，不修补原值，也不放宽外层、来源或数量校验。叙述和历史对比未经事实核实；规范正文由插件生成。去重来源数不等于独立事实数、印证强度或置信度。

[研究写入](../../plugins/finance/finance_plugin/research_tools.py)按调用身份和资源范围去重。与其他任务报告一样不可覆盖；普通创建与上传不能伪造 `researchSnapshotId`。监测写入的原子性、基线与报告绑定见[数据模型](../data-model.md#插件业务数据)。市场采集即使只读，也须验证证券授权。
