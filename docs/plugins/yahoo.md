# Yahoo 行情、新闻与期权

> **读取时机**：改动 Finance 的 Yahoo 行情或新闻查询前。
> **适用路径**：`plugins/finance/finance_plugin/providers/yahoo_quote_provider.py`、`plugins/finance/finance_plugin/providers/yahoo_news_provider.py`

Finance 用日线的常规开盘时刻和周、月线的交易所本地零点标记行情，不能把标签当成收盘时刻。Yahoo 新闻剔除无有效发布时间的文章并报告数量。

锁定的 [yfinance](../../plugins/finance/uv.lock) 会在进程中缓存历史结束窗口和相同搜索，改 OHLCV 与新闻查询时须保留重新取数的能力。

持有人、内部人交易及分析师预期不可回溯，见[快照限制](../writing-extensions.md#finance-持仓分析师预期与内部人交易合同)。

Oracle 的 Yahoo 期权链即使请求 `includeGreeks`，锁定的客户端也只提供隐含波动率。
