# Frontend E2E Guide

Run these specs from `frontend/`. Select the configuration and arrange prerequisites using the [platform acceptance guide](../../docs/platform-e2e.md#执行层与场景选择).

- Use only launcher-owned databases and processes. Fault tests stop the launcher’s Temporal through its nonce-bound control file, not discovered processes or product control routes. Never target a real model provider or reuse application data.

## Writing specs

- One Core database serves every spec and every retry of an invocation, and resources cannot be deleted through the API, so a test must tolerate what earlier specs or attempts saved (see the `reused-connection` annotation in `tasks.spec.ts`).
- Build fixtures with `platform-fixtures.ts`, `task-fixtures.ts` and `task-package-fixtures.ts`: independent v2 definitions with explicit resource bindings. Never read or refer to `demo/`. Serialize reused schema objects with `aliasDuplicateObjects: false`.
- Use accessible role and label locators and explicit response or state waits.
- Prove scroll reachability with `page.mouse.wheel` or keyboard scrolling plus `toBeInViewport()`, as `result-reading.spec.ts` does; `click({ trial: true })` also passes on content clipped by `overflow: hidden`.
- `pnpm typecheck` does not cover `e2e/`; ESLint does, so run `pnpm lint` after editing specs.
