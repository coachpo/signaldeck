"""Authorized tool operations with durable attempt evidence and effect-aware recovery."""

from __future__ import annotations

import asyncio
from contextlib import AbstractAsyncContextManager
from copy import deepcopy
from datetime import UTC, datetime
from typing import Any, Protocol

from app.application.tool_cache import ToolCacheStore, fetched_result, read_cache_key
from app.domain.execution import ApplicationError
from app.domain.schema_contract import DomainValidationError, json_equal, validate_value
from app.domain.tool_contracts import (
    PluginRelease,
    ToolCatalog,
    ToolDefinition,
    ToolInvocationContext,
    ToolOperationRecord,
    ToolResult,
    canonical_digest,
)


class ToolEvidenceStore(Protocol):
    def operation_guard(
        self, operation_id: str, deadline: datetime
    ) -> AbstractAsyncContextManager[bool]:
        """Yield exclusive logical-operation ownership; False must not write evidence."""
        ...

    async def get_operation(self, operation_id: str) -> ToolOperationRecord | None: ...

    async def count_execute_attempts(
        self, operation_id: str, *, excluding_codes: frozenset[str] = frozenset()
    ) -> int: ...

    async def close_interrupted_attempts(self, operation_id: str, through_attempt: int) -> None:
        """Record attempts up to this number still running as unknown worker_interrupted."""
        ...

    async def reserve_operation(self, operation: ToolOperationRecord) -> bool:
        """Durably insert before I/O; return False on existing operation ID."""
        ...

    async def begin_attempt(self, operation_id: str, kind: str) -> int:
        """Durably admit a network attempt before sending, or reject a closed operation."""
        ...

    async def finish_attempt(self, operation_id: str, attempt: int, result: ToolResult) -> None: ...

    async def finish_operation(self, operation_id: str, result: ToolResult) -> None:
        """Persist result; reject any overwrite of a confirmed success."""
        ...


class ToolTransport(Protocol):
    async def execute(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
    ) -> ToolResult: ...

    async def query(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        context: ToolInvocationContext,
    ) -> ToolResult: ...

    async def verify_release(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        context: ToolInvocationContext,
    ) -> ToolResult: ...


class ResourceLimiter(Protocol):
    def acquire(
        self,
        resources: dict[str, dict[str, Any]],
        operation_id: str,
        deadline: datetime,
    ) -> AbstractAsyncContextManager[None]: ...


# These attempts ended without an outcome from the plugin because their worker stopped or
# lost its activity lease. Repeating a read is safe, so they do not use up its attempts.
_INTERRUPTED_ATTEMPTS = frozenset({"worker_interrupted", "cancelled_effect_unconfirmed"})


class ToolGateway:
    def __init__(
        self,
        catalog: ToolCatalog,
        transport: ToolTransport,
        evidence: ToolEvidenceStore,
        limiter: ResourceLimiter | None = None,
        cache: ToolCacheStore | None = None,
    ):
        self.catalog = catalog
        self.transport = transport
        self.evidence = evidence
        self.limiter = limiter
        self.cache = cache

    async def call(
        self,
        tool_id: str,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
    ) -> ToolResult:
        if tool_id not in context.tool_grants:
            return ToolResult(status="failed", code="tool_not_granted")
        try:
            release, tool = self.catalog.binding(tool_id)
            validate_value(tool.input_schema, arguments, "$.arguments")
        except (ValueError, DomainValidationError):
            return ToolResult(status="failed", code="invalid_tool_input")
        if set(tool.resource_requirements) - set(context.resource_grants):
            return ToolResult(status="failed", code="resource_not_granted")
        if set(context.resource_bindings) - set(context.resource_grants):
            return ToolResult(status="failed", code="resource_binding_not_granted")
        for resource_id in tool.resource_requirements:
            binding = context.resource_bindings.get(resource_id)
            if binding is None or binding.get("pluginId") != tool.owner_plugin_id:
                return ToolResult(status="failed", code="resource_binding_unavailable")
        if context.cache_policy is not None and tool.effect != "read":
            return ToolResult(status="failed", code="write_tool_cache_forbidden")
        if context.cache_policy is not None and self.cache is None:
            return ToolResult(status="failed", code="tool_cache_unavailable")
        async with self.evidence.operation_guard(context.operation_id, context.deadline) as owned:
            if not owned:
                # A live owner may still commit an external effect or its result evidence.
                return ToolResult(status="unknown", code="operation_in_progress", retryable=True)
            try:
                return await self._call_owned(release, tool, arguments, context)
            except ApplicationError as exc:
                if exc.code != "operation_cancelled":
                    raise
                # Denying a new attempt cannot replace the outcome of an earlier request.
                return ToolResult(status="failed", code=exc.code)

    async def _call_owned(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
    ) -> ToolResult:
        tool_id = tool.tool_id
        proposed = ToolOperationRecord(
            context=context,
            tool_id=tool_id,
            input_digest=canonical_digest(arguments),
            effect=tool.effect,
            arguments=deepcopy(arguments),
        )
        fresh = await self.evidence.reserve_operation(proposed)
        previous = await self.evidence.get_operation(context.operation_id)
        if previous is None:
            raise RuntimeError("Operation reservation was not durable")
        if (
            not json_equal(
                previous.context.model_dump(mode="json"), context.model_dump(mode="json")
            )
            or previous.tool_id != tool_id
            or previous.effect != tool.effect
            or previous.input_digest != proposed.input_digest
        ):
            return ToolResult(status="failed", code="operation_identity_conflict")
        if not fresh:
            # The guard admits no live owner, so an attempt begun before this owner read the
            # operation and still marked running belongs to a stopped worker.
            await self.evidence.close_interrupted_attempts(context.operation_id, previous.attempts)
        # Every request is preceded by its recorded attempt, so a write from an earlier
        # delivery that never began one (stopped while waiting for a permit) was never sent.
        write_unconfirmed = tool.effect == "write" and previous.attempts > 0
        if previous.status == "succeeded" and previous.result is not None:
            await self._publish_cache(previous.result)
            return previous.result
        if not fresh and previous.status == "failed" and previous.result is not None:
            if not previous.result.retryable:
                return previous.result
        if datetime.now(UTC) >= context.deadline:
            return await self._complete(
                context,
                ToolResult(
                    status="unknown" if write_unconfirmed else "failed",
                    code=(
                        "deadline_effect_unconfirmed" if write_unconfirmed else "deadline_exceeded"
                    ),
                ),
            )
        cached = await self._cached_read(release, tool, arguments, context)
        if cached is not None:
            return await self._complete(context, cached)
        absence_confirmed = False
        if write_unconfirmed:
            recovered, absence_confirmed = await self._reconcile(release, tool, context)
            if recovered.status != "not_found":
                return await self._complete(context, recovered)
        execute_attempts = await self.evidence.count_execute_attempts(
            context.operation_id,
            excluding_codes=_INTERRUPTED_ATTEMPTS if tool.effect == "read" else frozenset(),
        )
        return await self._execute(
            release,
            tool,
            arguments,
            context,
            execute_attempts,
            absence_confirmed,
            effect_unconfirmed=previous.status == "unknown" and not absence_confirmed,
        )

    async def _cached_read(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
    ) -> ToolResult | None:
        if self.cache is None or context.cache_policy is None:
            return None
        key = read_cache_key(release, tool, arguments, context)
        cached = await self.cache.get(key, context.cache_policy.ttl_seconds, context.run_id)
        if cached is None:
            return None
        try:
            validate_value(tool.output_schema, cached.output, "$.cachedOutput")
        except DomainValidationError:
            # The cache spans Core versions. An older validation rule may have
            # admitted a value the current Run cannot use; perform a fresh read.
            return None
        verified = await self._attempt(release, tool, {}, context, verify_only=True)
        if verified.status != "succeeded":
            return verified
        assert cached.cache_provenance is not None
        return cached if cached.cache_provenance.expires_at > datetime.now(UTC) else None

    async def _reconcile(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        context: ToolInvocationContext,
    ) -> tuple[ToolResult, bool]:
        if release.supports_operation_query:
            result = await self._attempt(release, tool, None, context)
            if result.status not in {"succeeded", "not_found"}:
                code = (
                    "deadline_effect_unconfirmed"
                    if datetime.now(UTC) >= context.deadline
                    else "effect_unconfirmed"
                )
                return ToolResult(status="unknown", code=code), False
            return result, result.status == "not_found"
        if release.supports_operation_deduplication:
            # Safe replay is not evidence that the earlier write had no effect.
            return ToolResult(status="not_found"), False
        return ToolResult(status="unknown", code="effect_unconfirmed"), False

    async def _execute(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any],
        context: ToolInvocationContext,
        previous_execute_attempts: int,
        absence_confirmed: bool,
        *,
        effect_unconfirmed: bool,
    ) -> ToolResult:
        result = ToolResult(
            status="failed" if absence_confirmed else "unknown",
            code="effect_not_applied" if absence_confirmed else "attempt_limit_reached",
        )
        for execution_index in range(previous_execute_attempts, tool.max_attempts):
            result = await self._attempt(release, tool, arguments, context)
            if result.status == "succeeded":
                break
            if result.status == "failed" and tool.effect == "write" and effect_unconfirmed:
                # Rejecting this replay cannot establish the outcome of the earlier write.
                result = ToolResult(
                    status="unknown", code="effect_unconfirmed", retryable=result.retryable
                )
                if not result.retryable:
                    break
            if result.status == "unknown" and tool.effect == "write":
                effect_unconfirmed = True
                await self._complete(context, result)
                result, absence_confirmed = await self._reconcile(release, tool, context)
                if result.status != "not_found":
                    break
                effect_unconfirmed = not absence_confirmed
                result = ToolResult(
                    status="failed" if absence_confirmed else "unknown",
                    code="effect_not_applied" if absence_confirmed else "effect_unconfirmed",
                    retryable=execution_index + 1 < tool.max_attempts,
                )
            if not result.retryable or datetime.now(UTC) >= context.deadline:
                break
        await self._publish_cache(result)
        return await self._complete(context, result)

    async def _attempt(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any] | None,
        context: ToolInvocationContext,
        *,
        verify_only: bool = False,
    ) -> ToolResult:
        if self.limiter is None:
            return await self._network_attempt(
                release, tool, arguments, context, verify_only=verify_only
            )
        resources = {ref: context.resource_bindings[ref] for ref in tool.resource_requirements}
        if not resources:
            resources = {"plugin:" + release.plugin_id: {}}
        admitted = False
        denied: ApplicationError | None = None
        try:
            async with self.limiter.acquire(resources, context.operation_id, context.deadline):
                admitted = True
                try:
                    return await self._network_attempt(
                        release, tool, arguments, context, verify_only=verify_only
                    )
                except ApplicationError as exc:
                    if exc.code != "operation_cancelled":
                        raise
                    # Preserve the denial across normal permit release without wrapping it
                    # in the limiter's TaskGroup or masking an independent release error.
                    denied = exc
        except Exception:
            if denied is not None:
                raise
            if not admitted:
                # Without a permit nothing was sent, so the call had no effect.
                expired = datetime.now(UTC) >= context.deadline
                return ToolResult(
                    status="failed",
                    code="deadline_exceeded" if expired else "external_resource_unavailable",
                )
            if verify_only:
                return ToolResult(status="failed", code="plugin_release_unavailable")
            return ToolResult(status="unknown", code="external_resource_interrupted")
        assert denied is not None
        raise denied

    async def _network_attempt(
        self,
        release: PluginRelease,
        tool: ToolDefinition,
        arguments: dict[str, Any] | None,
        context: ToolInvocationContext,
        *,
        verify_only: bool = False,
    ) -> ToolResult:
        remaining = (context.deadline - datetime.now(UTC)).total_seconds()
        if remaining <= 0:
            return ToolResult(status="failed", code="deadline_exceeded")
        attempt = await self.evidence.begin_attempt(
            context.operation_id,
            "cache_validation" if verify_only else "query" if arguments is None else "execute",
        )
        try:
            async with asyncio.timeout(min(tool.timeout_seconds, remaining)):
                if verify_only:
                    result = await self.transport.verify_release(release, tool, context)
                elif arguments is None:
                    result = await self.transport.query(release, tool, context)
                else:
                    result = await self.transport.execute(release, tool, arguments, context)
            result = result.model_copy(update={"cache_provenance": None})
            if verify_only and result.status != "succeeded":
                result = ToolResult(
                    status="failed", code=result.code or "plugin_release_unavailable"
                )
            if result.status == "succeeded" and not verify_only:
                try:
                    validate_value(tool.output_schema, result.output, "$.output")
                except DomainValidationError:
                    result = ToolResult(
                        status="unknown" if tool.effect == "write" else "failed",
                        code="invalid_tool_output",
                    )
            if (
                result.status == "succeeded"
                and context.cache_policy is not None
                and not verify_only
            ):
                assert arguments is not None
                key = read_cache_key(release, tool, arguments, context)
                result = fetched_result(result, key, context)
            if arguments is not None and result.status == "not_found":
                result = ToolResult(status="unknown", code="invalid_transport_result")
        except asyncio.CancelledError:
            # A retried operation validates again; only a write keeps an unconfirmed effect.
            result = ToolResult(
                status="failed" if verify_only else "unknown",
                code=(
                    "cache_validation_cancelled" if verify_only else "cancelled_effect_unconfirmed"
                ),
                retryable=verify_only,
            )
            await asyncio.shield(
                self.evidence.finish_attempt(context.operation_id, attempt, result)
            )
            await asyncio.shield(self._complete(context, result))
            raise
        except Exception:
            # Transport exceptions can embed endpoint credentials or response contents.
            result = ToolResult(
                status="failed" if verify_only else "unknown",
                code="plugin_release_unavailable" if verify_only else "transport_interrupted",
                retryable=not verify_only,
            )
        await self.evidence.finish_attempt(context.operation_id, attempt, result)
        return result

    async def _complete(self, context: ToolInvocationContext, result: ToolResult) -> ToolResult:
        await self.evidence.finish_operation(context.operation_id, result)
        return result

    async def _publish_cache(self, result: ToolResult) -> None:
        provenance = result.cache_provenance
        if (
            self.cache is not None
            and result.status == "succeeded"
            and provenance is not None
            and not provenance.hit
        ):
            await self.cache.put(provenance.cache_key, provenance.source_operation_id)
