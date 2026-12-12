# 前端贡献指南

## 验证

在 `frontend/` 按 [CI](../.github/workflows/ci.yml) 运行：

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test:run
```

- 定向运行用 `pnpm exec vitest run <test-path>`。改动路由或外壳，还要运行相应的组件测试与 `pnpm exec playwright test e2e/shell.spec.ts`。跨栈场景按[平台验收](../docs/platform-e2e.md#执行层与场景选择)分流。
- [类型检查](tsconfig.json)不含 `e2e/`；改动浏览器用例须运行 `pnpm lint`。保持 [React Hooks 检查](eslint.config.js)启用，修复状态同步而非放宽 `react-hooks/set-state-in-effect`。
- 改包声明或值的往返转换时，同时验证[编解码器](src/lib/platform-authoring/schema/codec.test.ts)和[表单](src/components/platform-authoring/generated-form/schema-form.test.tsx)；[Core 校验](../backend/app/domain/schema_contract.py)是最终合同。
- 在 Playwright 中用可访问角色或标签定位；显式等待响应或可见状态。
