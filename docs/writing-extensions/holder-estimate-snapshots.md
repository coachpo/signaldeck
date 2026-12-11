# Finance 持仓、分析师预期与内部人交易合同

只读工具 `signaldeck/finance/holders_lookup` 和 `signaldeck/finance/analyst_estimates_lookup` 分别读取一只证券的当前持仓结构和分析师一致预期，`insider_data_lookup` 读取它的内部人交易。三者都需要 `finance-market-data`，`symbol` 必须在 `allowedSymbols` 内。持仓和预期是 provider 在 `retrievedAt` 时的当前快照，没有更早的版本，所以不能回答过去某日的持仓或预期；结果也不构成交易建议。

- [持仓模型](../../plugins/finance/finance_plugin/holder_contracts.py)区分公司整体比例与 provider 列出的最大机构和基金持有人。其 `reportDate` 是各持有人最近一期定期申报的日期，彼此可以不同。
- [分析师预期模型](../../plugins/finance/finance_plugin/estimate_contracts.py)采用 provider 在取数时的财季与财年定义，区分未来期间的预测、已公布季度的实际数据和评级变动。评级和预期有取数时间，不表示当时公开于历史任一日。
- `insider_data_lookup` 按交易日期从新到旧返回，`startDate` 和 `endDate` 限定的是交易日期。`transactionType` 和 `price` 取自 provider 的交易描述；描述给出价格区间时不填单一价格。provider 只给交易日期、没有申报时间时，结果省略 `filedAt` 并给出 `insider_filing_time_unavailable` warning。

百分比字段都是百分数，例如 `7.97` 表示 7.97%；金额和价格是十进制字符串，股数和计数是整数。provider 读取失败时，结果为空并带 `holders_unavailable` 或 `analyst_estimates_unavailable` warning；provider 没有返回任何数据时，给出 `holders_empty` 或 `analyst_estimates_empty`。任何情况下都不生成替代数据。
