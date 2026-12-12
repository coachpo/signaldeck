# Backend Tests Guide

Follow the [backend checks and fixture rules](../CONTRIBUTING.md#验证).

- Test persistence on PostgreSQL, not SQLite.
- Fail rather than skip if `WorkflowEnvironment.start_local` cannot start a real Temporal server.
- Keep provider calls on controlled transports, local servers or injected fakes.
- Use real Temporal and plugin-process tests for recovery, cancellation, isolation and unknown write effects.
- Verify aliased JSON over public API boundaries, not private FastAPI router internals.
- Verify secret absence on reads, exports and errors without removing ciphertext and wrong-key checks.
