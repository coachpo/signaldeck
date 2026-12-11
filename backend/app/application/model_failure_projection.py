"""Only attribute a safe model category to the failures responsible for a Run error."""

from collections.abc import Sequence
from typing import cast

from app.domain.execution import ExecutionEvidence
from app.domain.model_diagnostics import MODEL_ERROR_CATEGORIES, ModelErrorCategory


def _latest(evidence: Sequence[ExecutionEvidence], kind: str) -> dict[str, ExecutionEvidence]:
    latest: dict[str, ExecutionEvidence] = {}
    for record in evidence:
        current = latest.get(record.node_id)
        if record.kind == kind and (current is None or record.attempt > current.attempt):
            latest[record.node_id] = record
    return latest


def project_run_failure(
    status: str, error_code: str | None, evidence: Sequence[ExecutionEvidence]
) -> tuple[str | None, ModelErrorCategory | None]:
    """Explain a Run failure from each failed step's final attempt for result and update reads.

    A confirmed model error category (credentials, quota, rate limit, budget) explains the
    Run before an invalid model reply does, because a rerun would meet it again. Several
    different confirmed categories take precedence too, though none of them is named.
    """
    categories = _model_failure_categories(error_code, evidence)
    single = next(iter(categories)) if len(categories) == 1 else None
    category = cast(ModelErrorCategory, single) if single in MODEL_ERROR_CATEGORIES else None
    if (
        status != "failed"
        or error_code not in {None, "workflow_nodes_failed"}
        or categories & MODEL_ERROR_CATEGORIES
    ):
        return error_code, category
    final_agents = _latest(evidence, "agent")
    # A recovered or retried attempt must not explain a step's terminal failure.
    if any(
        node.status == "failed"
        and (
            node.error_code == "agent_output_invalid"
            or (
                node.node_id in final_agents
                and final_agents[node.node_id].status == "failed"
                and final_agents[node.node_id].error_code == "agent_output_invalid"
            )
        )
        for node in _latest(evidence, "node").values()
    ):
        return "agent_output_invalid", None
    return error_code, category


def _model_failure_categories(
    error_code: str | None, evidence: Sequence[ExecutionEvidence]
) -> set[str]:
    if not error_code:
        return set()
    failed_nodes = {
        (e.node_id, e.error_code) for e in evidence if e.kind == "node" and e.status == "failed"
    }
    final_agents = _latest(evidence, "agent")
    failures = [
        e
        for e in evidence
        if e.kind == "model"
        and e.status == "failed"
        and (
            e.error_code == error_code
            or (
                error_code == "workflow_nodes_failed"
                and (e.node_id, e.error_code) in failed_nodes
                and (e.node_id not in final_agents or e.parent_id == final_agents[e.node_id].id)
            )
        )
    ]
    categories = {
        (
            category
            if isinstance(category := e.metadata.get("errorCategory"), str)
            else "unclassified"
        )
        for e in failures
    }
    if error_code == "agent_budget_exceeded" or (
        error_code == "workflow_nodes_failed"
        and any(code == "agent_budget_exceeded" for _, code in failed_nodes)
    ):
        categories.add("budget_exceeded")
    return categories
