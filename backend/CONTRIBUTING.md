# 后端贡献指南

## 验证

在 `backend/` 运行与改动对应的 [CI 检查](../.github/workflows/ci.yml)：

```bash
uv run ruff check app tests
uv run black --check app tests
uv run isort --check-only app tests
uv run mypy app
uv run pytest
```

- 定向回归用 `uv run pytest <测试路径>`。[数据库与 E2E 准备](../CONTRIBUTING.md#测试数据库与-e2e-环境)适用于后端及插件测试。使用 PostgreSQL，不以 SQLite 代替 JSONB 和 advisory lock。
- 启动真实引擎的测试在 `TEMPORAL_CLI` 缺失且默认位置不可用时必须失败，不能跳过。恢复、取消和未知写入分别在真实 Temporal、独立插件进程上验证，见[平台验收](../docs/platform-e2e.md#执行层与场景选择)。
- 对外部 provider 使用受控传输或本地协议服务，如 [fake OpenAI](tests/fake_openai_provider.py) 和 [Yahoo 测试替身](tests/test_finance_yahoo_quote_provider.py)，不要让日常测试依赖真实服务。
- API 模型用 `model_dump(mode="json", by_alias=True)` 序列化。以 `app.openapi()["paths"]` 检查路由，以 `TestClient` 核对响应，不依赖 FastAPI 的内部路由对象。
- 读取、导出和错误响应都要检查凭据不可见。密文信封和错钥拒绝由[加密存储测试](tests/test_encrypted_jsonb.py)验证。
- 包测试用[编译器](tests/test_dag_compiler.py)、[平台 API](tests/test_platform_api.py)或[独立夹具](tests/fixtures/)的最小定义，不依赖外部工作流。

## API

[工作流包路由](app/api/platform_packages.py)的字面路径放在 `/{package_key}` 之前。
