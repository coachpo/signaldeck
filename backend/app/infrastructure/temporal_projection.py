"""Temporal terminal observation without execution lifecycle mutations."""

from datetime import timedelta

from temporalio.client import Client, WorkflowExecutionStatus

from app.application.execution_projection import EngineTerminalFact

_EXECUTION_FAILURES = {
    WorkflowExecutionStatus.TIMED_OUT: "engine_execution_timed_out",
    WorkflowExecutionStatus.CANCELED: "engine_execution_cancelled",
    WorkflowExecutionStatus.FAILED: "engine_execution_failed",
    WorkflowExecutionStatus.TERMINATED: "engine_execution_terminated",
}
ENGINE_EXECUTION_FAILURE_CODES = frozenset(_EXECUTION_FAILURES.values())


class TemporalExecutionObserver:
    def __init__(self, client: Client, observation_timeout: float = 5):
        self.client = client
        self.rpc_timeout = timedelta(seconds=observation_timeout)

    async def terminal_fact(self, run_id: str) -> EngineTerminalFact | None:
        handle = self.client.get_workflow_handle(run_id)
        description = await handle.describe(rpc_timeout=self.rpc_timeout)
        if description.close_time is None:
            return None
        status = description.status
        if status == WorkflowExecutionStatus.COMPLETED:
            result = await handle.result(follow_runs=False, rpc_timeout=self.rpc_timeout)
            if not isinstance(result, dict) or result.get("status") not in {
                "succeeded",
                "failed",
                "cancelled",
            }:
                raise ValueError("Execution result contract is unavailable")
            return EngineTerminalFact(
                status=result["status"],
                finished_at=description.close_time,
                output=result.get("output"),
                error_code=result.get("errorCode"),
            )
        if status == WorkflowExecutionStatus.TIMED_OUT:
            return EngineTerminalFact(
                status="failed",
                finished_at=description.close_time,
                error_code=_EXECUTION_FAILURES[status],
                interrupted_status="timed_out",
            )
        if status == WorkflowExecutionStatus.CANCELED:
            return EngineTerminalFact(
                status="cancelled",
                finished_at=description.close_time,
                error_code=_EXECUTION_FAILURES[status],
                interrupted_status="cancelled",
            )
        if status in {WorkflowExecutionStatus.FAILED, WorkflowExecutionStatus.TERMINATED}:
            return EngineTerminalFact(
                status="failed",
                finished_at=description.close_time,
                error_code=_EXECUTION_FAILURES[status],
            )
        return None
