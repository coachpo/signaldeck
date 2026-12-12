# SEC 申报与原文覆盖

Finance 的财务事实取自 [SEC companyfacts](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)。标准公司级概念不覆盖所有分部或定制披露；不同资本开支口径不能替换，短债缺失不按零计。Oracle 的 Form 4 摘要只处理非衍生交易；未检出记录不表示没有其他交易。

[原文采集](../writing-extensions.md#financeoracle-研究合同)受格式、大小、发布时间和节选范围限制。自动发现的 HTML 和纯文本申报均优先使用申报目录的接收时刻；仅在缺少该时刻时才使用 HTML 的发布时间。发布时刻等于或晚于截止时刻的原文不返回正文或证据。无法确认发布时间时标为 `publication_unknown`，不得据此认定历史可用。用户指定 URL 不能证明发布者权威。
