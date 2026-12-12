# Frontend Guide

Use the [frontend checks](CONTRIBUTING.md#验证) and [cross-stack acceptance guide](../docs/platform-e2e.md) for standalone and integrated entry points.

- Change router handles and their pages together; do not remount the plugin host on page navigation. Keep active polling and request identity through uncertain launch, rerun and trigger responses, using the existing query families.
- When editing schedule controls, preserve untouched cron parts verbatim; next run times come from the server preview.
- After changing the shared plugin UI or its transitive imports, [rebuild before refreshing plugins](../README.md#快速开始) on the same authorized isolated local stack.

- Fix state synchronization instead of weakening `react-hooks/set-state-in-effect`.
- Cover router and layout changes with component tests and `e2e/shell.spec.ts`.
