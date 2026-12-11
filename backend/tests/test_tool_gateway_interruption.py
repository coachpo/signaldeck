"""Interrupted tool calls are closed without inventing an effect, losing a confirmed result
or exhausting a safe read."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest

from app.application.tool_cache import ToolCacheStore, fetched_result, read_cache_key
from app.application.tool_gateway import ToolGateway
from app.domain.execution import ApplicationError
from app.domain.tool_contracts import (
    ToolCatalog,
    ToolOperationRecord,
    ToolReadCachePolicy,
    ToolResult,
    canonical_digest,
)
from app.infrastructure.evidence_store import PostgresToolEvidenceStore
from app.infrastructure.platform_store import PlatformStore
from app.infrastructure.resource_limiter import PostgresResourceLimiter
from tests.test_platform_persistence import prepare_tree
from tests.test_tool_gateway_target import Admission, Transport, context, release, tool

ARGUMENTS = {"value": 1}


@pytest.fixture()
def platform(session_factory):
    store = PlatformStore(session_factory)
    store.initialize()
    prepare_tree(store)
    return store


def invocation_for(definition):
    return context(definition).model_copy(update={"node_id": "n", "invocation_id": "agent"})


async def stopped_owner(platform, definition, invocation):
    """Reserve the operation and begin an execute attempt that is never finished."""
    evidence = PostgresToolEvidenceStore(platform.session_factory)
    reserved = await evidence.reserve_operation(
        ToolOperationRecord(
            context=invocation,
            tool_id=definition.tool_id,
            input_digest=canonical_digest(ARGUMENTS),
            effect=definition.effect,
            arguments=ARGUMENTS,
        )
    )
    assert reserved
    assert await evidence.begin_attempt(invocation.operation_id, "execute") == 1


def attempts(platform, invocation):
    evidence = platform.get_run(invocation.run_id).evidence
    return sorted(
        (item for item in evidence if item.kind == "attempt"), key=lambda item: item.attempt
    )


def end_invocation(platform, invocation_id):
    agent = platform.get_evidence(invocation_id)
    platform.project_agent(
        agent.model_copy(update={"status": "cancelled", "finished_at": datetime.now(UTC)})
    )


def test_read_left_running_by_a_stopped_worker_is_read_again(platform):
    async def scenario():
        definition = tool("read", max_attempts=1)
        invocation = invocation_for(definition)
        await stopped_owner(platform, definition, invocation)
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})])
        gateway = ToolGateway(
            ToolCatalog((release(definition),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
        )
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert result.status == "succeeded" and result.output == {"value": 2}
        assert transport.calls == 1
        first, second = attempts(platform, invocation)
        assert first.status == "unknown" and first.error_code == "worker_interrupted"
        assert first.finished_at is not None
        assert second.status == "succeeded"
        operation = next(
            item
            for item in platform.get_run(invocation.run_id).evidence
            if item.id == invocation.operation_id
        )
        assert operation.status == "succeeded"

    asyncio.run(scenario())


def test_read_cancelled_with_its_worker_lease_is_read_again(platform):
    async def scenario():
        definition = tool("read", max_attempts=1)
        invocation = invocation_for(definition)
        entered, held = asyncio.Event(), asyncio.Event()

        class HeldOnce(Transport):
            async def execute(self, release, tool, arguments, context):
                if self.calls == 0:
                    self.calls += 1
                    entered.set()
                    await held.wait()
                return await super().execute(release, tool, arguments, context)

        transport = HeldOnce([ToolResult(status="succeeded", output={"value": 2})])
        gateway = ToolGateway(
            ToolCatalog((release(definition),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
        )
        interrupted = asyncio.create_task(gateway.call(definition.tool_id, ARGUMENTS, invocation))
        await asyncio.wait_for(entered.wait(), 10)
        # Temporal cancels the activity when its lease is lost; the attempt is then retried.
        interrupted.cancel()
        with pytest.raises(asyncio.CancelledError):
            await interrupted
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert result.status == "succeeded" and result.output == {"value": 2}
        assert transport.calls == 2
        first, second = attempts(platform, invocation)
        assert first.status == "unknown" and first.error_code == "cancelled_effect_unconfirmed"
        assert second.status == "succeeded"

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "query,expected_status,expected_calls",
    [
        (ToolResult(status="not_found"), "succeeded", 1),
        (ToolResult(status="unknown"), "unknown", 0),
    ],
)
def test_write_left_running_is_reconciled_before_any_replay(
    platform, query, expected_status, expected_calls
):
    async def scenario():
        definition = tool("write", max_attempts=2)
        invocation = invocation_for(definition)
        await stopped_owner(platform, definition, invocation)
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})], query=query)
        gateway = ToolGateway(
            ToolCatalog((release(definition, supports_operation_query=True),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
        )
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert result.status == expected_status
        # The earlier write is never replayed blindly: the operation query decides first.
        assert transport.queries == 1 and transport.calls == expected_calls
        recorded = attempts(platform, invocation)
        assert recorded[0].status == "unknown" and recorded[0].error_code == "worker_interrupted"
        assert [item.metadata["networkKind"] for item in recorded] == (
            ["execute", "query", "execute"][: 2 + expected_calls]
        )
        assert all(item.status != "running" for item in recorded)

    asyncio.run(scenario())


def test_interrupted_write_still_uses_its_attempt_budget(platform):
    async def scenario():
        definition = tool("write", max_attempts=1)
        invocation = invocation_for(definition)
        await stopped_owner(platform, definition, invocation)
        transport = Transport([], query=ToolResult(status="not_found"))
        gateway = ToolGateway(
            ToolCatalog((release(definition, supports_operation_query=True),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
        )
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        # The plugin confirmed the write never applied, but its only attempt was spent.
        assert (result.status, result.code) == ("failed", "effect_not_applied")
        assert transport.queries == 1 and transport.calls == 0
        first = attempts(platform, invocation)[0]
        assert (first.status, first.error_code) == ("unknown", "worker_interrupted")

    asyncio.run(scenario())


def test_closing_interrupted_attempts_never_reaches_a_later_owner(platform):
    async def scenario():
        definition = tool("read", max_attempts=1)
        invocation = invocation_for(definition)
        await stopped_owner(platform, definition, invocation)
        evidence = PostgresToolEvidenceStore(platform.session_factory)
        # A later owner's live attempt began after the stale owner read the operation.
        assert await evidence.begin_attempt(invocation.operation_id, "execute") == 2
        await evidence.close_interrupted_attempts(invocation.operation_id, 1)
        first, second = attempts(platform, invocation)
        assert (first.status, first.error_code) == ("unknown", "worker_interrupted")
        assert second.status == "running"

    asyncio.run(scenario())


@pytest.mark.parametrize("effect", ["read", "write"])
def test_call_cancelled_while_waiting_for_a_permit_is_closed_as_cancelled(platform, effect):
    async def scenario():
        definition = tool(effect)
        invocation = invocation_for(definition)
        loop = asyncio.get_running_loop()
        refused = asyncio.Event()

        class ObservedLimiter(PostgresResourceLimiter):
            def _try_acquire(self, *args):
                acquired = super()._try_acquire(*args)
                if not acquired:
                    loop.call_soon_threadsafe(refused.set)
                return acquired

        limiter = ObservedLimiter(platform.session_factory)
        limiter.initialize()
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})])
        gateway = ToolGateway(
            ToolCatalog((release(definition),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
            limiter=limiter,
        )
        # Another call holds the plugin's only permit for as long as this call waits.
        held = {"plugin:" + definition.owner_plugin_id: {"maxConcurrentCalls": 1}}
        async with limiter.acquire(held, "other-operation", invocation.deadline):
            waiting = asyncio.create_task(gateway.call(definition.tool_id, ARGUMENTS, invocation))
            await asyncio.wait_for(refused.wait(), 10)
            # A Run cancel or the Agent deadline cancels the tool activity while it waits.
            waiting.cancel()
            with pytest.raises(asyncio.CancelledError):
                await waiting
        end_invocation(platform, invocation.invocation_id)
        run = platform.get_run(invocation.run_id)
        call = next(item for item in run.evidence if item.id == invocation.operation_id)
        assert call.status == "cancelled" and call.finished_at is not None
        # Nothing was sent, so no write or read result is left unconfirmed.
        assert transport.calls == 0 and not attempts(platform, invocation)
        assert not run.has_unknown_effects and not run.has_unknown_results

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "expired, ended, expected, expected_calls",
    [
        (False, False, ("succeeded", None), 1),
        (True, False, ("failed", "deadline_exceeded"), 0),
        (True, True, ("failed", "operation_cancelled"), 0),
    ],
)
def test_write_an_earlier_delivery_never_sent_is_not_treated_as_possibly_applied(
    platform, expired, ended, expected, expected_calls
):
    async def scenario():
        definition = tool("write")
        invocation = invocation_for(definition)
        if expired:
            invocation = invocation.model_copy(
                update={"deadline": invocation.deadline - timedelta(minutes=5)}
            )
        evidence = PostgresToolEvidenceStore(platform.session_factory)
        # An earlier delivery reserved the call and stopped before its first attempt, for
        # example while its worker waited for a resource permit.
        assert await evidence.reserve_operation(
            ToolOperationRecord(
                context=invocation,
                tool_id=definition.tool_id,
                input_digest=canonical_digest(ARGUMENTS),
                effect=definition.effect,
                arguments=ARGUMENTS,
            )
        )
        if ended:
            end_invocation(platform, invocation.invocation_id)
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})])
        # The plugin can neither look up nor deduplicate an earlier write.
        gateway = ToolGateway(ToolCatalog((release(definition),)), transport, evidence)
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert (result.status, result.code) == expected
        assert transport.calls == expected_calls and transport.queries == 0
        run = platform.get_run(invocation.run_id)
        assert not run.has_unknown_effects
        if ended:
            assert platform.get_evidence(invocation.operation_id).status == "cancelled"

    asyncio.run(scenario())


@pytest.mark.parametrize("effect", ["read", "write"])
def test_permit_failing_after_a_confirmed_result_never_replaces_it(platform, effect):
    async def scenario():
        definition = tool(effect)
        invocation = invocation_for(definition)
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})])
        gateway = ToolGateway(
            ToolCatalog((release(definition),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
            limiter=Admission(True),
        )
        # The plugin's success is committed before the permit fails on exit.
        with pytest.raises(ApplicationError) as conflict:
            await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert conflict.value.code == "operation_result_conflict"
        # Temporal redelivers the failed activity, which returns the success without a resend.
        result = await gateway.call(definition.tool_id, ARGUMENTS, invocation)
        assert result.status == "succeeded" and result.output == {"value": 2}
        assert transport.calls == 1
        evidence = platform.get_run(invocation.run_id).evidence
        call = next(item for item in evidence if item.id == invocation.operation_id)
        assert call.status == "succeeded" and call.output == {"value": 2}

    asyncio.run(scenario())


def test_ended_agent_invocation_leaves_no_call_running(platform, tmp_path):
    from unittest.mock import Mock

    from app.domain.execution import ExecutionEvidence
    from app.infrastructure.artifact_store import ArtifactStore
    from app.infrastructure.temporal_activities import RuntimeActivities

    async def scenario():
        runtime = RuntimeActivities(
            platform, ArtifactStore(tmp_path / "artifacts"), AsyncMock(), "unused", Mock()
        )
        platform.record_evidence(
            ExecutionEvidence(
                id="run-1:node:m", run_id="run-1", node_id="m", kind="node", status="running"
            )
        )
        agent = {
            "invocationId": "run-1:m:agent:1",
            "runId": "run-1",
            "nodeId": "m",
            "attempt": 1,
            "input": {"value": 1},
            "startedAt": datetime.now(UTC).isoformat(),
        }
        await runtime.project_agent({**agent, "status": "running"})
        definition = tool("read", max_attempts=1)
        invocation = context(definition).model_copy(
            update={"node_id": "m", "invocation_id": agent["invocationId"]}
        )
        # Every retry of the call stopped with its worker, so nothing redelivers it.
        await stopped_owner(platform, definition, invocation)
        model = agent["invocationId"] + ":model:1"
        platform.record_evidence_batch(
            [
                ExecutionEvidence(
                    id=model,
                    run_id="run-1",
                    node_id="m",
                    parent_id=agent["invocationId"],
                    kind="model",
                    status="running",
                ),
                ExecutionEvidence(
                    id=model + ":attempt:1",
                    run_id="run-1",
                    node_id="m",
                    parent_id=model,
                    kind="attempt",
                    status="running",
                    attempt=1,
                    metadata={"networkKind": "model_request"},
                ),
            ]
        )
        await runtime.project_agent(
            {**agent, "status": "failed", "errorCode": "agent_execution_failed"}
        )
        left = {
            invocation.operation_id,
            invocation.operation_id + ":attempt:1",
            model,
            model + ":attempt:1",
        }
        calls = {item.id: item for item in platform.get_run("run-1").evidence if item.id in left}
        assert set(calls) == left
        for item in calls.values():
            assert (item.status, item.error_code) == ("unknown", "worker_interrupted"), item.id
            assert item.finished_at is not None

    asyncio.run(scenario())


@pytest.mark.parametrize("effect", ["read", "write"])
def test_delivery_that_outlived_its_agent_never_sends_the_cancelled_call(platform, effect):
    async def scenario():
        definition = tool(effect)
        invocation = invocation_for(definition)
        loop = asyncio.get_running_loop()
        refused = asyncio.Event()

        class ObservedLimiter(PostgresResourceLimiter):
            def _try_acquire(self, *args):
                acquired = super()._try_acquire(*args)
                if not acquired:
                    loop.call_soon_threadsafe(refused.set)
                return acquired

        limiter = ObservedLimiter(platform.session_factory)
        limiter.initialize()
        transport = Transport([ToolResult(status="succeeded", output={"value": 2})])
        gateway = ToolGateway(
            ToolCatalog((release(definition),)),
            transport,
            PostgresToolEvidenceStore(platform.session_factory),
            limiter=limiter,
        )
        held = {"plugin:" + definition.owner_plugin_id: {"maxConcurrentCalls": 1}}
        async with limiter.acquire(held, "other-operation", invocation.deadline):
            outlived = asyncio.create_task(gateway.call(definition.tool_id, ARGUMENTS, invocation))
            await asyncio.wait_for(refused.wait(), 10)
            # Its heartbeat timed out while it waited for the plugin's only permit, so the
            # Agent ended without it, yet its worker still reaches PostgreSQL and the plugin.
            await asyncio.to_thread(end_invocation, platform, invocation.invocation_id)
        closed = platform.get_evidence(invocation.operation_id)
        assert closed.status == "cancelled"
        # The permit is free again, so the delivery is admitted after its call was closed.
        denied = await asyncio.wait_for(outlived, 10)
        assert (denied.status, denied.code, denied.retryable) == (
            "failed",
            "operation_cancelled",
            False,
        )
        assert transport.calls == 0 and not attempts(platform, invocation)
        assert platform.get_evidence(invocation.operation_id) == closed
        operation = await PostgresToolEvidenceStore(platform.session_factory).get_operation(
            invocation.operation_id
        )
        assert (operation.status, operation.attempts, operation.result) == ("pending", 0, None)
        run = platform.get_run(invocation.run_id)
        assert not run.has_unknown_effects and not run.has_unknown_results

    asyncio.run(scenario())


@pytest.mark.parametrize("network_kind", [None, "execute", "query", "cache_validation"])
def test_ended_agent_refuses_unseen_operations_and_new_attempts(platform, network_kind):
    async def scenario():
        definition = tool("write" if network_kind == "query" else "read", max_attempts=1)
        invocation = invocation_for(definition)
        plugin = release(definition, supports_operation_query=network_kind == "query")
        evidence = PostgresToolEvidenceStore(platform.session_factory)
        success = ToolResult(status="succeeded", output={"value": 2})
        transport = Transport([success], query=ToolResult(status="not_found"))
        transport.verify_release = AsyncMock(return_value=ToolResult(status="succeeded"))
        cache = None
        if network_kind == "cache_validation":
            invocation = invocation.model_copy(
                update={"cache_policy": ToolReadCachePolicy(ttl_seconds=60)}
            )
            cache = AsyncMock(spec=ToolCacheStore)
            key = read_cache_key(plugin, definition, ARGUMENTS, invocation)
            cache.get.return_value = fetched_result(success, key, invocation)
        if network_kind is not None:
            await stopped_owner(platform, definition, invocation)
        end_invocation(platform, invocation.invocation_id)
        closed = platform.get_evidence(invocation.operation_id)
        prior_attempts = attempts(platform, invocation)
        gateway = ToolGateway(ToolCatalog((plugin,)), transport, evidence, cache=cache)

        rejected = await gateway.call(definition.tool_id, ARGUMENTS, invocation)

        assert (rejected.status, rejected.code, rejected.retryable) == (
            "failed",
            "operation_cancelled",
            False,
        )
        assert transport.calls == transport.queries == 0
        transport.verify_release.assert_not_awaited()
        assert platform.get_evidence(invocation.operation_id) == closed
        assert attempts(platform, invocation) == prior_attempts
        if network_kind is not None:
            # A request already admitted before the terminal projection can still confirm.
            await evidence.finish_attempt(invocation.operation_id, 1, success)
            assert await gateway.call(definition.tool_id, ARGUMENTS, invocation) == success
            assert transport.calls == transport.queries == 0
        else:
            assert closed is None

    asyncio.run(scenario())
