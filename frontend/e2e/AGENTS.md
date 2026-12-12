# Frontend E2E Guide

Select the configuration and arrange prerequisites using the [platform acceptance guide](../../docs/platform-e2e.md#执行层与场景选择).

- Use only launcher-owned databases and processes. Stop only the launcher’s Temporal through its nonce-bound control file. Never target a real provider or application data.

- Tolerate resources saved by earlier specs and retries in the same shared test database (see `reused-connection` in `tasks.spec.ts`).
- Bind resources explicitly in independent v2 fixtures. Set `aliasDuplicateObjects: false` when serializing reused schema objects.
- Verify scroll reachability with wheel or keyboard scrolling plus `toBeInViewport()`; `click({ trial: true })` can pass on clipped content.
- Run [ESLint](../CONTRIBUTING.md#验证) after editing specs; `pnpm typecheck` excludes `e2e/`.
