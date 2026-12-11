"""Read-only fact projection; read receipts never advance execution or hide unknown effects."""

import hashlib
import json
from datetime import UTC, datetime
from typing import Literal

from sqlalchemy import or_, select

from app.application.effect_projection import unknown_evidence
from app.application.model_failure_projection import project_run_failure
from app.application.result_projection import run_title
from app.domain.execution import ApplicationError, ExecutionEvidence
from app.infrastructure.platform_models import EvidenceRow, RunRow
from app.infrastructure.platform_store import PlatformStore
from app.infrastructure.platform_transactions import lock_identity
from app.infrastructure.result_metadata_store import AttentionReceiptRow
from app.infrastructure.schedule_fires import ScheduleFireRow
from app.schemas.attention import AttentionItem, AttentionList, AttentionReadPatch


def _identity(facts: object) -> str:
    return hashlib.sha256(json.dumps(facts, sort_keys=True, default=str).encode()).hexdigest()


def _time(value: object, fallback: datetime) -> datetime:
    if not isinstance(value, str):
        return fallback
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed
    except ValueError:
        return fallback


class AttentionStore:
    def __init__(self, platform: PlatformStore):
        self.platform = platform

    def _items(self, snapshot_at: datetime, run_id: str | None = None) -> list[AttentionItem]:
        """Derive current updates, reading only the facts they need from each Run."""
        unresolved = (
            select(EvidenceRow.id)
            .where(
                EvidenceRow.run_id == RunRow.id,
                EvidenceRow.payload["kind"].astext != "attempt",
                EvidenceRow.payload["status"].astext == "unknown",
            )
            .exists()
        )
        workflow = RunRow.spec["definition"]["workflows"].op("->")(
            RunRow.spec["workflowKey"].astext
        )
        runs_query = select(
            RunRow.id,
            RunRow.status,
            RunRow.created_at,
            RunRow.finished_at,
            RunRow.error_code,
            RunRow.spec["workflowKey"].astext,
            RunRow.spec["parameters"],
            RunRow.spec["definition"]["metadata"]["name"],
            workflow["name"],
            workflow["presentation"],
        ).where(
            RunRow.created_at <= snapshot_at,
            or_(RunRow.status.in_(("succeeded", "failed", "cancelled")), unresolved),
        )
        if run_id is not None:
            runs_query = runs_query.where(RunRow.id == run_id)
        with self.platform.session_factory() as session:
            runs = session.execute(runs_query).all()
            evidence: dict[str, list[dict]] = {}
            if runs:
                payload = EvidenceRow.payload
                for row in session.execute(
                    select(
                        EvidenceRow.id,
                        EvidenceRow.run_id,
                        payload["kind"].astext,
                        payload["status"].astext,
                        payload["errorCode"].astext,
                        payload["finishedAt"].astext,
                        payload["nodeId"].astext,
                        payload["parentId"].astext,
                        payload["toolId"].astext,
                        payload["attempt"],
                        payload["metadata"]["errorCategory"],
                    ).where(
                        EvidenceRow.run_id.in_([run.id for run in runs]),
                        payload["kind"].astext != "attempt",
                    )
                ):
                    evidence.setdefault(row[1], []).append(
                        {
                            "id": row[0],
                            "runId": row[1],
                            "kind": row[2],
                            "status": row[3],
                            "errorCode": row[4],
                            "finishedAt": row[5],
                            "nodeId": row[6],
                            "parentId": row[7],
                            "toolId": row[8],
                            "attempt": row[9],
                            "metadata": {"errorCategory": row[10]},
                        }
                    )
            items: list[AttentionItem] = []
            for (
                identifier,
                status,
                created_at,
                finished_at,
                run_error,
                workflow_key,
                parameters,
                package_name,
                workflow_name,
                presentation,
            ) in runs:
                records = sorted(evidence.get(identifier, []), key=lambda item: item["id"])
                facts = [(item["id"], item["status"], item["errorCode"]) for item in records]
                # An unresolved logical operation becoming confirmed changes this identity
                # even when the Run's terminal status and ID remain unchanged.
                identity = _identity(["run", identifier, status, finished_at, facts])
                writes, reads = (
                    unknown_evidence(
                        session.execute(
                            select(RunRow.spec).where(RunRow.id == identifier)
                        ).scalar_one(),
                        records,
                    )
                    if any(item["status"] == "unknown" for item in records)
                    else ([], [])
                )
                occurred = max(
                    [finished_at or created_at]
                    + [_time(item["finishedAt"], created_at) for item in records]
                )
                error_code, category = project_run_failure(
                    status,
                    run_error,
                    [
                        ExecutionEvidence.model_validate(
                            {key: value for key, value in item.items() if value is not None}
                        )
                        for item in records
                    ],
                )
                if occurred > snapshot_at:
                    continue
                title_parts = {"name": workflow_name, "presentation": presentation}
                title = run_title(
                    {
                        "workflowKey": workflow_key,
                        "parameters": parameters,
                        "definition": {
                            "metadata": {"name": package_name},
                            "workflows": {
                                workflow_key: {
                                    key: value
                                    for key, value in title_parts.items()
                                    if value is not None
                                }
                            },
                        },
                    }
                )
                items.append(
                    AttentionItem(
                        id=identity,
                        kind="run",
                        title=title,
                        status=status,
                        run_id=identifier,
                        occurred_at=occurred,
                        has_unknown_effects=bool(writes),
                        has_unknown_results=bool(reads),
                        error_code=error_code,
                        error_category=category,
                    )
                )
            if run_id is not None:
                fires = []
            else:
                fires = list(
                    session.scalars(
                        select(ScheduleFireRow).where(
                            ScheduleFireRow.run_id.is_(None),
                            ScheduleFireRow.status.in_(("launch_failed", "failed")),
                            ScheduleFireRow.updated_at <= snapshot_at,
                        )
                    )
                )
            for fire in fires:
                items.append(
                    AttentionItem(
                        id=_identity(
                            [
                                "fire",
                                fire.trigger_id,
                                fire.status,
                                fire.error_code,
                                fire.engine_workflow_id,
                                fire.engine_run_id,
                            ]
                        ),
                        kind="fire",
                        title="安排未能启动",
                        status=fire.status,
                        schedule_id=fire.schedule_id,
                        trigger_id=fire.trigger_id,
                        occurred_at=fire.updated_at,
                        error_code=fire.error_code,
                    )
                )
            receipts = (
                {
                    row.identity: row
                    for row in session.scalars(
                        select(AttentionReceiptRow).where(
                            AttentionReceiptRow.identity.in_([item.id for item in items])
                        )
                    )
                }
                if items
                else {}
            )
            for item in items:
                receipt = receipts.get(item.id)
                if receipt:
                    item.is_read, item.revision = receipt.is_read, receipt.revision
            return sorted(items, key=lambda item: (item.occurred_at, item.id), reverse=True)

    def list(
        self,
        *,
        view: Literal["all", "attention"] = "attention",
        limit: int = 25,
        offset: int = 0,
        snapshot_at: datetime | None = None,
    ) -> AttentionList:
        snapshot_at = snapshot_at or datetime.now(UTC)
        items = self._items(snapshot_at)
        if view == "attention":
            items = [item for item in items if not item.is_read or item.has_unknown_effects]
        return AttentionList(
            items=items[offset : offset + limit],
            total=len(items),
            limit=limit,
            offset=offset,
            snapshot_at=snapshot_at,
        )

    def mark(self, identity: str, payload: AttentionReadPatch) -> AttentionItem:
        item = next((item for item in self._items(datetime.now(UTC)) if item.id == identity), None)
        if item is None:
            raise ApplicationError(
                "attention_changed", "Execution state changed; refresh updates", status=409
            )
        with self.platform.session_factory() as session, session.begin():
            lock_identity(session, "attention-read:" + identity)
            row = session.get(AttentionReceiptRow, identity)
            revision = row.revision if row else 0
            if revision != payload.expected_revision:
                raise ApplicationError(
                    "attention_read_conflict", "Read status changed; refresh updates", status=409
                )
            if row is None:
                row = AttentionReceiptRow(identity=identity, revision=0)
                session.add(row)
            row.revision += 1
            row.is_read = payload.is_read
            row.updated_at = datetime.now(UTC)
            return item.model_copy(update={"is_read": row.is_read, "revision": row.revision})
