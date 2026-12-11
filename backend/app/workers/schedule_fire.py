"""Keep each engine Schedule action open for the entire launched Run lifecycle."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime, timedelta
from typing import Any

from temporalio import activity, workflow
from temporalio.client import WorkflowFailureError
from temporalio.common import RetryPolicy
from temporalio.exceptions import ActivityError
from temporalio.exceptions import ApplicationError as TemporalApplicationError
from temporalio.service import RPCError, RPCStatusCode

with workflow.unsafe.imports_passed_through():
    from pydantic import ValidationError

    from app.application.dispatch import AdmissionRejected, CommandDispatcher
    from app.application.launch import LaunchService
    from app.domain.budgets import ExecutionOptions
    from app.domain.execution import ApplicationError, LaunchOrigin
    from app.domain.schedules import ScheduleFireRecord
    from app.domain.schema_contract import DomainValidationError
    from app.domain.tool_contracts import canonical_digest
    from app.infrastructure.platform_store import PlatformStore
    from app.infrastructure.schedule_fires import RUN_HISTORY_UNAVAILABLE
    from app.infrastructure.schedule_store import ScheduleStore
    from app.infrastructure.temporal_dispatch import TemporalRunEngine
    from app.infrastructure.temporal_projection import (
        ENGINE_EXECUTION_FAILURE_CODES,
        TemporalExecutionObserver,
    )


@workflow.defn
class ScheduleFireWorkflow:
    @workflow.run
    async def run(self, command: dict[str, Any]) -> dict[str, str]:
        info = workflow.info()
        scheduled_times = info.search_attributes.get("TemporalScheduledStartTime", [])
        scheduled_at = scheduled_times[0] if scheduled_times else info.start_time
        assert isinstance(scheduled_at, datetime)
        # A logical fire survives a new wrapper execution after response loss or reset.
        # Manual identities occupy a ledger-owned range disjoint from calendar matches.
        trigger_id = canonical_digest(
            {"scheduleId": command["scheduleId"], "identityTime": scheduled_at.isoformat()}
        )
        fire = {
            "triggerId": trigger_id,
            "scheduleId": command["scheduleId"],
            "scheduledAt": scheduled_at.isoformat(),
            "engineWorkflowId": info.workflow_id,
            "engineRunId": info.first_execution_run_id,
        }
        retry = RetryPolicy(
            initial_interval=timedelta(seconds=1), maximum_interval=timedelta(seconds=10)
        )
        try:
            # A launch attempt cannot observe a cancel, so the fire waits for its outcome; a
            # Run it committed is then found by its launch identity and stopped below. An
            # attempt that outlives its timeout stops its own Run instead (_launch_fire).
            launch = await workflow.execute_activity(
                "launch_schedule_fire",
                {**command, **fire},
                start_to_close_timeout=timedelta(seconds=30),
                schedule_to_close_timeout=timedelta(minutes=5),
                retry_policy=retry,
                cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
            )
            if workflow.cancellation_reason() is not None:
                raise asyncio.CancelledError()
            deadline = datetime.fromisoformat(launch["deadline"].replace("Z", "+00:00"))
            remaining = max((deadline - workflow.now()).total_seconds(), 0)
            await workflow.execute_activity(
                "wait_scheduled_run",
                launch["runId"],
                start_to_close_timeout=timedelta(seconds=remaining + 120),
                heartbeat_timeout=timedelta(seconds=15),
                retry_policy=retry,
                cancellation_type=workflow.ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
            )
        except (asyncio.CancelledError, ActivityError):
            # A cancelled fire asks its activity in flight to stop, and Temporal then retries
            # it no more, so every outcome of that activity (cancelled, timed out with its
            # worker, failed) ends here. The fire no longer counts its Run for overlap, so it
            # stops the Run too.
            if workflow.cancellation_reason() is None:
                raise
            await workflow.execute_activity(
                "cancel_scheduled_run",
                fire,
                start_to_close_timeout=timedelta(minutes=5),
                heartbeat_timeout=timedelta(seconds=15),
                retry_policy=retry,
            )
            raise asyncio.CancelledError() from None
        return {"runId": launch["runId"], "triggerId": trigger_id}


class TemporalScheduleActivities:
    def __init__(
        self,
        launch_service: LaunchService,
        store: PlatformStore,
        engine: TemporalRunEngine,
        schedules: ScheduleStore,
    ) -> None:
        self.launch_service, self.store, self.engine = launch_service, store, engine
        self.schedules = schedules

    @activity.defn(name="launch_schedule_fire")
    async def launch_fire(self, command: dict[str, Any]) -> dict[str, str]:
        # Launch validation and storage block; other activities on this worker keep
        # heartbeating on the event loop meanwhile.
        try:
            return await asyncio.to_thread(self._launch_fire, command)
        except (ApplicationError, DomainValidationError, ValidationError) as exc:
            code = exc.code if isinstance(exc, ApplicationError) else "schedule_definition_invalid"
            try:
                await asyncio.to_thread(
                    self.schedules.fires.launch_failed, command["triggerId"], code
                )
            except Exception:
                raise TemporalApplicationError(
                    "Fire evidence storage is unavailable", type="schedule_evidence_unavailable"
                ) from None
            raise TemporalApplicationError(
                "Scheduled launch was rejected", type=code, non_retryable=True
            ) from None
        except Exception:
            raise TemporalApplicationError(
                "Schedule launch storage is unavailable", type="schedule_launch_unavailable"
            ) from None

    def _record(self, fire: dict[str, Any]) -> tuple[datetime, str]:
        """Record the fire under its identity; return its requested time and current status."""
        scheduled_at = datetime.fromisoformat(fire["scheduledAt"])
        requested_at = self.schedules.requested_time(fire["scheduleId"], scheduled_at)
        status = self.schedules.fires.record(
            ScheduleFireRecord(
                trigger_id=fire["triggerId"],
                schedule_id=fire["scheduleId"],
                scheduled_at=requested_at or scheduled_at,
                engine_workflow_id=fire["engineWorkflowId"],
                engine_run_id=fire["engineRunId"],
                status="pending",
                updated_at=datetime.now(UTC),
            )
        )
        return requested_at or scheduled_at, status

    def _launch_fire(self, command: dict[str, Any]) -> dict[str, str]:
        launch_id = "schedule-fire:" + command["triggerId"]
        scheduled_at, status = self._record(command)
        existing = self.store.get_run_by_launch_id(launch_id)
        if existing is None:
            if status == "launch_failed":
                # An attempt that outlived its timeout finds its cancelled fire already ended.
                raise ApplicationError(
                    "fire_result_conflict", "Fire already failed launch", status=409
                )
            definition = command["definition"]
            summary = self.launch_service.launch(
                definition["packageKey"],
                definition["workflowKey"],
                definition["parameters"],
                launch_id=launch_id,
                execution_options=ExecutionOptions.model_validate(
                    definition.get("executionOptions", {})
                ),
                origin=LaunchOrigin(
                    kind="schedule",
                    schedule_id=command["scheduleId"],
                    trigger_id=command["triggerId"],
                    scheduled_at=scheduled_at,
                ),
            )
            existing = self.store.get_run(summary.id)
        if existing is None:
            raise ApplicationError("run_not_found", "Run snapshot is unavailable", status=404)
        try:
            self.schedules.fires.launched(command["triggerId"], existing.id)
        except ApplicationError as exc:
            if exc.code == "fire_result_conflict":
                # This attempt outlived its timeout and the fire already ended without a Run;
                # nothing tracks the Run it just committed, so it must not keep running.
                self.store.request_cancel(existing.id)
            raise
        return {"runId": existing.id, "deadline": existing.spec.deadline.isoformat()}

    @activity.defn(name="wait_scheduled_run")
    async def wait_run(self, run_id: str) -> None:
        try:
            await self._wait_run(run_id)
        except (asyncio.CancelledError, TemporalApplicationError):
            raise
        except Exception:
            raise TemporalApplicationError(
                "Scheduled Run is temporarily unavailable", type="scheduled_run_unavailable"
            ) from None

    @activity.defn(name="cancel_scheduled_run")
    async def cancel_run(self, fire: dict[str, Any]) -> None:
        try:
            await self._cancel_run(fire)
        except (asyncio.CancelledError, TemporalApplicationError):
            raise
        except Exception:
            raise TemporalApplicationError(
                "Scheduled Run is temporarily unavailable", type="scheduled_run_unavailable"
            ) from None

    async def _cancel_run(self, fire: dict[str, Any]) -> None:
        trigger_id = fire["triggerId"]
        run_id = await asyncio.to_thread(self.schedules.fires.launched_run, trigger_id)
        if run_id is None:
            # A launch attempt that outlived its timeout may still record the fire and commit a
            # Run. Recording and ending the fire here first means that attempt finds it ended
            # and launches nothing, or stops the Run it committed meanwhile (_launch_fire).
            await asyncio.to_thread(self._record, fire)
            if await asyncio.to_thread(
                self.schedules.fires.project_launch_failure, trigger_id, "schedule_launch_cancelled"
            ):
                return
            run_id = await asyncio.to_thread(self.schedules.fires.launched_run, trigger_id)
            if run_id is None:
                # Its launch already failed and was recorded.
                return
        # The same durable request as an operator's cancel; retries repeat it harmlessly.
        await asyncio.to_thread(self.store.request_cancel, run_id)
        try:
            await asyncio.to_thread(self.schedules.fires.launched, trigger_id, run_id)
        except ApplicationError as exc:
            if exc.code != "fire_result_conflict":
                raise
            # The fire already ended without this late Run, so no fire outcome is left to
            # record; the dispatcher delivers the Run's start and its cancel.
            return
        dispatcher = CommandDispatcher(self.store, self.engine)
        try:
            # A Run whose start is still pending is started and then stopped like any other
            # queued Run; a rejected start leaves no engine execution to watch.
            await dispatcher.dispatch_start(run_id)
        except AdmissionRejected as exc:
            await asyncio.to_thread(self.schedules.fires.finished, run_id, "failed", exc.code)
            return
        try:
            await dispatcher.dispatch_cancel(run_id)
        except Exception:
            # The dispatcher keeps delivering the committed cancel command.
            pass
        await self._watch(run_id)

    async def _watch(self, run_id: str) -> str | None:
        """Record the fire's outcome and return any error that ends the wait."""
        start_admitted, _ = await asyncio.to_thread(self.schedules.fires.start_admission, run_id)

        async def heartbeat() -> None:
            while True:
                activity.heartbeat(run_id)
                await asyncio.sleep(3)

        heartbeat_task = asyncio.create_task(heartbeat())
        try:
            try:
                result = await self.engine.result(run_id)
            except WorkflowFailureError:
                await self._failed(run_id)
                return "scheduled_run_failed"
            await asyncio.to_thread(self._finished, run_id, result)
            return None
        except RPCError as exc:
            if exc.status != RPCStatusCode.NOT_FOUND:
                raise
            # A missing execution can also mean its start was not yet delivered.
            outcome = await asyncio.to_thread(
                self.schedules.fires.finish_without_history, run_id, start_admitted=start_admitted
            )
            if outcome is None:
                raise
            if outcome.error_code == RUN_HISTORY_UNAVAILABLE:
                return RUN_HISTORY_UNAVAILABLE
            if outcome.error_code in ENGINE_EXECUTION_FAILURE_CODES:
                return "scheduled_run_failed"
            return None
        finally:
            heartbeat_task.cancel()
            await asyncio.gather(heartbeat_task, return_exceptions=True)

    async def _wait_run(self, run_id: str) -> None:
        run = await asyncio.to_thread(self.store.get_run, run_id)
        if run is None:
            raise TemporalApplicationError(
                "Run snapshot is unavailable", type="run_not_found", non_retryable=True
            )
        try:
            await CommandDispatcher(self.store, self.engine).dispatch_start(run_id)
        except AdmissionRejected as exc:
            await asyncio.to_thread(self.schedules.fires.finished, run_id, "failed", exc.code)
            raise TemporalApplicationError(
                "Scheduled Run was not admitted", type=exc.code, non_retryable=True
            ) from None

        # Whatever ends a wait attempt (lease loss, pause, reset, worker shutdown or the fire's
        # own cancel) leaves the Run alone; the workflow decides whether to stop it.
        error = await self._watch(run_id)
        if error is not None:
            raise TemporalApplicationError(
                "Scheduled Run did not produce an engine result", type=error, non_retryable=True
            )

    def _finished(self, run_id: str, result: Any) -> None:
        if not isinstance(result, dict) or result.get("status") not in {
            "succeeded",
            "failed",
            "cancelled",
        }:
            raise TemporalApplicationError(
                "Invalid scheduled Run result", type="engine_result_invalid", non_retryable=True
            )
        self.schedules.fires.finished(run_id, result["status"], result.get("errorCode"))

    async def _failed(self, run_id: str) -> None:
        fact = await TemporalExecutionObserver(self.engine.client).terminal_fact(run_id)
        if fact is None:
            raise TemporalApplicationError(
                "Engine terminal fact is unavailable", type="engine_observation_unavailable"
            )
        await asyncio.to_thread(self.schedules.fires.finished, run_id, fact.status, fact.error_code)
