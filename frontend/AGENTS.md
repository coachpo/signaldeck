# Frontend Guide

Run package scripts from `frontend/`. The [checks in CONTRIBUTING](../CONTRIBUTING.md#检查测试与构建) and the [cross-stack acceptance guide](../docs/platform-e2e.md) cover the standalone and integrated entry points.

- Change router handles and their pages together; do not remount the plugin host on page navigation. Keep active polling and request identity through uncertain launch, rerun and trigger responses, using the existing query families.
- When editing schedule controls, preserve untouched cron parts verbatim; next run times come from the server preview.
- Shared plugin UI and its transitive imports ship in plugin artifacts. On an authorized isolated local stack, run `./start.sh --detach` and then `./start.sh refresh-plugins` from the repository root with the same environment after edits affecting that bundle.

## Validation

- `package.json` is the command source: Vitest for unit and component tests (focused: `pnpm exec vitest run <test-path>`), Playwright for cross-stack flows.
- Keep the React Hooks recommended rules in `eslint.config.js`, including `react-hooks/set-state-in-effect`; fix state synchronization instead of lowering severity.
- Route and layout changes need their component tests and `e2e/shell.spec.ts`.
