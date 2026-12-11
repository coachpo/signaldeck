# Finance K 线事件合同

只读工具 `signaldeck/finance/price_events_lookup` 按闭合规则在拆股和分红复权后的美股日线上识别 K 线事件，可扫描指定证券或整个自选股范围，并按需生成中文摘要。它需要 `finance-market-data`，`symbols` 和相对强弱的 `benchmark` 都必须在 `allowedSymbols` 内。结果只描述已完成交易日的价格事实，不预测走势，不做回测，也不构成交易建议。

输入包含 1–20 条 `detectors`，可选 1–5 个 `symbols`、`asOfDate`（纽约日期；省略为当前时间，未来日期拒绝）、`windowSessions`（1–120，默认 20，只报告最近这些交易日内的事件）和 `includeDigest`（默认 false）。省略 `symbols` 时按自选股扫描：扫描 `allowedSymbols` 中的全部证券（代码去掉首尾空格并转大写后去重），至多 50 只，超过时以 `price_events_watchlist_too_large` 拒绝，没有授权证券时以 `price_events_no_granted_symbols` 拒绝（插件侧代码，经 MCP 调用时 Core 只记录 `plugin_operation_error`，见[插件说明](../../plugins/README.md#resource-scopes)）；结果只列出有事件的证券。发布合同把本工具的 `timeoutSeconds` 设为 120 秒，覆盖逐只读取 50 只证券的耗时。每条规则只接受其闭合参数模型中的字段，省略时取默认值；多余参数、越界取值或缺少 `benchmark` 直接拒绝，完全相同的规则去重。小数参数使用十进制字符串。三种中性规则以外都可设 `direction: up|down` 只保留一侧；多条相对强弱规则必须使用同一个基准。

规则参数、默认值和输出字段见 [闭合模型](../../plugins/finance/finance_plugin/price_event_contracts.py)，计算语义见[规则实现](../../plugins/finance/finance_plugin/price_event_rules.py)。

`minBaseSessions` 只保留被突破的前 N 日极值至少在这么多个交易日之前形成的事件，用来去掉趋势中逐日重复的新高、突破和相对强弱；默认 1 表示不过滤，取值不能超过 `lookback`。`engulfing` 和 `pin_bar` 要求形态前一日的收盘价低于（up）或高于（down）`trendSessions` 个交易日之前的收盘价，`0` 取消趋势条件。

交易日按纽约日期划分，当日纽约时间 16:30 后才算完成，未完成的 K 线不参与计算。单次读取约两年、最多 500 个交易日。规则读取按拆股和分红复权的开高低收：复权因子取 provider 复权收盘价与收盘价之比，并以最后一个完成交易日为基准，所以最新价格等于 provider 价格，更早的价位按之后的分红相应下调。与所在段因子相差不足十万分之一的交易日沿用该段因子，避免浮点噪声把持平的价格拆成新高或新低。任一交易日缺少正的复权收盘价时，该证券退回只按拆股调整的价格，并给出 `price_events_dividend_unadjusted` warning；相对强弱的基准同样处理。事件 `direction` 表示事件本身的价格方向，例如向上缺口被回补是 down 事件。

摘要和输出区分最近的**已完成**交易日、实际扫描证券和截断前命中数量；休市或未完成时注明。保留复权口径并给出原始收盘价用于对照。行情不可用、历史/成交量不足、基准缺日、缺少分红复权、异常与截断均显式告警，不生成替代数据；价格非正的数据剔除，其余异常 K 线保留并告警。

限制：只有日线；Yahoo 历史数据是当前版本，不是时点存档；分红复权依赖 provider 的复权收盘价，provider 未计入的公司行为仍可能表现为跳空；单根错误报价无法与真实波动自动区分。
