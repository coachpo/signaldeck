# Backend App Guide

Keep adapter transactions and transport SDKs behind [Core boundaries](../ARCHITECTURE.md); ORM rows and Sessions do not cross a port. Use the existing error and credential projection for all responses.

- `core/encryption.py` rejects a non-empty payload without the `__encrypted__` envelope (plaintext), an unsupported envelope `version`, and a wrong key or invalid token; keep those failures. `infrastructure/secret_storage.py` `EncryptedJSONB` stores the envelopes, and credential values resolve only in I/O adapters from the revision frozen in the binding.
- In `api/platform_packages.py`, literal routes such as `/import` and `/validate-manifest` stay before `/{package_key}`.
- Schedule previews and mutations depend on `get_schedule_service` ([engine availability](../README.md#计划接口)).
- `infrastructure/temporal_agent.py` passes the tool gateway as `DynamicToolset(ToolsetFactory(invoke), id="gateway")` when constructing the `Agent`. With the pinned Pydantic AI 2.40.0, a plain custom `AbstractToolset` is not temporalized and an `@agent.toolset` registration binds too late for durable activities, so keep the wrapper and its stable `id`.
