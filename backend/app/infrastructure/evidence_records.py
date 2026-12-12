"""Append-safe execution evidence projection with immutable call ownership."""

from copy import deepcopy
from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from app.domain.execution import ApplicationError, ExecutionEvidence
from app.domain.schema_contract import json_equal
from app.infrastructure.artifact_store import ArtifactStore
from app.infrastructure.evidence_payloads import persist_value
from app.infrastructure.platform_models import EvidenceRow, RunRow
from app.infrastructure.platform_transactions import lock_identity

TERMINAL = {"succeeded", "failed", "blocked", "skipped", "cancelled", "timed_out"}
IDENTITY_FIELDS = (
    "runId",
    "parentId",
    "nodeId",
    "kind",
    "attempt",
    "operationId",
    "toolId",
    "input",
)


def lock_evidence_run(session: Session, run_id: str) -> str | None:
    # An evidence INSERT needs the Run row's FK lock anyway. Take it before any
    # evidence identity lock to serialize with the engine's terminal sweep.
    return session.scalar(
        select(RunRow.status).where(RunRow.id == run_id).with_for_update(read=True, key_share=True)
    )


def lock_running_invocation(session: Session, run_id: str, invocation_id: str) -> bool:
    if lock_evidence_run(session, run_id) not in {"queued", "running"}:
        return False
    lock_identity(session, "evidence:" + invocation_id)
    agent = session.get(EvidenceRow, invocation_id)
    if agent is None or agent.run_id != run_id or agent.payload["kind"] != "agent":
        raise ApplicationError(
            "evidence_parent_invalid", "Evidence parent is unavailable", status=409
        )
    status: str = agent.payload["status"]
    return status == "running"


def save_evidence(
    session: Session, evidence: ExecutionEvidence, artifacts: ArtifactStore | None = None
) -> None:
    payload = evidence.model_dump(mode="json", by_alias=True)
    payload["input"] = persist_value(payload["input"], artifacts)
    payload["output"] = persist_value(payload["output"], artifacts)
    lock_identity(session, "evidence:" + evidence.id)
    row = session.get(EvidenceRow, evidence.id)
    if row is not None:
        if any(not json_equal(row.payload.get(key), payload.get(key)) for key in IDENTITY_FIELDS):
            raise ApplicationError(
                "evidence_identity_conflict", "Evidence identity differs", status=409
            )
        if row.payload["status"] in TERMINAL:
            # Timestamp replay differences cannot alter a confirmed execution result.
            stable = ("status", "output", "errorCode", "metadata")
            if any(not json_equal(row.payload.get(key), payload.get(key)) for key in stable):
                raise ApplicationError(
                    "evidence_result_conflict", "Confirmed evidence is immutable", status=409
                )
            return
        row.payload = payload
        return
    if session.get(RunRow, evidence.run_id) is None:
        raise ApplicationError("run_not_found", "Evidence run is unavailable", status=404)
    expected_parent = {"node": None, "agent": "node", "model": "agent", "tool": "agent"}
    if evidence.kind == "node" and evidence.parent_id is not None:
        raise ApplicationError(
            "evidence_parent_invalid", "Node evidence belongs directly to its run", status=409
        )
    if evidence.kind != "node" and evidence.parent_id is None:
        raise ApplicationError(
            "evidence_parent_invalid", "Call evidence requires its owner", status=409
        )
    if evidence.parent_id is not None:
        parent = session.get(EvidenceRow, evidence.parent_id)
        if (
            parent is None
            or parent.run_id != evidence.run_id
            or parent.id == evidence.id
            or parent.payload["nodeId"] != evidence.node_id
            or (evidence.kind == "attempt" and parent.payload["kind"] not in {"model", "tool"})
            or (
                evidence.kind != "attempt"
                and parent.payload["kind"] != expected_parent[evidence.kind]
            )
        ):
            raise ApplicationError(
                "evidence_parent_invalid", "Evidence parent is unavailable", status=409
            )
    session.add(
        EvidenceRow(
            id=evidence.id, run_id=evidence.run_id, parent_id=evidence.parent_id, payload=payload
        )
    )


class EvidenceStore:
    session_factory: sessionmaker[Session]
    artifacts: ArtifactStore | None = None

    def record_evidence(self, evidence: ExecutionEvidence) -> None:
        with self.session_factory() as session, session.begin():
            save_evidence(session, evidence, self.artifacts)

    def record_evidence_batch(self, evidence: list[ExecutionEvidence]) -> None:
        """Confirm related call facts atomically, with parents preceding new children."""
        with self.session_factory() as session, session.begin():
            for identity in sorted({item.id for item in evidence}):
                lock_identity(session, "evidence:" + identity)
            for item in evidence:
                save_evidence(session, item, self.artifacts)
                session.flush()

    def begin_model_attempt(self, model: ExecutionEvidence, network: ExecutionEvidence) -> bool:
        """Record a new model request only while its invocation can admit work."""
        assert model.parent_id is not None
        with self.session_factory() as session, session.begin():
            if not lock_running_invocation(session, model.run_id, model.parent_id):
                return False
            save_evidence(session, model, self.artifacts)
            for attempt in range(1, network.attempt):
                previous = session.get(EvidenceRow, f"{model.id}:attempt:{attempt}")
                if previous is not None and previous.payload["status"] == "running":
                    save_evidence(
                        session,
                        ExecutionEvidence.model_validate(previous.payload).model_copy(
                            update={
                                "status": "unknown",
                                "error_code": "worker_interrupted",
                                "finished_at": network.started_at,
                            }
                        ),
                        self.artifacts,
                    )
            session.flush()
            save_evidence(session, network, self.artifacts)
            return True

    def project_agent(self, evidence: ExecutionEvidence) -> None:
        """Commit the Agent status and close any already admitted work together."""
        with self.session_factory() as session, session.begin():
            run_status = lock_evidence_run(session, evidence.run_id)
            if run_status is None:
                raise ApplicationError("run_not_found", "Evidence run is unavailable", status=404)
            if run_status not in {"queued", "running"}:
                return
            save_evidence(session, evidence, self.artifacts)
            if evidence.status in TERMINAL:
                self._close_unconfirmed_calls(
                    session, evidence.id, evidence.finished_at or datetime.now(UTC)
                )

    def _close_unconfirmed_calls(
        self, session: Session, invocation_id: str, finished_at: datetime
    ) -> None:
        calls = session.scalars(
            select(EvidenceRow.id).where(
                EvidenceRow.parent_id == invocation_id,
                EvidenceRow.payload["kind"].as_string().in_(("model", "tool")),
            )
        ).all()
        attempts = session.scalars(
            select(EvidenceRow.id).where(
                EvidenceRow.parent_id.in_(calls),
                EvidenceRow.payload["kind"].as_string() == "attempt",
            )
        ).all()
        identities = sorted([*calls, *attempts])
        for identity in identities:
            lock_identity(session, "evidence:" + identity)
        for identity in identities:
            row = session.get(EvidenceRow, identity)
            assert row is not None
            evidence = ExecutionEvidence.model_validate(row.payload)
            if evidence.status == "pending":
                # Without an attempt the request was never authorized to leave Core.
                status, error_code = "cancelled", "cancelled"
            elif evidence.status == "running" or (
                evidence.status == "unknown" and evidence.finished_at is None
            ):
                status, error_code = "unknown", evidence.error_code or "worker_interrupted"
            else:
                continue
            save_evidence(
                session,
                evidence.model_copy(
                    update={"status": status, "error_code": error_code, "finished_at": finished_at}
                ),
                self.artifacts,
            )

    def get_evidence(self, evidence_id: str) -> ExecutionEvidence | None:
        with self.session_factory() as session:
            row = session.get(EvidenceRow, evidence_id)
            return None if row is None else ExecutionEvidence.model_validate(deepcopy(row.payload))
