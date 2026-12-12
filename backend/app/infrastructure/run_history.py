"""Database-wide run filtering, stable ordering and pagination."""

from datetime import datetime
from typing import Literal

from sqlalchemy import ColumnElement, String, case, cast, func, literal, literal_column, or_, select
from sqlalchemy.dialects.postgresql import JSONPATH
from sqlalchemy.orm import Session, sessionmaker

from app.application.effect_projection import unknown_evidence
from app.infrastructure.platform_models import EvidenceRow, RunRow
from app.infrastructure.result_metadata_store import ResultMetadataRow


def _part_contains(path: str, term: str) -> ColumnElement[bool]:
    # Extract the actual scalar text, not the escaping or punctuation of serialized JSON.
    part = func.jsonb_path_query(RunRow.output, cast(path, JSONPATH)).column_valued("output_part")
    value = part.op("#>>", return_type=String())(literal_column("'{}'"))
    return select(1).where(func.coalesce(value, "null").contains(term, autoescape=True)).exists()


def _output_contains(term: str) -> ColumnElement[bool]:
    kind = func.jsonb_typeof(RunRow.output)
    return case(
        # A successful run can have a literal null result. The same empty
        # column on an unfinished or failed run does not represent an output.
        (
            kind.is_(None) | (kind == "null"),
            (RunRow.status == "succeeded") & literal("null").contains(term, autoescape=True),
        ),
        # The JSONB ? operator also matches an array element or string.
        ((kind == "object") & RunRow.output.has_key("$artifact"), False),
        else_=or_(
            _part_contains('strict $.** ? (@.type() != "object" && @.type() != "array")', term),
            _part_contains('strict $.** ? (@.type() == "object").keyvalue().key', term),
        ),
    )


def query_history(
    sessions: sessionmaker[Session],
    *,
    q: str | None = None,
    group: Literal["active", "attention"] | None = None,
    status: str | None = None,
    is_favorite: bool | None = None,
    is_read: bool | None = None,
    package_key: str | None = None,
    workflow_key: str | None = None,
    origin: str | None = None,
    created_from: datetime | None = None,
    created_to: datetime | None = None,
    sort: Literal["created_desc", "created_asc", "title_asc", "title_desc"] = "created_desc",
    limit: int = 50,
    offset: int = 0,
) -> tuple[list[RunRow], int, set[str], set[str]]:
    workflow = RunRow.spec["definition"]["workflows"].op("->")(RunRow.spec["workflowKey"].astext)
    declaration = workflow["presentation"]["title"]
    selected_path = func.string_to_array(
        func.substr(declaration["ref"].astext, len("workflow.input.") + 1), "."
    )
    selected = RunRow.spec["parameters"].op("#>")(selected_path)
    selected_text = RunRow.spec["parameters"].op("#>>")(selected_path)
    declared_title = case(
        (
            (declaration["kind"].astext == "input") & (func.jsonb_typeof(selected) == "string"),
            selected_text,
        ),
        (declaration["kind"].astext == "static", declaration["text"].astext),
        else_=None,
    )
    title = func.coalesce(
        func.nullif(
            func.substr(func.regexp_replace(declared_title, r"^\s+|\s+$", "", "g"), 1, 300),
            "",
        ),
        func.nullif(workflow["name"].astext, ""),
        RunRow.spec["definition"]["metadata"]["name"].astext,
        RunRow.spec["workflowKey"].astext,
    )
    query = select(RunRow)
    for column, marked_value in (
        (ResultMetadataRow.is_favorite, is_favorite),
        (ResultMetadataRow.is_read, is_read),
    ):
        if marked_value is not None:
            marked = (
                select(ResultMetadataRow.run_id)
                .where(ResultMetadataRow.run_id == RunRow.id, column.is_(True))
                .exists()
            )
            query = query.where(marked if marked_value else ~marked)
    if group == "active":
        query = query.where(RunRow.status.in_(("queued", "running")))
    elif group == "attention":
        unresolved = (
            select(EvidenceRow.id)
            .where(
                EvidenceRow.run_id == RunRow.id,
                EvidenceRow.payload["status"].astext == "unknown",
                EvidenceRow.payload["kind"].astext != "attempt",
            )
            .exists()
        )
        query = query.where(or_(RunRow.status == "failed", unresolved))
    if q:
        query = query.where(
            or_(
                title.contains(q, autoescape=True),
                workflow["name"].astext.contains(q, autoescape=True),
                RunRow.id.contains(q, autoescape=True),
                RunRow.spec["packageKey"].astext.contains(q, autoescape=True),
                RunRow.spec["workflowKey"].astext.contains(q, autoescape=True),
                _output_contains(q),
            )
        )
    for expression, value in (
        (RunRow.status, status),
        (RunRow.spec["packageKey"].astext, package_key),
        (RunRow.spec["workflowKey"].astext, workflow_key),
        (RunRow.spec["origin"]["kind"].astext, origin),
    ):
        if value is not None:
            query = query.where(expression == value)
    if created_from is not None:
        query = query.where(RunRow.created_at >= created_from)
    if created_to is not None:
        query = query.where(RunRow.created_at <= created_to)
    ordering = {
        "created_desc": RunRow.created_at.desc(),
        "created_asc": RunRow.created_at.asc(),
        "title_asc": title.asc(),
        "title_desc": title.desc(),
    }[sort]
    with sessions() as session:
        total = session.scalar(select(func.count()).select_from(query.subquery())) or 0
        rows = list(
            session.scalars(query.order_by(ordering, RunRow.id).limit(limit).offset(offset))
        )
        records: dict[str, list[dict]] = {}
        if rows:
            for item in session.scalars(
                select(EvidenceRow).where(
                    EvidenceRow.run_id.in_([row.id for row in rows]),
                    EvidenceRow.payload["status"].astext == "unknown",
                    EvidenceRow.payload["kind"].astext != "attempt",
                )
            ):
                records.setdefault(item.run_id, []).append(item.payload)
        unknown_ids, read_unknown_ids = set(), set()
        for row in rows:
            writes, reads = unknown_evidence(row.spec, records.get(row.id, []))
            if writes:
                unknown_ids.add(row.id)
            if reads:
                read_unknown_ids.add(row.id)
        return rows, total, unknown_ids, read_unknown_ids
