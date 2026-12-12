"""Schedule configuration endpoints; Temporal alone evaluates firing policies."""

import asyncio
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from pydantic import Field

from app.api.platform_dependencies import get_artifacts, get_platform_store, get_published_core
from app.core.config import get_settings
from app.db.engine import get_session_factory
from app.domain.budgets import resolve_agent_budgets
from app.domain.compiler import compile_package
from app.domain.execution import ApplicationError
from app.domain.schedules import (
    ScheduleCalendar,
    ScheduleDefinition,
    ScheduleFireRecord,
    SchedulePreview,
    ScheduleRecord,
    ScheduleTriggerReceipt,
)
from app.domain.schema_contract import encode_finite_json, json_equal, validate_value
from app.infrastructure.core_artifacts import task_queue
from app.infrastructure.schedule_preview import preview_calendar, preview_saved
from app.infrastructure.schedule_store import ScheduleStore
from app.infrastructure.temporal_client import connect_client
from app.infrastructure.temporal_schedules import TemporalScheduleService, _failure
from app.schemas.common import CamelModel

router = APIRouter(prefix="/schedules", tags=["schedules"])


class ScheduleList(CamelModel):
    items: list[ScheduleRecord]


class FireList(CamelModel):
    items: list[ScheduleFireRecord]


class ScheduleCreationRequest(ScheduleDefinition):
    request_id: str | None = Field(default=None, min_length=1, max_length=200)


class TriggerRequest(CamelModel):
    trigger_id: str = Field(min_length=1, max_length=200)


def get_schedule_store() -> ScheduleStore:
    return ScheduleStore(get_session_factory())


async def get_schedule_service(request: Request) -> TemporalScheduleService:
    client = getattr(request.app.state, "temporal_client", None)
    if client is None:
        try:
            async with asyncio.timeout(10):
                client = await connect_client(get_settings().temporal_address, get_artifacts())
            request.app.state.temporal_client = client
        except Exception as exc:
            raise ApplicationError(
                "engine_unavailable", "Execution engine is unavailable", status=503
            ) from exc
    return TemporalScheduleService(
        client, get_schedule_store(), task_queue(get_published_core(request).current_digest())
    )


Store = Annotated[ScheduleStore, Depends(get_schedule_store)]
Service = Annotated[TemporalScheduleService, Depends(get_schedule_service)]


def _validate_definition(payload: ScheduleDefinition) -> None:
    package = get_platform_store().get_package(payload.package_key)
    if package is None:
        raise ApplicationError("package_not_found", "Workflow Package is unavailable", status=404)
    compiled = compile_package(package["definition"])
    workflow = compiled.package.workflows.get(payload.workflow_key)
    if workflow is None:
        raise ApplicationError("workflow_not_found", "Workflow is unavailable", status=404)
    validate_value(workflow.input_schema, payload.parameters, "$.parameters")
    resolve_agent_budgets(compiled.package, payload.workflow_key, payload.execution_options)


@router.get("", response_model=ScheduleList)
def list_schedules(store: Store) -> ScheduleList:
    return ScheduleList(items=store.list())


@router.post("", response_model=ScheduleRecord, status_code=201)
async def create_schedule(payload: ScheduleCreationRequest, service: Service) -> ScheduleRecord:
    definition = ScheduleDefinition.model_validate(payload.model_dump(exclude={"request_id"}))
    # Recover a committed creation before consulting a mutable package revision.
    # The store still rejects a reused identity carrying different settings.
    if payload.request_id is None or service.store.get(payload.request_id) is None:
        _validate_definition(definition)
    else:
        encode_finite_json(definition.parameters, "$.parameters")
    return await service.save(
        definition, payload.request_id, create_only=payload.request_id is not None
    )


@router.post("/preview", response_model=SchedulePreview)
async def preview_schedule(payload: ScheduleCalendar, service: Service) -> SchedulePreview:
    try:
        return await preview_calendar(service, payload)
    except Exception as exc:
        raise _failure(exc) from None


@router.get("/{schedule_id}/preview", response_model=SchedulePreview)
async def preview_applied_schedule(schedule_id: str, service: Service) -> SchedulePreview:
    try:
        return await preview_saved(service, schedule_id)
    except ApplicationError:
        raise
    except Exception as exc:
        raise _failure(exc) from None


@router.get("/{schedule_id}", response_model=ScheduleRecord)
def get_schedule(schedule_id: str, store: Store) -> ScheduleRecord:
    record = store.get(schedule_id)
    if record is None or record.sync_status == "deleted":
        raise ApplicationError("schedule_not_found", "Schedule is unavailable", status=404)
    return record


@router.patch("/{schedule_id}", response_model=ScheduleRecord)
async def update_schedule(
    schedule_id: str, payload: ScheduleDefinition, service: Service
) -> ScheduleRecord:
    existing = service.store.get(schedule_id)
    if existing is None or existing.desired_deleted:
        raise ApplicationError("schedule_not_found", "Schedule is unavailable", status=404)
    # Timing/pause repair remains available when a referenced task was removed.
    if (
        existing.package_key != payload.package_key
        or existing.workflow_key != payload.workflow_key
        or not json_equal(existing.parameters, payload.parameters)
        or existing.execution_options != payload.execution_options
    ):
        _validate_definition(payload)
    return await service.save(payload, schedule_id, update_only=True)


@router.get("/{schedule_id}/fires", response_model=FireList)
def list_schedule_fires(schedule_id: str, store: Store) -> FireList:
    # Deleted configuration retains its immutable run/fire provenance.
    if store.get(schedule_id) is None:
        raise ApplicationError("schedule_not_found", "Schedule is unavailable", status=404)
    return FireList(items=store.list_fires(schedule_id))


@router.delete("/{schedule_id}", status_code=204, response_model=None)
async def delete_schedule(schedule_id: str, service: Service) -> Response:
    await service.delete(schedule_id)
    return Response(status_code=204)


@router.post("/{schedule_id}/trigger", response_model=ScheduleTriggerReceipt)
async def trigger_schedule(
    schedule_id: str, payload: TriggerRequest, service: Service
) -> ScheduleTriggerReceipt:
    return await service.trigger(schedule_id, payload.trigger_id)
