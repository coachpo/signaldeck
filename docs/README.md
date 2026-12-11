# 文档索引

| 查找 | 权威入口 |
| --- | --- |
| 本地安装与运行 | [快速开始](../README.md#快速开始) |
| 模块、状态和数据流 | [整体架构](../ARCHITECTURE.md)、[Core](../backend/ARCHITECTURE.md)、[Web](../frontend/ARCHITECTURE.md) |
| 产品范围与术语 | [产品说明](product.md)、[术语](glossary.md) |
| 编写工作流或独立插件 | [工作流合同](workflow-contract.md)、[示例](workflow-examples.md)、[插件合同](writing-extensions.md)、[内置插件运行入口](../plugins/README.md) |
| Core HTTP 和持久化 | [API 合同](../backend/docs/api-contract.md)、[数据演进](data-model.md) |
| UI 与浏览器 | [视觉系统](../frontend/docs/design-system.md)、[浏览器运行合同](../frontend/docs/browser-runtime.md) |
| 验收、构建与发布 | [平台验收](platform-e2e.md)、[贡献指南](../CONTRIBUTING.md)、[版本记录](../CHANGELOG.md) |
| 部署、健康、回滚与恢复 | [运维](operations.md) |
| 决策及依据 | [Temporal 执行引擎](adr/0001-temporal-for-durable-execution.md)、[共享镜像与独立发布](adr/0002-shared-image-independent-plugin-releases.md) |

同一个事实由一个入口维护；变更后同步调用方和引用。
