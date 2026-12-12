# Backend App Guide

Keep adapter transactions and transport SDKs behind [Core boundaries](../ARCHITECTURE.md); do not pass ORM rows or Sessions across ports. Use the existing error and credential projection for all responses. Follow the [package route order](../CONTRIBUTING.md#api).

- Reject non-empty plaintext, unsupported envelope versions and invalid keys or tokens in `core/encryption.py`. Resolve credentials only in I/O adapters using the frozen revision.
- Construct the Temporal Agent with `DynamicToolset` and a stable `id` in `infrastructure/temporal_agent.py`; a plain custom `AbstractToolset` or late `@agent.toolset` registration misses durable binding.
