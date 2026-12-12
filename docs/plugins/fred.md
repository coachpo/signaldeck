# FRED 可用版本

FRED 的观测日期与[当时可知的修订版本](https://fred.stlouisfed.org/docs/api/fred/realtime_period.html)不同，均不是发布时间。按原序列解释单位、频率、季调和年化。Oracle 的宏观利率查询在多个序列间分摊返回限额。

`research_macro_evidence` 只取 FRED；按截止时刻之前最后一个完整纽约日选取可用版本。多序列[共用请求预算](../../plugins/digital_oracle/oracle_plugin/research_macro.py)，先返回的序列可能耗尽预算。
