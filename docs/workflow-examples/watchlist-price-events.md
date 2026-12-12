# 自选股 K 线扫描

自选股是 `finance-market-data` 的 `allowedSymbols`，与个股研究共用；为研究增加的证券也会被扫描。名单为空或超过 50 只会失败，见 [K 线事件合同](../writing-extensions.md#finance-k-线事件合同)。

改规则须编辑[扫描包](../../demo/watchlist_price_events.yaml)，不是修改平台默认值。

只有最新完成交易日是扫描当天，且窗口内事件总数达到 `minEvents` 才保存。休市或纽约时间 16:30 之前可看到先前交易日的摘要，但不重复保存；按周运行可把 `windowSessions` 设为 5。

重复安排可选纽约时区工作日 16:45。到历史记录查看摘要和报告链接，不会另发推送。事件只描述历史价格。
