# 预测事件与 Kalshi 报价

[预测事件](../writing-extensions.md#financeoracle-研究合同)的自由搜索不能代替明确的合约与规则记录。缺少报价时间或规则时不能作历史比较。

Kalshi 按[定点报价](https://docs.kalshi.com/getting_started/orderbook_responses)解释合约数和价格；NO 买价折算为 YES 卖价后再取深度，空边不从另一个快照补齐。
