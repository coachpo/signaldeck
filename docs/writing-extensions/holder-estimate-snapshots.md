# Finance 持仓、分析师预期与内部人交易合同

`holders_lookup`、`analyst_estimates_lookup` 和 `insider_data_lookup` 每次只读[获授权的证券](../plugins.md#资源范围)。持仓与一致预期是取数当时的快照，不能据此回答过去某日的持仓或预期；结果不构成交易建议。

- [持仓模型](../../plugins/finance/finance_plugin/holder_contracts.py)区分公司整体比例与 provider 列出的最大机构和基金持有人。其 `reportDate` 是各持有人最近一期定期申报的日期，彼此可以不同。
- [分析师预期模型](../../plugins/finance/finance_plugin/estimate_contracts.py)采用 provider 在取数时的财季与财年定义，区分未来期间的预测、已公布季度的实际数据和评级变动。评级和预期有取数时间，不表示当时公开于历史任一日。
- `insider_data_lookup` 按交易日期从新到旧返回，`startDate` 和 `endDate` 限定的是交易日期。`transactionType` 和 `price` 取自 provider 的交易描述；描述给出价格区间时不填单一价格。provider 只给交易日期、没有申报时间时，结果省略 `filedAt` 并给出 `insider_filing_time_unavailable` warning。

百分比字段是百分数，例如 `7.97` 表示 7.97%。[持仓](../../plugins/finance/finance_plugin/holder_tools.py)和[分析师预期](../../plugins/finance/finance_plugin/estimate_tools.py)都区分上游读取失败和未返回数据：两者均告警，不生成替代数据。
