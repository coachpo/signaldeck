# 内置插件运行与数据边界

> **读取时机**：改动 Finance 的 Yahoo 行情或新闻查询前，读[Yahoo 行情、新闻与期权](#yahoo-行情新闻与期权)。
> **适用路径**：`plugins/finance/finance_plugin/providers/yahoo_quote_provider.py`、`plugins/finance/finance_plugin/providers/yahoo_news_provider.py`

从[部署镜像](operations.md#发布与镜像版本)单独运行 [Finance](../plugins/finance/README.md)、[Notes](../plugins/notes/README.md) 或 [Digital Oracle](../plugins/digital_oracle/)，容器命令分别是 `finance`、`notes`、`digital-oracle`。各角色用独立环境，数据库和网络前提见[服务定义](../docker/compose.production.yml)。接入或升级遵守[插件合同](writing-extensions.md#独立接入与升级)。

改动插件目录中的文件（包括 README）、[共享 runtime](../plugins/runtime/plugin_runtime/) 或打包到其中的前端资源会改变对应插件的[制品身份](writing-extensions.md#发布描述)。仅改一个插件不要求升级其余插件。

## 构建与运行

Finance 和 Notes 分别用自己的 PostgreSQL 库与角色设置 `PLUGIN_DATABASE_URL`，启动时只建缺失的表，不回退到 Core 数据库。Oracle 不需要持久化。见[数据归属](data-model.md#插件业务数据)。

用宿主机进程运行时，Finance 和 Notes 的浏览器页面还需要共享 JS 和 CSS。在仓库根执行以下命令，生成的资源随插件发布，运行时不依赖 Node 或主站：

```sh
(cd frontend && pnpm install --frozen-lockfile && pnpm build:plugin-ui)
```

进入选定的 `plugins/finance`、`plugins/digital_oracle` 或 `plugins/notes`，运行 `uv sync --frozen`。设置 `PYTHONPATH="$PWD:$PWD/../runtime"` 并导出；将 `PLUGIN_ENDPOINT` 设为 worker 可达的完整 MCP 地址并导出（例如 `http://127.0.0.1:8091/mcp/`）。然后选择对应命令：

```sh
uv run uvicorn finance_plugin.main:create_app --factory --host 127.0.0.1 --port 8091 --no-access-log
uv run uvicorn oracle_plugin.main:app --host 127.0.0.1 --port 8092 --no-access-log
uv run uvicorn notes_plugin.main:create_app --factory --host 127.0.0.1 --port 8093 --no-access-log
```

用 `GET /release` 核对完整发布描述，`GET /health` 只返回状态及版本。Finance 和 Notes 的 `PLUGIN_PAGE_URL` 默认指向本机开发端口 8091 和 8093。经平台访问时按[统一插件页面](writing-extensions.md#统一插件页面)使用 `/apps/{artifactDigest}/`，不要把本机地址登记给远程浏览器。

### 外部数据配置

- Finance 和 Oracle 的 SEC 数据源用 `EDGAR_CONTACT_EMAIL` 声明[访问身份](https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data)，Oracle 的 FRED 数据源用 `FRED_API_KEY`。缺少配置会产生来源缺口，不得以模拟结果填补。凭据只在[插件 I/O 边界](writing-extensions.md#资源凭据与业务数据)使用。
- 只有[本地栈](../docker-compose.yml)传入 `DIGITAL_ORACLE_PROVIDER_TIMEOUT`。它不统一控制所有来源：文档下载、指定预测事件和研究宏观序列另有上限。
- 超出 Compose 透传范围的选项见 [Finance 配置](../plugins/finance/finance_plugin/config.py)和 [Oracle 配置](../plugins/digital_oracle/oracle_plugin/settings.py)。Finance 的确定性行情后端只用于测试；选择 Alpha Vantage 新闻时还须提供 `ALPHA_VANTAGE_API_KEY`。

Finance 和 Oracle 的非秘密 provider 配置也参与制品身份计算，改超时等选项后按[发布变更](writing-extensions.md#独立接入与升级)处理。

## 来源边界

### FRED 可用版本

FRED 的观测日期与[当时可知的修订版本](https://fred.stlouisfed.org/docs/api/fred/realtime_period.html)不同，均不是发布时间。按原序列解释单位、频率、季调和年化。Oracle 的宏观利率查询在多个序列间分摊返回限额。

`research_macro_evidence` 只取 FRED；按截止时刻之前最后一个完整纽约日选取可用版本。多序列[共用请求预算](../plugins/digital_oracle/oracle_plugin/research_macro.py)，先返回的序列可能耗尽预算。

### 预测事件与 Kalshi 报价

[预测事件](writing-extensions.md#financeoracle-研究合同)的自由搜索不能代替明确的合约与规则记录。缺少报价时间或规则时不能作历史比较。

Kalshi 按[定点报价](https://docs.kalshi.com/getting_started/orderbook_responses)解释合约数和价格；NO 买价折算为 YES 卖价后再取深度，空边不从另一个快照补齐。

### Reddit 的历史样本

Reddit 公开搜索只提供有限样本，不能从当前票数或评论数反推历史。按日期限制时排除无法确定发布时间或无法确定修订满足截止条件的条目。

### SEC 申报与原文覆盖

Finance 的财务事实取自 [SEC companyfacts](https://www.sec.gov/search-filings/edgar-application-programming-interfaces)。标准公司级概念不覆盖所有分部或定制披露；不同资本开支口径不能替换，短债缺失不按零计。Oracle 的 Form 4 摘要只处理非衍生交易；未检出记录不表示没有其他交易。

[原文采集](writing-extensions.md#financeoracle-研究合同)受格式、大小、发布时间和节选范围限制。自动发现的 HTML 和纯文本申报均优先使用申报目录的接收时刻；仅在缺少该时刻时才使用 HTML 的发布时间。发布时刻等于或晚于截止时刻的原文不返回正文或证据。无法确认发布时间时标为 `publication_unknown`，不得据此认定历史可用。用户指定 URL 不能证明发布者权威。

### Treasury 月均利率

Oracle 的 Treasury 月均利率按证券类别和描述区分，不是到期收益率曲线。按记录日期筛选不能证明当时已发布或未修订。

查询指定序列时，所有分页共用一次 [`DIGITAL_ORACLE_PROVIDER_TIMEOUT`](#外部数据配置) 时间预算。在有限分页中未找到某个序列，不代表没有数据。

### Yahoo 行情、新闻与期权

Finance 用日线的常规开盘时刻和周、月线的交易所本地零点标记行情，不能把标签当成收盘时刻。Yahoo 新闻剔除无有效发布时间的文章并报告数量。

锁定的 [yfinance](../plugins/finance/uv.lock) 会在进程中缓存历史结束窗口和相同搜索，改 OHLCV 与新闻查询时须保留重新取数的能力。

持有人、内部人交易及分析师预期不可回溯，见[快照限制](writing-extensions.md#finance-持仓分析师预期与内部人交易合同)。

Oracle 的 Yahoo 期权链即使请求 `includeGreeks`，锁定的客户端也只提供隐含波动率。

## 资源范围

每个工具的资源要求以 `GET /release` 为准，缺失授权时拒绝调用。插件内部错误码不会通过 MCP 暴露给 Core；`plugin_operation_error` 不足以定位业务原因。见[授权合同](writing-extensions.md#资源凭据与业务数据)。

- `finance-market-data` 的 `allowedSymbols` 去除首尾空格并转大写后比较，相对强弱规则使用的基准也须授权。省略证券时扫描的范围见 [K 线事件](writing-extensions.md#finance-k-线事件合同)。
- `notes-workspace` 的创建与检索只限绑定的 `collection`。

bootstrap 只补[缺失的默认资源](../docker/plugin-defaults.json)，不会扩大已有授权。

## 本地验证

准备[后端测试库](../CONTRIBUTING.md#backend-测试数据库)，在 `backend/` 运行真实 MCP 传输与数据库隔离检查：

```sh
uv run pytest tests/test_independent_plugins.py -q
```

页面验证见 [Finance](../plugins/finance/README.md#验证)和 [Notes](../plugins/notes/README.md#验证)。

额外的[镜像冒烟](../plugins/tests/image_smoke.py)不在 CI 中运行。先按[本地镜像验证](operations.md#健康检查与本地验证)构建 `signaldeck:local`（或用 `SIGNALDECK_IMAGE` 指定镜像），准备后端环境和容器能经 `host.docker.internal` 访问的本机测试 PostgreSQL。在仓库根执行：

```sh
backend/.venv/bin/python plugins/tests/image_smoke.py
```

它为三个角色启动独立容器，检查 Finance HTTP 编译、Finance 和 Notes 的 MCP 写入与回查，结束时清理自建容器和 UUID 数据库。
