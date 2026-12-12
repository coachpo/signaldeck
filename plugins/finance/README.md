# Finance 报告工作区

Finance 提供报告、格式和编译器。[单独启动](../../docs/plugins.md#构建与运行)后打开 `/`。普通模式可查历史、使用已有格式。用 `?report=<slug>` 或 `?reportId=<id>` 直达一份报告；工作流结果使用后者。下载得到保存的 Markdown。任务报告显示名省略唯一后缀，不能当作存储身份。遇到引用问题先核查原文和来源，不以报告已生成推断研究完整。见[研究合同](../../docs/writing-extensions.md#financeoracle-研究合同)。

[历史查询](finance_plugin/api/reports.py)在服务端搜索全部报告，不是筛选当前页。关键词按名称、公开 slug 或正文字面子串匹配；同排序值以 ID 稳定排序。

先填写并核对预览，解决缺失、未知、无效或循环引用，再生成新报告。通过 API 提交预览时同时传入格式原文 `expectedContent` 和预览结果 `expectedCompiled`，才能同时检测格式及动态引用变化；遇到 `409 preview_changed` 重新预览后再提交。

专家模式可制作格式、预览草稿、上传 Markdown、编辑或删除普通报告。格式须先保存才能据此生成。任务报告在页面和 [API](finance_plugin/services/report_service.py) 均不可更改或删除。切换模式或条目保留本页草稿与填写值，不自动保存或生成；刷新或离开可能丢失这些内容。

写入期间不能切换或编辑。失败后可继续修改草稿；未确认是否保存或删除时，先查列表核实，再决定是否重试。

## 业务字段与引用

用显示名称设置填写项和必填性，在正文插入 `⟦公司名称⟧` 等可读标记。编辑器须逐字保留未改的格式和代码片段，不把标记当作存储语法。

报告引用可随最新报告、排序位置、证券或标签变化。按证券或标签引用时，可选筛选项留空或没有匹配报告，引用内容为空；只有不带筛选条件的“最新报告”才从全部报告中选取。固定到指定报告时用[引用列表](finance_plugin/api/templates.py)中的存储名称 `name`，不要用面向读者的 `label`。

[编译器](finance_plugin/services/template_compiler_service.py)解析正文中的字段声明和引用。声明不出现在结果中；可选项未填写时为空，未声明的输入引用按必填处理。

## 验证

从仓库根目录运行。准备[后端测试库](../../CONTRIBUTING.md#backend-测试数据库)和后端依赖；第一组的页面测试还需要前端依赖和 Playwright Chromium。

```sh
(cd backend && uv run pytest tests/test_finance_page.py tests/test_finance_api.py tests/test_independent_plugins.py -q)
PYTHONPATH=plugins/finance:plugins/runtime \
  backend/.venv/bin/python -m pytest plugins/finance/tests/test_finance_ux.py -q
```

[页面回归](../../backend/tests/test_finance_page.py)随 CI 构建共享 UI 并实测浏览器。独立的 `test_finance_ux.py` 是额外的 HTTP 检查，不在该 CI 入口中。

独立检查使用能建库和删库的专用 `TEST_DATABASE_URL`，或查询[后端测试容器的映射端口](tests/test_finance_ux.py)。它不会启动容器，只创建和清理本次 UUID 测试库。
