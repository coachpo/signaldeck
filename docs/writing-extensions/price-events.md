# Finance K 线事件合同

`signaldeck/finance/price_events_lookup` 只读已完成交易日的美股日线，按闭合规则识别事件并可生成中文摘要。证券与相对强弱基准都须在[资源授权](../plugins.md#资源范围)内。事件描述价格事实，不预测、回测或给出交易建议。

`asOfDate` 按纽约日期解释，省略时截至当前时刻，拒绝未来日期。`windowSessions` 只限制报告窗口。省略 `symbols` 会扫描全部授权证券，仅返回命中者；清单为空或规范化后超过 50 只时拒绝。完全相同的规则去重，多个相对强弱规则只能使用同一个基准。

规则参数、默认值和输出字段见 [闭合模型](../../plugins/finance/finance_plugin/price_event_contracts.py)，计算语义见[规则实现](../../plugins/finance/finance_plugin/price_event_rules.py)。

`minBaseSessions` 按被突破的前期极值距离当前的交易日数过滤，避免在趋势中连续重复报告突破。`engulfing` 与 `pin_bar` 按形态前一日与 `trendSessions` 个交易日前的收盘价比较前置趋势；设为 `0` 时取消趋势条件。

当日纽约时间到 16:30 才纳入计算，单次读取有[历史窗口限制](../../plugins/finance/finance_plugin/price_event_tools.py)。按拆股和分红复权，并以最后一个完成交易日的价格为基准，早期价格可能因后续分红下调；[复权因子](../../plugins/finance/finance_plugin/price_series.py)需容忍浮点噪声，以免凭空产生新高或新低。缺少任一正值复权收盘价时，该证券改用仅拆股调整的价格并告警；基准同理。事件方向指事件本身，例如向上缺口被回补是下行事件。

摘要和输出区分最近的**已完成**交易日、实际扫描证券和截断前命中数量；休市或未完成时注明。保留复权口径并给出原始收盘价用于对照。行情不可用、历史/成交量不足、基准缺日、缺少分红复权、异常与截断均显式告警，不生成替代数据；价格非正的数据剔除，其余异常 K 线保留并告警。

限制：只有日线；Yahoo 历史数据是当前版本，不是时点存档；分红复权依赖 provider 的复权收盘价，provider 未计入的公司行为仍可能表现为跳空；单根错误报价无法与真实波动自动区分。
