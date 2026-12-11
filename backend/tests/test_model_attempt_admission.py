"""Model redelivery cannot open another request after its Agent ends."""

import asyncio
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models import ModelRequestParameters
from temporalio.exceptions import ApplicationError

from app.domain.execution import ExecutionEvidence
from app.infrastructure.artifact_store import ArtifactStore
from app.infrastructure.model_runtime import GatewayModel
from app.infrastructure.platform_store import PlatformStore
from app.infrastructure.temporal_activities import RuntimeActivities
from tests.test_platform_persistence import spec


@pytest.mark.parametrize("already_admitted", [False, True])
def test_ended_agent_refuses_new_model_request_but_keeps_admitted_result(
    session_factory, tmp_path, monkeypatch, already_admitted
):
    async def scenario():
        artifacts = ArtifactStore(tmp_path / "artifacts")
        store = PlatformStore(session_factory, artifacts)
        store.initialize()
        store.create_run(spec(), "launch-1")
        store.record_evidence(
            ExecutionEvidence(
                id="run-1:node:n", run_id="run-1", node_id="n", kind="node", status="running"
            )
        )
        agent = {
            "invocationId": "agent",
            "runId": "run-1",
            "nodeId": "n",
            "attempt": 1,
            "input": None,
            "startedAt": datetime.now(UTC).isoformat(),
        }
        projection = RuntimeActivities(store, artifacts, AsyncMock(), "unused", Mock())
        await projection.project_agent({**agent, "status": "running"})
        entered, release = asyncio.Event(), asyncio.Event()
        activity_info = SimpleNamespace(attempt=1)
        monkeypatch.setattr("app.infrastructure.model_runtime.activity.info", lambda: activity_info)
        model = GatewayModel(store, lambda *_: {}, artifacts)
        response = ModelResponse(parts=[TextPart("confirmed")])
        outbound = 0

        async def send(*args):
            nonlocal outbound
            outbound += 1
            if already_admitted and outbound == 1:
                entered.set()
                await release.wait()
            return response, {"inputTokens": 1, "outputTokens": 1}

        monkeypatch.setattr(model, "_request_io", send)
        settings = {
            "signaldeck_context": {
                "runId": "run-1",
                "nodeId": "n",
                "invocationId": "agent",
                "modelCallId": "model",
                "resourceId": "test-provider",
                "deadline": (datetime.now(UTC) + timedelta(seconds=30)).isoformat(),
                "binding": {
                    "baseUrl": "http://localhost/v1",
                    "modelId": "test-model",
                    "credentialRevision": "one",
                },
            }
        }

        async def deliver():
            return await model.request([], settings, ModelRequestParameters())

        original = asyncio.create_task(deliver()) if already_admitted else None
        try:
            if already_admitted:
                await asyncio.wait_for(entered.wait(), 10)
            await projection.project_agent({**agent, "status": "cancelled"})
            if already_admitted:
                assert store.get_evidence("model").status == "unknown"
                assert store.get_evidence("model:attempt:1").status == "unknown"
                activity_info.attempt = 2
            with pytest.raises(ApplicationError) as denied:
                await deliver()
            assert denied.value.message == "model_cancelled" and denied.value.non_retryable
            assert outbound == int(already_admitted)
            assert store.get_evidence(f"model:attempt:{activity_info.attempt}") is None

            if original is not None:
                release.set()
                assert await asyncio.wait_for(original, 10) == response
                assert store.get_evidence("model").status == "succeeded"
                assert store.get_evidence("model:attempt:1").status == "succeeded"
                assert await deliver() == response
                assert outbound == 1
            else:
                assert store.get_evidence("model") is None
        finally:
            if original is not None and not original.done():
                release.set()
                await original

    asyncio.run(scenario())
