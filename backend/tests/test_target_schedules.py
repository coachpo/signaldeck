"""Real Temporal/PostgreSQL delivery and Schedule lifecycle regression scenarios."""

import asyncio
import os
import threading
import time
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
from google.protobuf.duration_pb2 import Duration
from pydantic import ValidationError
from pydantic_ai.durable_exec.temporal import PydanticAIPlugin
from sqlalchemy import create_engine, delete, event
from sqlalchemy.orm import sessionmaker
from temporalio import workflow
from temporalio.activity import ActivityCancellationDetails
from temporalio.api.workflowservice.v1 import RegisterNamespaceRequest
from temporalio.client import (
    Client,
    ScheduleBackfill,
    ScheduleOverlapPolicy,
    WorkflowExecutionStatus,
    WorkflowFailureError,
)
from temporalio.exceptions import ApplicationError as TemporalApplicationError
from temporalio.service import RPCError, RPCStatusCode
from temporalio.testing import ActivityEnvironment, WorkflowEnvironment
from temporalio.worker import UnsandboxedWorkflowRunner, Worker

from app.application.dispatch import AdmissionRejected, CommandDispatcher
from app.application.launch import LaunchService
from app.domain.compiler import compile_package
from app.domain.execution import ApplicationError, LaunchOrigin
from app.domain.schedules import ScheduleDefinition, ScheduleFireRecord
from app.domain.tool_contracts import PluginRelease, ToolDefinition, tool_contract_digest
from app.infrastructure.artifact_store import ArtifactStore
from app.infrastructure.core_artifacts import CoreArtifactError, CoreArtifactStore, task_queue
from app.infrastructure.platform_store import PlatformStore
from app.infrastructure.schedule_store import ScheduleStore, ScheduleTargetRow, ScheduleTriggerRow
from app.infrastructure.temporal_dispatch import TemporalRunEngine
from app.infrastructure.temporal_payloads import create_data_converter
from app.infrastructure.temporal_schedules import TemporalScheduleService, engine_schedule_id
from app.workers.schedule_fire import ScheduleFireWorkflow, TemporalScheduleActivities

CORE = "sha256:" + "c" * 64


class StaticCore:
    def __init__(self, digest=CORE):
        self.digest = digest

    def current_digest(self):
        return self.digest

    def verify(self, digest):
        # Lifecycle fixtures deliberately substitute only the executable loader.
        assert digest == self.digest


@workflow.defn(name="SignalDeckWorkflow")
class ControlledRun:
    """A real engine execution held open independently of the query projection."""

    def __init__(self):
        self.released = False

    @workflow.run
    async def run(self, spec: dict) -> dict:
        if spec["workflowKey"] != "fast":
            await workflow.wait_condition(lambda: self.released)
        return {"status": "succeeded"}

    @workflow.signal
    def release(self):
        self.released = True


@pytest.fixture()
def stores(database_url, tmp_path):
    database = create_engine(database_url)
    sessions = sessionmaker(database, expire_on_commit=False)
    artifacts = ArtifactStore(tmp_path / "artifacts")
    store = PlatformStore(sessions, artifacts=artifacts)
    schedules = ScheduleStore(sessions)
    store.initialize()
    schedules.initialize()
    tool = ToolDefinition(
        tool_id="example/schedule/echo",
        owner_plugin_id="example/schedule",
        input_schema={"type": "object"},
        output_schema={"type": "object"},
    )
    release = PluginRelease(
        plugin_id="example/schedule",
        release_id="one",
        artifact_digest="sha256:" + "d" * 64,
        endpoint="http://unused.invalid/mcp",
        tools=(tool,),
        contract_digest=tool_contract_digest((tool,)),
    )
    store.install_plugin(release.plugin_id, release.model_dump(mode="json", by_alias=True))
    definition = {
        "metadata": {"key": "scheduled", "name": "Scheduled"},
        "agents": {
            "worker": {
                "inputSchema": {"type": "object"},
                "outputSchema": {"type": "object"},
                "strategy": {"kind": "deterministic", "toolId": tool.tool_id},
                "tools": [tool.tool_id],
            }
        },
        "workflows": {
            name: {
                "inputSchema": {"type": "object"},
                "outputSchema": {"type": "object"},
                "nodes": {"run": {"uses": "worker", "inputMapping": {"ref": "workflow.input"}}},
                "outputMapping": {"ref": "nodes.run.output"},
                "deadlineSeconds": 120,
            }
            for name in ("slow", "fast")
        },
    }
    compiled = compile_package(definition)
    store.save_package(
        "scheduled",
        "fixture",
        compiled.package.model_dump(mode="json", by_alias=True),
        {},
        compiled.content_hash,
    )
    yield store, schedules, artifacts
    database.dispose()


def definition(**updates):
    return ScheduleDefinition(
        name="Schedule",
        package_key="scheduled",
        workflow_key="slow",
        cron="0 0 1 1 *",
        paused=False,
        **updates,
    )


async def until(predicate, timeout=15):
    async with asyncio.timeout(timeout):
        while not await predicate():
            await asyncio.sleep(0.05)


async def release(client, run_id):
    async def exists():
        try:
            await client.get_workflow_handle(run_id).signal("release")
            return True
        except RPCError as exc:
            if exc.status != RPCStatusCode.NOT_FOUND:
                raise
            return False

    await until(exists)


async def server(artifacts, **kwargs):
    cli = os.environ.get("TEMPORAL_CLI", "/tmp/sd-temporal-bin/temporal")
    assert Path(cli).is_file(), "TEMPORAL_CLI must point to pinned Temporal CLI 1.8.3"
    return await WorkflowEnvironment.start_local(
        dev_server_existing_path=cli,
        data_converter=create_data_converter(artifacts),
        plugins=[PydanticAIPlugin()],
        **kwargs,
    )


def worker(client, store, core=CORE):
    activities = TemporalScheduleActivities(
        LaunchService(store, StaticCore(core)),
        store,
        TemporalRunEngine(client, StaticCore(core)),
        ScheduleStore(store.session_factory),
    )
    # ControlledRun is a test-only engine lifecycle endpoint. Production runs use the
    # separately tested sandboxed DAG runtime; no application work is stubbed in the client.
    return Worker(
        client,
        task_queue=task_queue(core),
        workflows=[ControlledRun, ScheduleFireWorkflow],
        activities=[activities.launch_fire, activities.wait_run, activities.cancel_run],
        workflow_runner=UnsandboxedWorkflowRunner(),
    )


@asynccontextmanager
async def stack(stores):
    store, schedule_store, artifacts = stores
    async with await server(artifacts) as environment:
        async with worker(environment.client, store):
            yield environment.client, TemporalScheduleService(
                environment.client, schedule_store, task_queue(CORE)
            )


@asynccontextmanager
async def short_retention_stack(stores):
    store, schedules, artifacts = stores
    settings = {
        "system.namespaceMinRetentionLocal": "1s",
        "system.namespaceCacheRefreshInterval": "100ms",
        "history.timerProcessorMaxPollInterval": "100ms",
        "history.timerProcessorUpdateAckInterval": "100ms",
        "history.retentionTimerJitterDuration": "0s",
        "history.cacheTTL": "500ms",
        "history.eventsCacheTTL": "500ms",
    }
    flags = [
        arg
        for key, value in settings.items()
        for arg in ("--dynamic-config-value", f'{key}="{value}"')
    ]
    namespace = "schedule-retention"
    async with await server(artifacts, dev_server_extra_args=flags) as env:
        await env.client.workflow_service.register_namespace(
            RegisterNamespaceRequest(
                namespace=namespace, workflow_execution_retention_period=Duration(seconds=2)
            )
        )
        client = Client(**(env.client.config() | {"namespace": namespace}))
        async with worker(client, store):
            yield client, TemporalScheduleService(client, schedules, task_queue(CORE))


def test_schedule_definition_contract():
    assert definition().catchup_window_seconds == 60
    for update in (
        {"time_zone": "invalid/zone"},
        {"catchup_window_seconds": 0},
        {"overlap_policy": "replace"},
    ):
        with pytest.raises(ValidationError):
            definition(**update)


def test_atomic_outbox_redelivery_uses_one_engine_execution(stores, monkeypatch):
    async def scenario():
        store, _, _ = stores
        async with stack(stores) as (client, _):
            run = LaunchService(store, StaticCore()).launch(
                "scheduled", "slow", {}, launch_id="launch-once"
            )
            assert store.get_run(run.id).spec.run_id == run.id
            assert len(store.pending_commands()) == 1
            engine = TemporalRunEngine(client, StaticCore())
            dispatcher = CommandDispatcher(store, engine)
            original = store.acknowledge_command
            monkeypatch.setattr(
                store,
                "acknowledge_command",
                lambda _: (_ for _ in ()).throw(RuntimeError("lost ack")),
            )
            assert await dispatcher.dispatch_once() == {"delivered": 0, "failed": 1}
            monkeypatch.setattr(store, "acknowledge_command", original)
            monkeypatch.setattr(
                engine.core_artifacts,
                "verify",
                lambda _: (_ for _ in ()).throw(CoreArtifactError("removed after accepted start")),
            )
            assert await dispatcher.dispatch_once() == {"delivered": 1, "failed": 0}
            assert len(store.list_runs()) == 1
            handle = client.get_workflow_handle(run.id)
            history = await handle.fetch_history()
            assert (
                sum(
                    item.HasField("workflow_execution_started_event_attributes")
                    for item in history.events
                )
                == 1
            )
            with pytest.raises(AdmissionRejected) as conflict:
                await engine.start(
                    store.get_run(run.id).spec.model_copy(update={"parameters": {"changed": True}})
                )
            assert conflict.value.code == "engine_identity_conflict"
            store.request_cancel(run.id)
            assert await dispatcher.dispatch_once() == {"delivered": 1, "failed": 0}

            async def cancelled():
                return (await handle.describe()).status == WorkflowExecutionStatus.CANCELED

            await until(cancelled)

    asyncio.run(scenario())


@pytest.mark.parametrize("damage", ["missing", "corrupt"])
def test_core_rejection_is_atomic_before_engine_start(stores, tmp_path, damage):
    async def scenario():
        store, _, artifacts = stores
        core = CoreArtifactStore(tmp_path / "core", source_root=Path(__file__).parents[1])
        run = LaunchService(store, core).launch("scheduled", "slow", {}, launch_id="not-admitted")
        digest = store.get_run(run.id).spec.core_artifact
        bundle = core.verify(digest)
        manifest = bundle.path / "manifest.json"
        original = manifest.read_bytes()
        moved = bundle.path.with_name(bundle.path.name + "-unavailable")
        if damage == "missing":
            bundle.path.rename(moved)
        else:
            manifest.chmod(0o644)
            manifest.write_bytes(b"corrupt")
        try:
            async with await server(artifacts) as environment:
                dispatcher = CommandDispatcher(store, TemporalRunEngine(environment.client, core))
                assert await dispatcher.dispatch_once() == {"delivered": 1, "failed": 0}
                detail = store.get_run(run.id)
                assert (
                    detail.status == "failed" and detail.error_code == "core_artifact_unavailable"
                )
                assert store.pending_commands() == []
                with pytest.raises(RPCError) as absent:
                    await environment.client.get_workflow_handle(run.id).describe()
                assert absent.value.status == RPCStatusCode.NOT_FOUND
                if damage == "missing":
                    moved.rename(bundle.path)
                else:
                    manifest.write_bytes(original)
                with pytest.raises(AdmissionRejected):
                    await dispatcher.dispatch_start(run.id)
                assert store.list_runs()[0].id == run.id
        finally:
            if moved.exists():
                moved.rename(bundle.path)
            if manifest.read_bytes() != original:
                manifest.write_bytes(original)

    asyncio.run(scenario())


@pytest.mark.parametrize(
    "policy,expected_before_release,expected_after_release",
    [
        ("skip", 1, 1),
        ("buffer_one", 1, 2),
        ("allow", 3, 3),
    ],
)
def test_overlap_tracks_actual_workflow(
    stores, policy, expected_before_release, expected_after_release
):
    async def scenario():
        store, _, _ = stores
        async with stack(stores) as (client, service):
            earliest = datetime.now(UTC) - timedelta(seconds=1)
            record = await service.save(definition(overlap_policy=policy))
            await service.trigger(record.id, "first")

            async def first_started():
                return len(store.list_runs()) == 1

            await until(first_started)
            first = store.list_runs()[0]
            # The query status is still queued: only actual engine completion releases overlap.
            assert first.status == "queued"
            await service.trigger(record.id, "second")
            await service.trigger(record.id, "third")
            handle = client.get_schedule_handle(engine_schedule_id(record.id))

            async def observed():
                description = await handle.describe()
                if policy == "skip":
                    return description.info.num_actions_skipped_overlap >= 2
                if policy == "buffer_one":
                    return description.raw_description.info.buffer_size == 1
                return len(store.list_runs()) == expected_before_release

            await until(observed)
            assert len(store.list_runs()) == expected_before_release
            if policy != "allow":
                assert (await handle.describe()).info.running_actions
            await release(client, first.id)

            async def subsequent():
                return len(store.list_runs()) == expected_after_release

            try:
                await until(subsequent)
            except TimeoutError:
                pytest.fail(
                    f"Unexpected buffered lifecycle: {[run.id for run in store.list_runs()]} "
                    f"{(await handle.describe()).raw_description.info}"
                )
            for run in store.list_runs():
                if run.id != first.id:
                    await release(client, run.id)
            await asyncio.gather(
                *(client.get_workflow_handle(run.id).result() for run in store.list_runs())
            )

            async def all_finished():
                return not (await handle.describe()).info.running_actions

            await until(all_finished)
            runs = store.list_runs()
            assert len(runs) == expected_after_release
            assert len({run.origin.trigger_id for run in runs}) == len(runs)
            assert all(
                run.origin.schedule_id == record.id and run.origin.scheduled_at for run in runs
            )
            assert all(earliest <= run.origin.scheduled_at <= datetime.now(UTC) for run in runs)
            assert len(stores[1].list_fires(record.id)) == len(runs)
            await service.delete(record.id)

    asyncio.run(scenario())


def test_configuration_failure_and_trigger_response_loss(stores):
    async def scenario():
        store, schedule_store, _ = stores
        async with stack(stores) as (client, service):
            invalid = definition().model_copy(update={"cron": "invalid cron"})
            with pytest.raises(ApplicationError) as rejected:
                await service.save(invalid, "bad")
            assert rejected.value.code == "schedule_invalid"
            assert schedule_store.get("bad").sync_status == "failed"
            with pytest.raises(ApplicationError) as refused:
                await service.trigger("bad", "rejected-while-invalid")
            assert refused.value.code == "schedule_invalid"
            assert schedule_store.pending_triggers() == []
            record = await service.save(definition(), "bad")
            assert record.sync_status == "synced"
            assert (await service.reconcile())["synchronized"] == 0

            def lost_ack(*_):
                raise RuntimeError("interrupt after engine accepted trigger")

            event.listen(ScheduleTriggerRow, "before_update", lost_ack)
            try:
                with pytest.raises(RuntimeError):
                    await service.trigger(record.id, "stable-trigger")
            finally:
                event.remove(ScheduleTriggerRow, "before_update", lost_ack)
            assert schedule_store.pending_triggers()[0].trigger_id == "stable-trigger"
            # A later edit cannot turn an already dispatched trigger into a
            # definite rejection and invite a second command from the browser.
            with pytest.raises(ApplicationError, match="engine rejected"):
                await service.save(invalid, record.id)
            with pytest.raises(ApplicationError) as pending:
                await service.trigger(record.id, "stable-trigger")
            assert pending.value.code == "schedule_pending" and pending.value.status == 503
            await service.save(definition(), record.id)
            receipt = await service.trigger(record.id, "stable-trigger")
            assert receipt.status == "accepted"
            assert (await service.trigger(record.id, "stable-trigger")) == receipt

            async def fired():
                return len(store.list_runs()) == 1

            await until(fired)
            info = (await client.get_schedule_handle(engine_schedule_id(record.id)).describe()).info
            assert info.num_actions == 1
            assert info.num_actions_skipped_overlap == 0
            await release(client, store.list_runs()[0].id)

    asyncio.run(scenario())


def test_recorded_trigger_rpc_rejection_keeps_the_same_pending_identity(stores, monkeypatch):
    async def scenario():
        store, schedules, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(definition())

            async def reject(*args, **kwargs):
                raise RPCError("rejected", RPCStatusCode.INVALID_ARGUMENT, b"")

            with monkeypatch.context() as patch:
                patch.setattr(client.workflow_service, "patch_schedule", reject)
                with pytest.raises(ApplicationError) as pending:
                    await service.trigger(record.id, "same")
                assert pending.value.status == 503 and pending.value.code == "schedule_pending"
                assert [row.trigger_id for row in schedules.pending_triggers()] == ["same"]
            await service.reconcile()
            receipt = await service.trigger(record.id, "same")
            assert receipt.status == "accepted" and not schedules.pending_triggers()

            async def started():
                return len(store.list_runs()) == 1

            await until(started)
            info = await client.get_schedule_handle(engine_schedule_id(record.id)).describe()
            assert info.info.num_actions == 1
            await release(client, store.list_runs()[0].id)

    asyncio.run(scenario())


def test_accepted_fire_retains_later_launch_failure(stores):
    async def scenario():
        store, schedules, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(definition())
            store.set_plugin_enabled("example/schedule", False)
            await service.trigger(record.id, "disabled-plugin")

            async def failed():
                fires = schedules.list_fires(record.id)
                return bool(fires) and fires[0].status == "launch_failed"

            await until(failed)
            fire = schedules.list_fires(record.id)[0]
            assert fire.error_code == "tool_unavailable" and fire.run_id is None
            assert fire.scheduled_at.year >= datetime.now(UTC).year
            assert store.list_runs() == []
            handle = client.get_schedule_handle(engine_schedule_id(record.id))

            async def closed():
                return not (await handle.describe()).info.running_actions

            await until(closed)
            store.set_plugin_enabled("example/schedule", True)
            broken = store.get_package("scheduled")["definition"]
            broken["workflows"]["slow"]["nodes"]["run"]["inputMapping"] = {
                "ref": "nodes.missing.output"
            }
            store.save_package(
                "scheduled", "invalid after schedule save", broken, {}, "invalid-revision"
            )
            await service.trigger(record.id, "invalid-definition")

            async def invalid_recorded():
                fires = schedules.list_fires(record.id)
                return len(fires) == 2 and all(f.status == "launch_failed" for f in fires)

            await until(invalid_recorded)
            fires = schedules.list_fires(record.id)
            assert {fire.error_code for fire in fires} == {
                "tool_unavailable",
                "schedule_definition_invalid",
            }
            assert store.list_runs() == []
            assert all(fire.engine_run_id and fire.engine_workflow_id for fire in fires)

    asyncio.run(scenario())


def test_ended_fire_wait_attempt_never_stops_its_run(stores):
    async def scenario():
        store, schedules, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(definition())
            launches = LaunchService(store, StaticCore())
            activities = TemporalScheduleActivities(
                launches, store, TemporalRunEngine(client, StaticCore()), schedules
            )
            now = datetime.now(UTC)
            run_id = launches.launch(
                "scheduled",
                "slow",
                {},
                launch_id="schedule-fire:interrupted",
                origin=LaunchOrigin(
                    kind="schedule",
                    schedule_id=record.id,
                    trigger_id="interrupted",
                    scheduled_at=now,
                ),
            ).id
            schedules.fires.record(
                ScheduleFireRecord(
                    trigger_id="interrupted",
                    schedule_id=record.id,
                    scheduled_at=now,
                    engine_workflow_id="fire-interrupted",
                    engine_run_id="engine-interrupted",
                    status="pending",
                    updated_at=now,
                )
            )
            schedules.fires.launched("interrupted", run_id)
            # Lease loss, pause, reset, heartbeat errors, worker shutdown and even the fire's
            # own cancel end only this attempt; the fire workflow decides about the Run.
            for details, worker_shutdown in [
                (ActivityCancellationDetails(not_found=True), False),
                (ActivityCancellationDetails(timed_out=True), False),
                (ActivityCancellationDetails(paused=True), False),
                (ActivityCancellationDetails(reset=True), False),
                (None, False),
                (ActivityCancellationDetails(worker_shutdown=True), True),
                (ActivityCancellationDetails(cancel_requested=True), False),
            ]:
                environment, waiting = ActivityEnvironment(), asyncio.Event()
                environment.on_heartbeat = lambda *_, waiting=waiting: waiting.set()
                attempt = asyncio.create_task(environment.run(activities.wait_run, run_id))
                await asyncio.wait_for(waiting.wait(), 15)
                if worker_shutdown:
                    environment.worker_shutdown()
                environment.cancel(cancellation_details=details)
                with pytest.raises(asyncio.CancelledError):
                    await asyncio.wait_for(attempt, 15)
                description = await client.get_workflow_handle(run_id).describe()
                assert description.status == WorkflowExecutionStatus.RUNNING
                assert store.get_run(run_id).cancel_requested_at is None
                assert schedules.list_fires(record.id)[0].status == "launched"
            await release(client, run_id)
            await asyncio.wait_for(ActivityEnvironment().run(activities.wait_run, run_id), 15)
            assert schedules.list_fires(record.id)[0].status == "succeeded"

    asyncio.run(scenario())


@pytest.mark.parametrize("wait", ["running", "paused"])
def test_cancelled_fire_requests_its_run_cancel_whether_or_not_it_is_waiting(stores, wait):
    from temporalio.api.common.v1 import WorkflowExecution
    from temporalio.api.enums.v1 import PendingActivityState
    from temporalio.api.workflowservice.v1 import PauseActivityRequest
    from temporalio.client import WorkflowFailureError

    async def scenario():
        store, schedules, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(definition())
            handle = await client.start_workflow(
                "ScheduleFireWorkflow",
                {
                    "scheduleId": record.id,
                    "definition": definition().model_dump(mode="json", by_alias=True),
                },
                id="cancelled-fire-" + wait,
                task_queue=task_queue(CORE),
            )

            async def wait_activity(state):
                pending = (await handle.describe()).raw_description.pending_activities
                return any(
                    item.activity_type.name == "wait_scheduled_run" and item.state == state
                    for item in pending
                )

            await until(lambda: wait_activity(PendingActivityState.PENDING_ACTIVITY_STATE_STARTED))
            run_id = schedules.list_fires(record.id)[0].run_id
            if wait == "paused":
                # An operator pause leaves no running attempt to observe the fire's cancel.
                await client.workflow_service.pause_activity(
                    PauseActivityRequest(
                        namespace=client.namespace,
                        execution=WorkflowExecution(workflow_id=handle.id),
                        identity="test",
                        id="2",
                        reason="test",
                    )
                )
                await until(
                    lambda: wait_activity(PendingActivityState.PENDING_ACTIVITY_STATE_PAUSED), 30
                )
            await handle.cancel()
            with pytest.raises(WorkflowFailureError):
                await asyncio.wait_for(handle.result(), 60)
            assert (await handle.describe()).status == WorkflowExecutionStatus.CANCELED
            run = await client.get_workflow_handle(run_id).describe()
            assert run.status == WorkflowExecutionStatus.CANCELED
            assert store.get_run(run_id).cancel_requested_at is not None
            assert schedules.list_fires(record.id)[0].status == "cancelled"
            assert store.pending_commands() == []

    asyncio.run(scenario())


@pytest.mark.parametrize("ending", ["failed", "silent"])
def test_cancelled_fire_stops_its_run_whatever_ends_the_wait_in_flight(stores, ending):
    from temporalio import activity
    from temporalio.client import WorkflowFailureError
    from temporalio.exceptions import ApplicationError as TemporalApplicationError

    async def scenario():
        store, schedules, artifacts = stores
        async with await server(artifacts) as environment:
            client = environment.client
            engine = TemporalRunEngine(client, StaticCore())
            activities = TemporalScheduleActivities(
                LaunchService(store, StaticCore()), store, engine, schedules
            )
            delivered = asyncio.Event()

            @activity.defn(name="wait_scheduled_run")
            async def wait_in_flight(run_id: str) -> None:
                await CommandDispatcher(store, engine).dispatch_start(run_id)
                delivered.set()
                if ending == "silent":
                    # A worker cut off from the engine: no heartbeat, so no cancel, arrives.
                    await asyncio.Event().wait()
                try:
                    while True:
                        activity.heartbeat()
                        await asyncio.sleep(0.2)
                except asyncio.CancelledError:
                    # A storage or engine error ends the attempt instead of the cancel.
                    raise TemporalApplicationError(
                        "unavailable", type="scheduled_run_unavailable"
                    ) from None

            async with Worker(
                client,
                task_queue=task_queue(CORE),
                workflows=[ControlledRun, ScheduleFireWorkflow],
                activities=[activities.launch_fire, wait_in_flight, activities.cancel_run],
                workflow_runner=UnsandboxedWorkflowRunner(),
            ):
                service = TemporalScheduleService(client, schedules, task_queue(CORE))
                record = await service.save(definition())
                handle = await client.start_workflow(
                    "ScheduleFireWorkflow",
                    {
                        "scheduleId": record.id,
                        "definition": definition().model_dump(mode="json", by_alias=True),
                    },
                    id="interrupted-wait-" + ending,
                    task_queue=task_queue(CORE),
                )
                await asyncio.wait_for(delivered.wait(), 30)
                run_id = schedules.list_fires(record.id)[0].run_id
                await handle.cancel()
                with pytest.raises(WorkflowFailureError):
                    await asyncio.wait_for(handle.result(), 60)
                assert (await handle.describe()).status == WorkflowExecutionStatus.CANCELED
                run = await client.get_workflow_handle(run_id).describe()
                assert run.status == WorkflowExecutionStatus.CANCELED
                assert store.get_run(run_id).cancel_requested_at is not None
                assert schedules.list_fires(record.id)[0].status == "cancelled"

    asyncio.run(scenario())


def test_fire_cancelled_while_launching_stops_the_run_it_launched(stores):
    from temporalio.api.enums.v1 import EventType
    from temporalio.client import WorkflowFailureError

    async def scenario():
        store, schedules, artifacts = stores
        launches = LaunchService(store, StaticCore())
        launch = launches.launch
        entered, proceed = threading.Event(), threading.Event()

        def slow_launch(*args, **kwargs):
            # The attempt keeps validating and storing after the fire's cancel arrives.
            entered.set()
            assert proceed.wait(30)
            return launch(*args, **kwargs)

        launches.launch = slow_launch
        async with await server(artifacts) as environment:
            client = environment.client
            activities = TemporalScheduleActivities(
                launches, store, TemporalRunEngine(client, StaticCore()), schedules
            )
            async with Worker(
                client,
                task_queue=task_queue(CORE),
                workflows=[ControlledRun, ScheduleFireWorkflow],
                activities=[activities.launch_fire, activities.wait_run, activities.cancel_run],
                workflow_runner=UnsandboxedWorkflowRunner(),
            ):
                service = TemporalScheduleService(client, schedules, task_queue(CORE))
                record = await service.save(definition())
                handle = await client.start_workflow(
                    "ScheduleFireWorkflow",
                    {
                        "scheduleId": record.id,
                        "definition": definition().model_dump(mode="json", by_alias=True),
                    },
                    id="cancelled-launch",
                    task_queue=task_queue(CORE),
                )
                assert await asyncio.to_thread(entered.wait, 30)
                await handle.cancel()

                async def events():
                    return [event async for event in handle.fetch_history_events()]

                async def cancel_reached_launch():
                    return any(
                        event.event_type == EventType.EVENT_TYPE_ACTIVITY_TASK_CANCEL_REQUESTED
                        for event in await events()
                    )

                await until(cancel_reached_launch)
                await asyncio.sleep(1)
                # The fire still waits for the launch attempt instead of cleaning up early.
                assert (await handle.describe()).status == WorkflowExecutionStatus.RUNNING
                assert not any(
                    event.activity_task_scheduled_event_attributes.activity_type.name
                    == "cancel_scheduled_run"
                    for event in await events()
                )
                proceed.set()
                with pytest.raises(WorkflowFailureError):
                    await asyncio.wait_for(handle.result(), 60)
                assert (await handle.describe()).status == WorkflowExecutionStatus.CANCELED

                async def launched():
                    return bool(store.list_runs())

                await until(launched)
                (run,) = store.list_runs()
                assert store.get_run(run.id).cancel_requested_at is not None
                engine_run = await client.get_workflow_handle(run.id).describe()
                assert engine_run.status == WorkflowExecutionStatus.CANCELED
                fire = schedules.list_fires(record.id)[0]
                assert (fire.run_id, fire.status) == (run.id, "cancelled")
                assert store.pending_commands() == []

    asyncio.run(scenario())


def fire_identity(schedule_id, trigger_id, scheduled_at):
    return {
        "triggerId": trigger_id,
        "scheduleId": schedule_id,
        "scheduledAt": scheduled_at.isoformat(),
        "engineWorkflowId": "fire-" + trigger_id,
        "engineRunId": "engine-" + trigger_id,
    }


@pytest.mark.parametrize(
    "operation,outcome",
    [
        ("wait", "succeeded"),
        ("cleanup", "succeeded"),
        ("projection", "succeeded"),
        ("wait", "terminated"),
        ("wait", "unprojected"),
        ("cleanup", "unprojected"),
        ("projection", "unprojected"),
    ],
)
def test_fire_finishes_without_restarting_when_engine_history_is_removed(
    stores, operation, outcome
):
    async def scenario():
        store, schedules, _ = stores
        async with short_retention_stack(stores) as (client, service):
            configured = definition()
            record = await service.save(configured)
            launches = LaunchService(store, StaticCore())
            engine = TemporalRunEngine(client, StaticCore())
            activities = TemporalScheduleActivities(launches, store, engine, schedules)
            fire = fire_identity(record.id, "expired-run", datetime.now(UTC))
            launch = await ActivityEnvironment().run(
                activities.launch_fire,
                {**fire, "definition": configured.model_dump(mode="json", by_alias=True)},
            )
            run_id = launch["runId"]
            if operation == "wait" and outcome == "succeeded":
                # Another dispatcher holds the start command; NOT_FOUND here is not terminal.
                with store.command_delivery("start:" + run_id) as pending:
                    assert pending
                    with pytest.raises(TemporalApplicationError) as waiting:
                        await ActivityEnvironment().run(activities.wait_run, run_id)
                    assert not waiting.value.non_retryable
                assert schedules.list_fires(record.id)[0].status == "launched"

            if outcome == "succeeded":
                # The engine accepted the start, but the dispatcher did not acknowledge it.
                await engine.start(store.get_run(run_id).spec)
            else:
                await CommandDispatcher(store, engine).dispatch_start(run_id)
            handle = client.get_workflow_handle(run_id)
            if outcome == "succeeded":
                # The controlled fixture omits the real workflow's final projection.
                store.project_run(run_id, "succeeded")
                if operation == "projection":
                    # The Run still counts for overlap until Temporal has actually closed it.
                    assert await service.project_fires() == {
                        "examined": 1,
                        "projected": 0,
                        "unavailable": 0,
                    }
                await release(client, run_id)
                assert await handle.result() == {"status": "succeeded"}
                error = None
            else:
                await handle.terminate("test history retention")
                with pytest.raises(WorkflowFailureError):
                    await handle.result()
                if outcome == "terminated":
                    error = "engine_execution_terminated"
                    store.project_run(run_id, "failed", error_code=error)
                else:
                    error = "engine_history_unavailable"

            async def no_history():
                try:
                    await handle.result()
                except WorkflowFailureError:
                    return False
                except RPCError as exc:
                    assert exc.status == RPCStatusCode.NOT_FOUND
                    return True
                return False

            await until(no_history)
            assert schedules.list_fires(record.id)[0].status == "launched"
            if operation == "wait":
                attempt = ActivityEnvironment().run(activities.wait_run, run_id)
                if error is None:
                    await asyncio.wait_for(attempt, 15)
                else:
                    with pytest.raises(TemporalApplicationError) as waiting:
                        await asyncio.wait_for(attempt, 15)
                    assert waiting.value.non_retryable
                    assert waiting.value.type == (
                        "scheduled_run_failed" if outcome == "terminated" else error
                    )
            elif operation == "cleanup":
                await asyncio.wait_for(ActivityEnvironment().run(activities.cancel_run, fire), 15)
            else:
                assert await service.project_fires() == {
                    "examined": 1,
                    "projected": 1,
                    "unavailable": 0,
                }

            (finished,) = schedules.list_fires(record.id)
            assert (finished.run_id, finished.status, finished.error_code) == (
                run_id,
                "succeeded" if error is None else "failed",
                error,
            )
            (run,) = store.list_runs()
            assert run.id == run_id
            if outcome == "unprojected":
                assert run.status == "queued" and run.finished_at is None
            # A missing start acknowledgment cannot recreate the expired execution.
            assert await CommandDispatcher(store, engine).dispatch_once() == {
                "delivered": int(outcome == "succeeded" and operation == "projection"),
                "failed": 0,
            }
            assert await asyncio.wait_for(no_history(), 15)
            assert store.pending_commands() == []

    asyncio.run(scenario())


def test_fire_cleanup_ends_without_an_engine_run_to_stop(stores):
    store, schedules, _ = stores
    record = schedules.save(definition(), "cleanup-schedule")
    launches = LaunchService(store, StaticCore())
    # The engine is never reached: nothing was launched, or the start was rejected.
    activities = TemporalScheduleActivities(launches, store, None, schedules)
    now = datetime.now(UTC)
    fires = {
        trigger_id: fire_identity(record.id, trigger_id, now)
        for trigger_id in ("unrecorded", "never-launched", "rejected")
    }
    for trigger_id in ("never-launched", "rejected"):
        activities._record(fires[trigger_id])
    run_id = launches.launch(
        "scheduled",
        "slow",
        {},
        launch_id="schedule-fire:rejected",
        origin=LaunchOrigin(
            kind="schedule", schedule_id=record.id, trigger_id="rejected", scheduled_at=now
        ),
    ).id
    store.reject_run_admission("start:" + run_id, "core_artifact_unavailable")

    async def scenario():
        for fire in fires.values():
            await asyncio.wait_for(ActivityEnvironment().run(activities.cancel_run, fire), 15)

    asyncio.run(scenario())
    recorded = {fire.trigger_id: fire for fire in schedules.list_fires(record.id)}
    for trigger_id in ("unrecorded", "never-launched"):
        fire = recorded[trigger_id]
        assert (fire.status, fire.error_code, fire.run_id) == (
            "launch_failed",
            "schedule_launch_cancelled",
            None,
        )
    assert (recorded["rejected"].run_id, recorded["rejected"].status) == (run_id, "failed")
    assert recorded["rejected"].error_code == "core_artifact_unavailable"
    assert store.get_run(run_id).status == "failed"


@pytest.mark.parametrize("stall", ["recording", "launching"])
def test_launch_attempt_outliving_its_cancelled_fire_leaves_no_run_running(stores, stall):
    from temporalio.exceptions import ApplicationError as TemporalApplicationError

    store, schedules, _ = stores
    configured = definition()
    record = schedules.save(configured, "late-launch-schedule")
    launches = LaunchService(store, StaticCore())
    entered, proceed = threading.Event(), threading.Event()

    def stalled(call):
        calls = []

        def wrapper(*args, **kwargs):
            calls.append(args)
            if len(calls) == 1:
                # A stalled database call keeps the attempt running past its activity timeout.
                entered.set()
                assert proceed.wait(30)
            return call(*args, **kwargs)

        return wrapper

    if stall == "recording":
        schedules.requested_time = stalled(schedules.requested_time)
    else:
        launches.launch = stalled(launches.launch)
    activities = TemporalScheduleActivities(launches, store, None, schedules)
    fire = fire_identity(record.id, "late", datetime.now(UTC))

    async def scenario():
        attempt = asyncio.create_task(
            ActivityEnvironment().run(
                activities.launch_fire,
                {**fire, "definition": configured.model_dump(mode="json", by_alias=True)},
            )
        )
        assert await asyncio.to_thread(entered.wait, 30)
        # Temporal already gave up on the attempt; the cancelled fire cleans up and closes.
        await asyncio.wait_for(ActivityEnvironment().run(activities.cancel_run, fire), 15)
        proceed.set()
        with pytest.raises(TemporalApplicationError):
            await asyncio.wait_for(attempt, 15)

    asyncio.run(scenario())
    (closed,) = schedules.list_fires(record.id)
    assert (closed.status, closed.error_code, closed.run_id) == (
        "launch_failed",
        "schedule_launch_cancelled",
        None,
    )
    if stall == "recording":
        # The attempt found its fire ended before it launched anything.
        assert store.list_runs() == []
    else:
        # The Run committed meanwhile is stopped: the dispatcher starts and then cancels it.
        (run,) = store.list_runs()
        assert store.get_run(run.id).cancel_requested_at is not None
        assert {command.id for command in store.pending_commands()} == {
            "start:" + run.id,
            "cancel:" + run.id,
        }


def test_repeated_fire_cleanup_stops_a_late_run_and_ends(stores):
    store, schedules, _ = stores
    record = schedules.save(definition(), "repeated-cleanup-schedule")
    launches = LaunchService(store, StaticCore())
    activities = TemporalScheduleActivities(launches, store, None, schedules)
    now = datetime.now(UTC)
    fire = fire_identity(record.id, "repeated", now)

    async def cleanup():
        await asyncio.wait_for(ActivityEnvironment().run(activities.cancel_run, fire), 15)

    asyncio.run(cleanup())
    # A late attempt committed its Run after the fire ended and stopped before cancelling it.
    run_id = launches.launch(
        "scheduled",
        "slow",
        {},
        launch_id="schedule-fire:repeated",
        origin=LaunchOrigin(
            kind="schedule", schedule_id=record.id, trigger_id="repeated", scheduled_at=now
        ),
    ).id
    # Temporal retries the cleanup whose first attempt timed out after it ended the fire.
    asyncio.run(cleanup())
    (closed,) = schedules.list_fires(record.id)
    assert (closed.status, closed.error_code, closed.run_id) == (
        "launch_failed",
        "schedule_launch_cancelled",
        None,
    )
    assert store.get_run(run_id).cancel_requested_at is not None


@pytest.mark.parametrize("policy", ["skip", "buffer_one"])
def test_calendar_tick_does_not_outlive_overlap_tracking(stores, policy):
    async def scenario():
        store, _, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(
                definition(overlap_policy=policy).model_copy(update={"cron": "* * * * * * *"})
            )
            handle = client.get_schedule_handle(engine_schedule_id(record.id))

            async def later_tick():
                info = (await handle.describe()).raw_description.info
                return info.overlap_skipped > 0 if policy == "skip" else info.buffer_size > 0

            await until(later_tick)
            assert len(store.list_runs()) == 1
            first = store.list_runs()[0]
            if policy == "skip":
                await service.delete(record.id)
            await release(client, first.id)
            if policy == "buffer_one":

                async def buffered_started():
                    return len(store.list_runs()) == 2

                await until(buffered_started)
                await service.delete(record.id)
                for run in store.list_runs():
                    if run.id != first.id:
                        await release(client, run.id)
            await asyncio.gather(
                *(client.get_workflow_handle(run.id).result() for run in store.list_runs())
            )
            assert all(run.origin.scheduled_at.year >= 1970 for run in store.list_runs())

    asyncio.run(scenario())


def test_manual_identity_range_cannot_be_selected_by_backfill(stores):
    async def scenario():
        store, _, _ = stores
        async with stack(stores) as (client, service):
            record = await service.save(
                definition(overlap_policy="allow").model_copy(
                    update={"cron": "* * * * * * *", "paused": True}
                )
            )
            await service.trigger(record.id, "manual-identity")

            async def accepted():
                return len(store.list_runs()) == 1

            await until(accepted)
            handle = client.get_schedule_handle(engine_schedule_id(record.id))
            await handle.backfill(
                ScheduleBackfill(
                    start_at=datetime(1899, 12, 31, 23, 59, 55, tzinfo=UTC),
                    end_at=datetime(1900, 1, 1, tzinfo=UTC),
                    overlap=ScheduleOverlapPolicy.ALLOW_ALL,
                )
            )
            assert (await handle.describe()).info.num_actions == 1
            assert store.list_runs()[0].origin.scheduled_at.year == datetime.now(UTC).year
            await release(client, store.list_runs()[0].id)

    asyncio.run(scenario())


def test_unfinished_fire_consumes_engine_timeout_without_creating_run(stores):
    async def scenario():
        store, schedules, artifacts = stores
        async with await server(artifacts) as environment:
            service = TemporalScheduleService(environment.client, schedules, task_queue(CORE))
            record = await service.save(definition())
            handle = await environment.client.start_workflow(
                "ScheduleFireWorkflow",
                {},
                id="accepted-fire-before-launch",
                task_queue="deliberately-unavailable-worker",
                execution_timeout=timedelta(milliseconds=150),
            )
            assert handle.first_execution_run_id is not None
            now = datetime.now(UTC)
            schedules.fires.record(
                ScheduleFireRecord(
                    trigger_id="pending-fire",
                    schedule_id=record.id,
                    scheduled_at=now,
                    engine_workflow_id=handle.id,
                    engine_run_id=handle.first_execution_run_id,
                    status="pending",
                    updated_at=now,
                )
            )

            async def timed_out():
                return (await handle.describe()).status == WorkflowExecutionStatus.TIMED_OUT

            await until(timed_out)
            assert await service.project_fires() == {
                "examined": 1,
                "projected": 1,
                "unavailable": 0,
            }
            fire = schedules.list_fires(record.id)[0]
            assert fire.status == "launch_failed" and fire.error_code == "schedule_launch_timed_out"
            assert fire.run_id is None and store.list_runs() == []
            assert await service.project_fires() == {
                "examined": 0,
                "projected": 0,
                "unavailable": 0,
            }

    asyncio.run(scenario())


def test_engine_time_zone_and_catchup_window_after_restart(stores, tmp_path):
    async def scenario():
        store, schedule_store, artifacts = stores
        filename = str(tmp_path / "temporal-catchup.sqlite")
        environment = await server(artifacts, dev_server_database_filename=filename)
        port = int(environment.client.service_client.config.target_host.rsplit(":", 1)[1])
        try:
            service = TemporalScheduleService(environment.client, schedule_store, task_queue(CORE))
            zone_record = await service.save(
                definition().model_copy(
                    update={"cron": "0 9 * * *", "time_zone": "Pacific/Auckland"}
                )
            )
            description = await environment.client.get_schedule_handle(
                engine_schedule_id(zone_record.id)
            ).describe()
            assert description.info.next_action_times
            assert all(
                instant.astimezone(ZoneInfo("Pacific/Auckland")).hour == 9
                for instant in description.info.next_action_times
            )
            periodic = definition().model_copy(
                update={
                    "cron": "* * * * * * *",
                    "paused": False,
                    "workflow_key": "fast",
                    "overlap_policy": "allow",
                    "catchup_window_seconds": 10,
                }
            )
            record = await service.save(periodic)
            async with worker(environment.client, store):

                async def fired():
                    return len(store.list_runs()) >= 1

                await until(fired)
            await environment.shutdown()
            await asyncio.sleep(13)
            environment = await server(artifacts, port=port, dev_server_database_filename=filename)
            service = TemporalScheduleService(environment.client, schedule_store, task_queue(CORE))
            async with worker(environment.client, store):
                handle = environment.client.get_schedule_handle(engine_schedule_id(record.id))

                async def missed():
                    return (await handle.describe()).info.num_actions_missed_catchup_window > 0

                await until(missed)
                assert (await handle.describe()).schedule.policy.catchup_window == timedelta(
                    seconds=10
                )
                await service.delete(record.id)
                await service.delete(zone_record.id)
        finally:
            await environment.shutdown()

    asyncio.run(scenario())


def test_calendar_preview_uses_temporal_without_launching(stores):
    from app.domain.schedules import ScheduleCalendar
    from app.infrastructure.schedule_preview import preview_calendar, preview_saved

    async def scenario():
        async with stack(stores) as (client, service):
            preview = await preview_calendar(
                service, ScheduleCalendar(cron="30 9 * * 1", time_zone="Europe/Helsinki")
            )
            assert preview.scope == "draft"
            assert len(preview.times) == 5
            for instant in preview.times:
                local = instant.astimezone(ZoneInfo("Europe/Helsinki"))
                assert (local.weekday(), local.hour, local.minute) == (0, 9, 30)
            assert stores[1].list() == []
            remaining = [item async for item in await client.list_schedules()]
            assert not [item for item in remaining if item.id.startswith("signaldeck-preview:")]
            record = await service.save(definition())
            applied = await preview_saved(service, record.id)
            assert applied.scope == "applied"
            assert applied.desired_revision == applied.synced_revision == record.revision
            assert applied.applied_note == f"SignalDeck revision {record.revision}"
            pending = service.store.save(
                definition().model_copy(update={"time_zone": "America/New_York"}), record.id
            )
            still_applied = await preview_saved(service, record.id)
            assert still_applied.desired_revision == pending.revision
            assert still_applied.synced_revision == record.revision
            assert still_applied.time_zone == "UTC"
            assert still_applied.applied_note == f"SignalDeck revision {record.revision}"
            await service.delete(record.id)

    asyncio.run(scenario())


def test_calendar_preview_dst_matches_installed_temporal(stores):
    from app.domain.schedules import ScheduleCalendar
    from app.infrastructure.schedule_preview import preview_calendar

    async def scenario():
        async with stack(stores) as (_, service):
            calendar = ScheduleCalendar(cron="30 3 * * *", time_zone="Europe/Helsinki")
            spring = await preview_calendar(
                service, calendar, start_at=datetime(2030, 3, 30, tzinfo=UTC)
            )
            autumn = await preview_calendar(
                service, calendar, start_at=datetime(2030, 10, 26, tzinfo=UTC)
            )
            assert spring.times[:2] == [
                datetime(2030, 3, 30, 1, 30, tzinfo=UTC),
                datetime(2030, 4, 1, 0, 30, tzinfo=UTC),
            ]
            # The installed server skips the missing spring time and chooses the
            # second instance of Helsinki's repeated autumn wall-clock time once.
            assert autumn.times[:3] == [
                datetime(2030, 10, 26, 0, 30, tzinfo=UTC),
                datetime(2030, 10, 27, 1, 30, tzinfo=UTC),
                datetime(2030, 10, 28, 1, 30, tzinfo=UTC),
            ]

    asyncio.run(scenario())


def test_creation_identity_survives_failed_sync_without_duplicate_schedule(stores, monkeypatch):
    async def scenario():
        async with stack(stores) as (_, service):
            actual_apply = service._apply

            async def unavailable(_):
                raise ApplicationError("schedule_sync_failed", "Unavailable", status=503)

            monkeypatch.setattr(service, "_apply", unavailable)
            with pytest.raises(ApplicationError):
                await service.save(definition(), "stable-creation", create_only=True)
            pending = service.store.get("stable-creation")
            assert pending.sync_status == "failed"
            monkeypatch.setattr(service, "_apply", actual_apply)
            saved = await service.save(definition(), "stable-creation", create_only=True)
            assert saved.revision == 1
            assert saved.sync_status == "synced"
            assert len(service.store.list()) == 1
            with pytest.raises(ApplicationError, match="different settings"):
                await service.save(
                    definition().model_copy(update={"name": "Changed"}),
                    "stable-creation",
                    create_only=True,
                )
            await service.delete(saved.id)

    asyncio.run(scenario())


def test_schedule_follows_core_upgrade_while_started_fires_keep_their_core(stores, monkeypatch):
    async def scenario():
        store, schedule_store, artifacts = stores
        upgraded = "sha256:" + "e" * 64
        async with await server(artifacts) as environment:
            client = environment.client
            previous = TemporalScheduleService(client, schedule_store, task_queue(CORE))
            current = TemporalScheduleService(client, schedule_store, task_queue(upgraded))
            async with worker(client, store), worker(client, store, upgraded):
                record = await previous.save(definition(overlap_policy="allow"))
                removed = await previous.save(definition())
                await previous.delete(removed.id)
                assert await previous.reconcile() == {"synchronized": 0, "failed": 0}
                await previous.trigger(record.id, "before-upgrade")

                async def first_started():
                    return len(store.list_runs()) == 1

                await until(first_started)
                started = store.list_runs()[0].id
                actual_apply = current._apply

                async def unavailable(_):
                    raise ApplicationError("schedule_sync_failed", "Unavailable", status=503)

                # Moving to the upgraded Core is not a user-visible configuration failure;
                # the dispatcher retries it while fires continue on the previous Core.
                monkeypatch.setattr(current, "_apply", unavailable)
                assert await current.reconcile() == {"synchronized": 0, "failed": 1}
                assert schedule_store.get(record.id).sync_status == "synced"
                monkeypatch.setattr(current, "_apply", actual_apply)
                assert await current.reconcile() == {"synchronized": 1, "failed": 0}
                assert await current.reconcile() == {"synchronized": 0, "failed": 0}
                handle = client.get_schedule_handle(engine_schedule_id(record.id))
                description = await handle.describe()
                assert description.schedule.action.task_queue == task_queue(upgraded)
                assert description.schedule.state.note == "SignalDeck revision 1"
                moved = schedule_store.get(record.id)
                assert (moved.revision, moved.synced_revision) == (1, 1)
                assert moved.sync_status == "synced"
                assert schedule_store.get(removed.id).sync_status == "deleted"

                await current.trigger(record.id, "after-upgrade")

                async def second_started():
                    return len(store.list_runs()) == 2

                await until(second_started)
                later = next(run.id for run in store.list_runs() if run.id != started)
                fires = {fire.trigger_id: fire for fire in schedule_store.list_fires(record.id)}
                results = []
                for run_id, core in ((started, CORE), (later, upgraded)):
                    run = store.get_run(run_id)
                    assert run.spec.core_artifact == core
                    fire = fires[run.origin.trigger_id]
                    execution = client.get_workflow_handle(
                        fire.engine_workflow_id, run_id=fire.engine_run_id
                    )
                    assert (await execution.describe()).task_queue == task_queue(core)
                    await release(client, run_id)
                    results.append(execution.result())
                # The fire that started before the move still completes on the previous Core.
                finished = await asyncio.gather(*results)
                assert [result["runId"] for result in finished] == [started, later]

                # Schedules synchronized before targets were recorded move once as well.
                with schedule_store.session_factory() as session, session.begin():
                    session.execute(delete(ScheduleTargetRow))
                assert await current.reconcile() == {"synchronized": 1, "failed": 0}
                assert await current.reconcile() == {"synchronized": 0, "failed": 0}
                await current.delete(record.id)

    asyncio.run(scenario())


def test_pending_trigger_confirms_on_the_current_core_after_an_upgrade(stores, monkeypatch):
    async def scenario():
        store, schedules, artifacts = stores
        upgraded = "sha256:" + "e" * 64
        async with await server(artifacts) as environment:
            client = environment.client
            previous = TemporalScheduleService(client, schedules, task_queue(CORE))
            current = TemporalScheduleService(client, schedules, task_queue(upgraded))
            async with worker(client, store), worker(client, store, upgraded):
                record = await previous.save(definition())
                pending = schedules.request_trigger(record.id, "pending-at-upgrade")
                assert pending.status == "pending"

                async def unavailable(_):
                    raise ApplicationError("schedule_sync_failed", "Unavailable", status=503)

                with monkeypatch.context() as patch:
                    patch.setattr(current, "_apply", unavailable)
                    with pytest.raises(ApplicationError, match="Unavailable"):
                        await current.trigger(record.id, pending.trigger_id)
                    await current.reconcile()
                    assert schedules.pending_triggers()[0].trigger_id == pending.trigger_id
                    assert not store.list_runs()

                confirmed = await current.trigger(record.id, pending.trigger_id)
                assert confirmed.status == "accepted"
                assert await current.trigger(record.id, pending.trigger_id) == confirmed

                async def started():
                    return len(store.list_runs()) == 1

                await until(started)
                run = store.get_run(store.list_runs()[0].id)
                assert run.spec.core_artifact == upgraded
                await release(client, run.id)

    asyncio.run(scenario())


def test_fire_launch_keeps_worker_event_loop_responsive(stores, monkeypatch):
    store, schedules, _ = stores
    configured = definition()
    saved = schedules.save(configured, "responsive-schedule")
    launches = LaunchService(store, StaticCore())
    activities = TemporalScheduleActivities(launches, store, None, schedules)
    launch = launches.launch

    def slow_launch(*args, **kwargs):
        # Release validation and Core verification can take seconds on a busy host.
        time.sleep(1)
        return launch(*args, **kwargs)

    monkeypatch.setattr(launches, "launch", slow_launch)

    async def scenario():
        gaps, last = [], time.monotonic()

        async def ticker():
            nonlocal last
            while True:
                await asyncio.sleep(0.05)
                now = time.monotonic()
                gaps.append(now - last)
                last = now

        ticking = asyncio.create_task(ticker())
        try:
            launched = await ActivityEnvironment().run(
                activities.launch_fire,
                {
                    "scheduleId": saved.id,
                    "triggerId": "responsive-trigger",
                    "scheduledAt": datetime.now(UTC).isoformat(),
                    "engineWorkflowId": "responsive-fire",
                    "engineRunId": "responsive-engine-run",
                    "definition": configured.model_dump(mode="json", by_alias=True),
                },
            )
            gaps.append(time.monotonic() - last)
        finally:
            ticking.cancel()
        assert store.get_run(launched["runId"]) is not None
        # Other activities on the worker keep heartbeating while a fire launches.
        assert max(gaps) < 0.5

    asyncio.run(scenario())


def test_schedule_budget_options_survive_persistence_and_fire(stores):
    store, schedules, _ = stores
    configured = definition(execution_options={"agentBudgets": {"worker": {"maxToolCalls": 19}}})
    saved = schedules.save(configured, "budget-schedule")
    restored = schedules.get(saved.id)
    assert restored.execution_options == configured.execution_options
    activities = TemporalScheduleActivities(
        LaunchService(store, StaticCore()), store, None, schedules
    )
    launched = activities._launch_fire(
        {
            "scheduleId": saved.id,
            "triggerId": "budget-trigger",
            "scheduledAt": datetime.now(UTC).isoformat(),
            "engineWorkflowId": "budget-fire",
            "engineRunId": "budget-engine-run",
            "definition": configured.model_dump(mode="json", by_alias=True),
        }
    )
    run = store.get_run(launched["runId"])
    assert run.spec.effective_agent_budgets["worker"].max_tool_calls == 19
    assert run.spec.execution_options == configured.execution_options
