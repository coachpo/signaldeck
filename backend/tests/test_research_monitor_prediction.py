"""Prediction state changes must never be mistaken for comparable price changes."""

import pytest

from tests import test_research_monitor as support
from tests.test_research_monitor import begin, call, observation, scope

runtime = support.runtime


def test_prediction_rule_change_closure_and_unverified_metadata(runtime):
    config = scope()
    config["rules"] = [dict(concept="revenue", unit="USD", direction="either", absoluteChange="1")]
    first = begin(runtime, config)
    payload = observation(first, "50", kind="prediction")
    meta = dict(
        venue="kalshi",
        eventId="event",
        contractId="contract",
        outcome="yes",
        ruleVersion="v1",
        status="open",
        quoteType="bid_ask",
    )
    payload["evidence"][0]["prediction"] = meta
    call(runtime, "monitor_observe", payload)
    second = begin(runtime, config)
    payload = observation(second, "70", kind="prediction")
    payload["evidence"][0]["prediction"] = {**meta, "ruleVersion": "v2"}
    result = call(runtime, "monitor_observe", payload)
    assert [c["kind"] for c in result["changes"]] == ["contract_changed"]
    third = begin(runtime, config)
    payload = observation(third, "100", kind="prediction")
    payload["evidence"][0]["prediction"] = {**meta, "ruleVersion": "v2", "status": "closed"}
    result = call(runtime, "monitor_observe", payload)
    assert [c["kind"] for c in result["changes"]] == ["contract_closed"]
    fourth = begin(runtime, config)
    payload = observation(fourth, kind="prediction")
    payload["evidence"][0]["prediction"] = {**meta, "ruleVersion": "v3", "status": "closed"}
    payload["evidence"][0]["verified"] = False
    result = call(runtime, "monitor_observe", payload)
    assert result["state"] == "invalid"
    assert "contract_changed_unverified:e-filing-1" in result["warnings"]


def _event(snapshot, version, complete):
    event = observation(snapshot, source="event", kind="prediction")
    event["evidence"][0]["prediction"] = dict(
        venue="kalshi",
        eventId="event",
        contractId="contract",
        outcome="yes",
        ruleVersion=version,
        status="open",
        quoteType="bid_ask",
    )
    event["coverage"][0].update(sourceId="events", complete=complete)
    return event


def test_incomplete_optional_source_cannot_signal_or_seed_prediction_changes(runtime):
    config = scope()
    config["sources"].append(dict(sourceId="events", required=False, maxAgeSeconds=300))

    def observe(version, complete):
        snapshot = begin(runtime, config)
        payload = observation(snapshot)
        event = _event(snapshot, version, complete)
        payload["evidence"].extend(event["evidence"])
        payload["coverage"].extend(event["coverage"])
        return call(runtime, "monitor_observe", payload)

    assert observe("v1", True)["state"] == "no_baseline"
    incomplete = observe("v2", False)
    assert "optional_source_invalid:events" in incomplete["warnings"]
    assert incomplete["state"] == "unchanged" and not incomplete["shouldResearch"]
    recovered = observe("v1", True)
    assert recovered["state"] == "unchanged" and not recovered["changes"]
    changed = observe("v3", True)
    assert changed["state"] == "changed" and changed["shouldResearch"]
    assert [change["kind"] for change in changed["changes"]] == ["contract_changed"]


@pytest.mark.parametrize("has_baseline", [False, True])
def test_skip_legacy_empty_observation_without_rewriting_history(runtime, has_baseline):
    config = scope()
    config["sources"] = [dict(sourceId="events", required=False, maxAgeSeconds=300)]
    previous_id = None
    if has_baseline:
        first = begin(runtime, config)
        call(runtime, "monitor_observe", _event(first, "v1", True))
        previous_id = first["snapshotId"]

    # Older releases could record a non-invalid state with no usable source.
    legacy = begin(runtime, config)
    evidence = _event(legacy, "v1", False)
    saved = {
        "snapshotId": legacy["snapshotId"],
        "cutoffAt": legacy["cutoffAt"],
        "asOfDate": legacy["asOfDate"],
        "state": "unchanged" if has_baseline else "no_baseline",
        "shouldResearch": not has_baseline,
        "changes": [],
        "warnings": ["optional_source_invalid:events"],
    }
    if previous_id:
        saved["previousSnapshotId"] = previous_id
    with runtime[1].begin() as session:
        row = session.get(support.ResearchSnapshot, legacy["snapshotId"])
        row.observation = saved
        row.evidence = evidence
        row.previous_snapshot_id = previous_id

    current = begin(runtime, config)
    result = call(runtime, "monitor_observe", _event(current, "v2", True))
    assert result["state"] == ("changed" if has_baseline else "no_baseline")
    assert result["shouldResearch"] and result.get("previousSnapshotId") == previous_id
    assert [change["kind"] for change in result["changes"]] == (
        ["contract_changed"] if has_baseline else []
    )
    with runtime[1]() as session:
        row = session.get(support.ResearchSnapshot, legacy["snapshotId"])
        assert row.observation == saved and row.evidence == evidence
        head = session.get(support.ResearchHead, ("test", current["scopeHash"]))
        assert head.snapshot_id == current["snapshotId"]


def test_unchanged_deadline_crossing_is_reported_as_expiry():
    from datetime import UTC, datetime, timedelta

    from finance_plugin.research_evidence import ResearchEvidence
    from finance_plugin.research_monitor_prediction import prediction_changes

    now = datetime.now(UTC)
    evidence = ResearchEvidence.model_validate(
        dict(
            evidenceId="e",
            sourceId="s",
            kind="observation",
            title="Contract",
            retrievedAt=now.isoformat(),
            publishedAt=(now - timedelta(hours=2)).isoformat(),
            verified=True,
            prediction=dict(
                venue="kalshi",
                eventId="event",
                contractId="c",
                outcome="yes",
                ruleVersion="v1",
                status="open",
                deadline=(now - timedelta(hours=1)).isoformat(),
            ),
        )
    )
    changes, warnings = prediction_changes([evidence], [evidence], now, now - timedelta(hours=2))
    assert [change.kind for change in changes] == ["contract_closed"]
    assert warnings == []
