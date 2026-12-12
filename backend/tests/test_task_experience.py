"""Ordinary task boundaries retain canonical execution and historical facts."""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Event

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.orm import sessionmaker

from app.domain.execution import ExecutionEvidence
from tests.test_platform_api import platform_environment, release, source


@pytest.fixture
def platform(session_factory, tmp_path):
    yield from platform_environment(session_factory, tmp_path, inline_threshold=4096)


def configured(client, store, *, model=False):
    client.post("/api/workflow-packages", json={"manifestSource": source(model=model)})
    store.install_plugin("example/echo", release())
    if model:
        store.save_resource(
            "local-model",
            "model",
            {
                "baseUrl": "http://127.0.0.1:1",
                "modelId": "controlled",
            },
            {"apiKey": "never-public"},
        )


def test_prepare_missing_service_and_no_secret_or_probe(platform):
    client, store, _ = platform
    client.post("/api/workflow-packages", json={"manifestSource": source(model=True)})
    response = client.post(
        "/api/workflow-packages/api-package/prepare",
        json={
            "workflowKey": "main",
            "parameters": {"text": "hello"},
        },
    )
    assert response.status_code == 200
    data = response.json()
    assert data["ready"] is False and data["bindingToken"] is None
    assert {r["id"] for r in data["requirements"] if not r["configured"]} == {
        "local-model",
        "example/echo",
    }
    configured(client, store, model=True)
    data = client.post(
        "/api/workflow-packages/api-package/prepare",
        json={
            "workflowKey": "main",
            "parameters": {"text": "hello"},
        },
    ).json()
    assert data["ready"] is True
    assert all(r["observation"] == "not_observed" for r in data["requirements"])
    assert "never-public" not in json.dumps(data)
    assert store.list_runs() == []


def test_review_token_rejects_changed_binding_and_retry_keeps_identity(platform):
    client, store, _ = platform
    configured(client, store, model=True)
    request = {"workflowKey": "main", "parameters": {"text": "hello"}}
    prepared = client.post("/api/workflow-packages/api-package/prepare", json=request).json()
    store.save_resource(
        "local-model", "model", {"baseUrl": "http://127.0.0.1:1", "modelId": "different"}
    )
    launch = {**request, "bindingToken": prepared["bindingToken"], "launchId": "reviewed-start"}
    response = client.post("/api/workflow-packages/api-package/launches", json=launch)
    assert response.status_code == 409 and response.json()["code"] == "binding_changed"
    assert store.list_runs() == []
    prepared = client.post("/api/workflow-packages/api-package/prepare", json=request).json()
    launch["bindingToken"] = prepared["bindingToken"]
    accepted = client.post("/api/workflow-packages/api-package/launches", json=launch).json()
    store.set_plugin_enabled("example/echo", False)
    retried = client.post("/api/workflow-packages/api-package/launches", json=launch)
    assert retried.status_code == 201 and retried.json()["id"] == accepted["id"]
    assert len(store.list_runs()) == 1


@pytest.mark.parametrize("kind", ["draft", "preset"])
def test_task_receipt_and_reopen_do_not_wait_for_a_second_connection(database_url, tmp_path, kind):
    # Model a busy pool with one slot left. Holding it while requesting another
    # makes even a single operation unable to complete and release its lock.
    engine = create_engine(database_url, pool_size=1, max_overflow=0, pool_timeout=0.2)
    factory = sessionmaker(engine, autoflush=False, expire_on_commit=False)
    try:
        for client, _, _ in platform_environment(factory, tmp_path, inline_threshold=4096):
            packages = "/api/workflow-packages"
            package = client.post(packages, json={"manifestSource": source()}).json()
            payload = {
                "name": "Sample",
                "packageKey": package["key"],
                "workflowKey": "main",
                "packageHash": package["packageHash"],
                "parameters": {"text": "Preserved"},
            }
            url = f"/api/task-{kind}s"
            if kind == "draft":
                payload.update(revision=0, launchId="one-connection")
                created = client.put(url + "/partial", json=payload)
                assert created.status_code == 200
                assert client.put(url + "/partial", json=payload).json() == created.json()
            else:
                created = client.post(url, json=payload)
                assert created.status_code == 201
            saved = created.json()
            assert saved["parameters"] == payload["parameters"]
            assert client.get(url + "/" + saved["id"]).json() == saved
            assert client.get(url).json()["items"] == [saved]
            updated = json.loads(source())
            updated["metadata"]["name"] = "New revision"
            current = client.post(packages, json={"manifestSource": json.dumps(updated)}).json()
            reopened = client.get(url).json()["items"][0]
            assert reopened["needsRevalidation"] and reopened["packageHash"] == saved["packageHash"]
            assert reopened["currentPackageHash"] == current["packageHash"]
    finally:
        engine.dispose()


@pytest.mark.parametrize("kind", ["draft", "preset", "resource"])
def test_write_receipt_does_not_claim_a_later_windows_revision(platform, kind):
    client, store, _ = platform
    package = client.post("/api/workflow-packages", json={"manifestSource": source()}).json()
    task = {
        "packageKey": package["key"],
        "workflowKey": "main",
        "packageHash": package["packageHash"],
    }
    if kind == "draft":
        url = "/api/task-drafts/shared"
    elif kind == "preset":
        preset = client.post("/api/task-presets", json={**task, "name": "Bookmark"})
        assert preset.status_code == 201
        url = "/api/task-presets/" + preset.json()["id"]
    else:
        url = "/api/resources"

    def save(name, revision):
        parameters = {"text": name}
        if kind == "resource":
            config = {"pluginId": "example/echo", "name": name, "scope": parameters}
            return client.post(url, json={"kind": "tool", "resourceId": "shared", "config": config})
        body = {"packageHash": package["packageHash"], "name": name, "parameters": parameters}
        if kind == "draft":
            body.update(task, launchId="same-launch", revision=revision)
        else:
            body["executionOptions"] = {"agentBudgets": {"echo": {"maxToolCalls": revision + 2}}}
        return client.put(url, json=body)

    # The first commit is durable and releases its locks before its HTTP response.
    committed, resume = Event(), Event()

    def hold_first_receipt(_session):
        if not committed.is_set():
            committed.set()
            assert resume.wait(10)

    with ThreadPoolExecutor(max_workers=1) as pool:
        event.listen(store.session_factory, "after_commit", hold_first_receipt)
        try:
            pending = pool.submit(save, "First", 0)
            try:
                assert committed.wait(10)
                second = save("Second", 1)
            finally:
                resume.set()
            first = pending.result(timeout=10)
        finally:
            event.remove(store.session_factory, "after_commit", hold_first_receipt)
    assert first.status_code == second.status_code == 200
    receipt, latest = first.json(), second.json()
    current = client.get(url).json()
    if kind == "resource":
        assert current["items"] == [latest]
        assert receipt["config"]["scope"] == {"text": "First"}
        assert latest["config"]["scope"] == {"text": "Second"}
    else:
        assert current == latest
        assert receipt["parameters"] == {"text": "First"}
        assert latest["parameters"] == {"text": "Second"}
        if kind == "draft":
            assert receipt["revision"] == 1 and latest["revision"] == 2
            conflict = save("Stale", receipt["revision"])
            assert conflict.status_code == 409 and conflict.json()["code"] == "draft_conflict"
            assert client.get(url).json() == latest
        else:
            assert receipt["executionOptions"]["agentBudgets"]["echo"]["maxToolCalls"] == 2
            assert latest["executionOptions"]["agentBudgets"]["echo"]["maxToolCalls"] == 3


def test_preparation_summary_matches_token_during_resource_update(platform, monkeypatch):
    client, store, _ = platform
    configured(client, store, model=True)
    original_get = store.get_resource
    changed = False

    def rotate_after_read(resource_id):
        nonlocal changed
        record = original_get(resource_id)
        if resource_id == "local-model" and not changed:
            changed = True
            store.save_resource(
                resource_id, "model", {"baseUrl": "http://127.0.0.1:1", "modelId": "updated"}
            )
        return record

    monkeypatch.setattr(store, "get_resource", rotate_after_read)
    request = {"workflowKey": "main", "parameters": {"text": "reviewed"}}
    prepared = client.post("/api/workflow-packages/api-package/prepare", json=request).json()
    launched = client.post(
        "/api/workflow-packages/api-package/launches",
        json={**request, "launchId": "consistent-review", "bindingToken": prepared["bindingToken"]},
    )
    if launched.status_code == 409:
        assert launched.json()["code"] == "binding_changed"
        assert store.list_runs() == []
    else:
        assert launched.status_code == 201, launched.text
        reviewed = next(item for item in prepared["requirements"] if item["kind"] == "model")
        actual = store.get_run(launched.json()["id"]).spec.model_bindings["local-model"]
        assert reviewed["config"]["modelId"] == actual["modelId"]


@pytest.mark.parametrize("package_change", ["unavailable", "schema"])
def test_schedule_creation_retry_uses_persisted_request_before_current_package_validation(
    platform, monkeypatch, package_change
):
    from types import SimpleNamespace

    from app.api import platform_schedules
    from app.infrastructure.schedule_store import ScheduleStore

    client, store, _ = platform
    configured(client, store)
    schedules = ScheduleStore(store.session_factory)
    schedules.initialize()

    async def save(definition, identity=None, *, create_only=False):
        return schedules.save(definition, identity, create_only=create_only)

    client.app.dependency_overrides[platform_schedules.get_schedule_service] = (
        lambda: SimpleNamespace(store=schedules, save=save)
    )
    monkeypatch.setattr(platform_schedules, "get_platform_store", lambda: store)
    request = {
        "name": "Reviewed schedule",
        "packageKey": "api-package",
        "workflowKey": "main",
        "parameters": {"text": "accepted input"},
        "cron": "0 9 * * *",
        "requestId": "persisted-creation",
    }
    original = client.post("/api/schedules", json=request)
    assert original.status_code == 201, original.text
    if package_change == "unavailable":
        monkeypatch.setattr(store, "get_package", lambda *args, **kwargs: None)
    else:
        updated = json.loads(source())
        updated["workflows"]["main"]["inputSchema"]["properties"]["text"]["maxLength"] = 2
        assert (
            client.patch(
                "/api/workflow-packages/api-package", json={"manifestSource": json.dumps(updated)}
            ).status_code
            == 200
        )
    retried = client.post("/api/schedules", json=request)
    assert retried.status_code == 201, retried.text
    assert retried.json()["id"] == original.json()["id"]
    assert retried.json()["revision"] == 1
    assert len(schedules.list()) == 1
    conflict = client.post("/api/schedules", json={**request, "name": "Different intent"})
    assert conflict.status_code == 409 and conflict.json()["code"] == "schedule_identity_conflict"


def test_schedule_update_never_restores_a_deleted_or_unknown_schedule(platform, monkeypatch):
    from types import SimpleNamespace

    from app.api import platform_schedules
    from app.infrastructure.schedule_store import ScheduleStore

    client, store, _ = platform
    configured(client, store)
    schedules = ScheduleStore(store.session_factory)
    schedules.initialize()

    async def save(definition, identity=None, **options):
        return schedules.save(definition, identity, **options)

    client.app.dependency_overrides[platform_schedules.get_schedule_service] = (
        lambda: SimpleNamespace(store=schedules, save=save)
    )
    monkeypatch.setattr(platform_schedules, "get_platform_store", lambda: store)
    request = {
        "name": "Deleted schedule",
        "packageKey": "api-package",
        "workflowKey": "main",
        "parameters": {"text": "accepted input"},
        "cron": "0 9 * * *",
    }
    created = client.post("/api/schedules", json=request)
    assert created.status_code == 201, created.text
    schedule_id = created.json()["id"]
    # A stale tab or an open editor still sends the full settings after a delete.
    schedules.mark_deleted(schedule_id)
    deleted = schedules.get(schedule_id)
    for identity in (schedule_id, "never-created"):
        restored = client.patch(f"/api/schedules/{identity}", json={**request, "paused": True})
        assert restored.status_code == 404
        assert restored.json()["code"] == "schedule_not_found"
    assert schedules.get(schedule_id) == deleted
    assert schedules.get("never-created") is None


def test_result_reread_recovers_a_late_tool_attachment_without_a_new_launch(platform):
    client, store, _ = platform
    configured(client, store)
    launched = client.post(
        "/api/workflow-packages/api-package/launches",
        json={"workflowKey": "main", "parameters": {"text": "test"}},
    )
    run_id = launched.json()["id"]
    path = f"/api/runs/{run_id}"
    for kind, parent in (("node", None), ("agent", "node")):
        store.record_evidence(
            ExecutionEvidence(
                id=kind,
                parent_id=parent,
                run_id=run_id,
                node_id="echo",
                kind=kind,
                status="running",
            )
        )
    operation = ExecutionEvidence(
        id="late-tool",
        parent_id="agent",
        run_id=run_id,
        node_id="echo",
        kind="tool",
        tool_id="example/echo/copy",
        status="unknown",
    )
    store.record_evidence(operation)
    store.project_run(run_id, "failed")
    before = client.get(path + "/result").json()
    assert before["readUnknownEvidenceIds"] == ["late-tool"] and not before["attachments"]
    value = {"text": "confirmed " * 800}
    store.record_evidence(operation.model_copy(update={"status": "succeeded", "output": value}))
    detail = client.get(path).json()
    tool = next(item for item in detail["evidence"] if item["id"] == "late-tool")
    assert tool["status"] == "succeeded"
    after = client.get(path + "/result").json()
    assert after["status"] == "failed" and after["contentStatus"] == "partial"
    assert after["readUnknownEvidenceIds"] == [] and after["sections"] == []
    (attachment,) = after["attachments"]
    assert attachment["evidenceId"] == tool["id"] and attachment["reference"] == tool["output"]
    digest = attachment["reference"]["$artifact"]["digest"]
    assert client.get(f"/api/artifacts/{digest}").json() == value
    assert len(store.list_runs()) == len(store.pending_commands()) == 1


@pytest.mark.parametrize("key", ['1: "omitted", "1"', "1", "true", "null"])
def test_authoring_rejects_non_string_keys_before_mapping_serialization(platform, key):
    client, store, _ = platform
    package = json.loads(source(model=True))
    package["agents"]["echo"]["inputSchema"] = {
        "type": "object",
        "properties": {"1": {"type": "string"}},
        "required": ["1"],
    }
    node = package["workflows"]["main"]["nodes"]["echo"]
    node["inputMapping"] = {"value": {"1": "kept"}}
    valid = json.dumps(package)
    invalid = valid.replace('"1": "kept"', f'{key}: "kept"')
    url = "/api/workflow-packages"
    diagnostics = client.post(url + "/validate-manifest", json={"manifestSource": invalid}).json()[
        "diagnostics"
    ]
    assert diagnostics and diagnostics[0]["path"].endswith("inputMapping.value")
    assert client.post(url, json={"manifestSource": invalid}).status_code == 422
    imported = client.post(url + "/import", json={"sources": [{"manifestSource": invalid}]})
    assert imported.json()["items"][0]["status"] == "error"
    assert store.list_packages() == []
    saved = client.post(url, json={"manifestSource": valid})
    assert saved.status_code == 201
    workflow = saved.json()["definition"]["workflows"]["main"]
    assert workflow["nodes"]["echo"]["inputMapping"] == {"value": {"1": "kept"}}


def test_history_search_reads_outputs_not_attachment_references(platform):
    client, store, _ = platform
    configured(client, store)
    launched = client.post(
        "/api/workflow-packages/api-package/launches",
        json={"workflowKey": "main", "parameters": {"text": "report"}, "launchId": "large"},
    )
    assert launched.status_code == 201, launched.text
    run_id = launched.json()["id"]
    store.project_run(run_id, "succeeded", {"text": "季度复盘" * 2000})
    result = client.get(f"/api/runs/{run_id}/result").json()
    assert result["status"] == "succeeded" and result["contentStatus"] == "available"
    assert result["sections"] == [] and result["missing"] == []
    (attachment,) = result["attachments"]
    digest = attachment["reference"]["$artifact"]["digest"]
    assert client.get(f"/api/artifacts/{digest}").json() == {"text": "季度复盘" * 2000}
    for word in ("sha256", "digest", "artifact"):
        assert client.get("/api/runs", params={"q": word}).json()["total"] == 0, word
    small = client.post(
        "/api/workflow-packages/api-package/launches",
        json={"workflowKey": "main", "parameters": {"text": "note"}, "launchId": "small"},
    ).json()["id"]
    store.project_run(small, "succeeded", {"text": "季度复盘摘要"})
    assert [
        item["id"] for item in client.get("/api/runs", params={"q": "复盘摘要"}).json()["items"]
    ] == [small]


def test_history_matches_literal_output_not_json_escapes(platform):
    client, store, _ = platform
    configured(client, store)
    ids = []
    terms = ('甲"乙', "甲\\乙", "甲\n乙", "甲\\n乙", "甲%_乙")
    for value in terms:
        launched = client.post(
            "/api/workflow-packages/api-package/launches",
            json={"workflowKey": "main", "parameters": {"text": "report"}},
        )
        assert launched.status_code == 201
        run_id = launched.json()["id"]
        ids.append(run_id)
        store.project_run(run_id, "succeeded", {"text": value})
    for term, expected in zip(terms, ids, strict=True):
        page = client.get("/api/runs", params={"q": term}).json()
        assert page["total"] == 1, term
        assert [row["id"] for row in page["items"]] == [expected]
    for term in ('甲\\"乙', '": "', "甲%乙"):
        assert client.get("/api/runs", params={"q": term}).json()["total"] == 0


def test_history_distinguishes_explicit_null_from_no_output(platform):
    client, store, _ = platform
    configured(client, store)
    document = json.loads(source("empty-value"))
    workflow = document["workflows"]["main"]
    workflow["outputSchema"] = {"type": "null"}
    workflow["outputMapping"] = {"value": None}
    saved = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(document)})
    assert saved.status_code == 201, saved.text
    ids = {}
    for status in ("queued", "running", "failed", "cancelled", "succeeded"):
        response = client.post(
            "/api/workflow-packages/empty-value/launches",
            json={"workflowKey": "main", "parameters": {"text": "sample"}},
        )
        assert response.status_code == 201
        ids[status] = response.json()["id"]
        if status != "queued":
            store.project_run(ids[status], status)
    result = client.get(f"/api/runs/{ids['succeeded']}/result").json()
    assert result["sections"][0]["value"] is None
    history = client.get("/api/runs", params={"q": "null"}).json()
    assert [row["id"] for row in history["items"]] == [ids["succeeded"]]


def test_history_search_reads_an_inline_list_output_naming_the_reference_key(platform):
    client, store, _ = platform
    configured(client, store)
    manifest = json.loads(source("list-package"))
    workflow = manifest["workflows"]["main"]
    workflow["outputSchema"] = {"type": "array", "items": {"type": "string"}}
    workflow["outputMapping"] = {
        "array": [{"value": "$artifact"}, {"ref": "nodes.echo.output.text"}]
    }
    created = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(manifest)})
    assert created.status_code == 201, created.text
    launched = client.post(
        "/api/workflow-packages/list-package/launches",
        json={"workflowKey": "main", "parameters": {"text": "list"}, "launchId": "list"},
    )
    assert launched.status_code == 201, launched.text
    run_id = launched.json()["id"]
    store.project_run(run_id, "succeeded", ["$artifact", "季度复盘"])
    result = client.get(f"/api/runs/{run_id}/result").json()
    assert result["sections"][0]["value"] == ["$artifact", "季度复盘"]
    assert result["attachments"] == []
    assert [
        item["id"] for item in client.get("/api/runs", params={"q": "季度复盘"}).json()["items"]
    ] == [run_id]


def test_reuse_pins_original_revision_preserves_output_and_tracks_source(platform):
    client, store, _ = platform
    configured(client, store)
    original = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "original"},
            "launchId": "original",
        },
    ).json()
    store.project_run(original["id"], "succeeded", {"text": "immutable result"})
    changed = json.loads(source())
    changed["metadata"]["name"] = "New mutable name"
    client.patch("/api/workflow-packages/api-package", json={"manifestSource": json.dumps(changed)})
    reusable = client.get(f'/api/runs/{original["id"]}/reuse').json()
    assert reusable["parameters"] == {"text": "original"}
    assert reusable["packageHash"] == original["packageHash"]
    new = client.post(
        f'/api/runs/{original["id"]}/reuse',
        json={
            "parameters": {"text": "edited"},
            "launchId": "edited",
        },
    ).json()
    assert new["origin"] == {
        "kind": "reuse",
        "sourceRunId": original["id"],
        "scheduleId": None,
        "triggerId": None,
        "scheduledAt": None,
    }
    assert new["packageHash"] == original["packageHash"]
    assert new["title"] == original["title"] == "API Package"
    assert client.get(f'/api/runs/{original["id"]}').json()["output"] == {
        "text": "immutable result"
    }


def test_global_history_pages_literal_search_and_insert_watermark(platform):
    client, store, _ = platform
    configured(client, store)
    ids = []
    for i in range(5):
        run = client.post(
            "/api/workflow-packages/api-package/launches",
            json={
                "workflowKey": "main",
                "parameters": {"text": str(i)},
                "launchId": str(i),
            },
        ).json()
        ids.append(run["id"])
        store.project_run(run["id"], "succeeded", {"text": f"record {i}%"})
    first = client.get("/api/runs", params={"limit": 2, "sort": "created_asc", "q": "%"}).json()
    assert first["total"] == 5 and len(first["items"]) == 2
    client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "new"},
            "launchId": "new",
        },
    )
    second = client.get(
        "/api/runs",
        params={"limit": 2, "offset": 2, "sort": "created_asc", "snapshotAt": first["snapshotAt"]},
    ).json()
    assert second["total"] == 5
    assert [r["id"] for r in second["items"]] == ids[2:4]
    assert client.get("/api/runs", params={"status": "queued"}).json()["total"] == 1


def test_history_includes_the_last_microsecond_but_not_the_next_local_day(platform):
    from datetime import UTC, datetime, timedelta

    from app.infrastructure.platform_models import RunRow

    client, store, _ = platform
    configured(client, store)
    boundary = datetime(2026, 9, 6, 4, tzinfo=UTC)
    ids = []
    for offset in (-1, 0):
        created = client.post(
            "/api/workflow-packages/api-package/launches",
            json={"workflowKey": "main", "parameters": {"text": "daily"}},
        )
        run_id = created.json()["id"]
        ids.append(run_id)
        with store.session_factory() as session, session.begin():
            session.get(RunRow, run_id).created_at = boundary + timedelta(microseconds=offset)
    before = client.get("/api/runs", params={"createdTo": "2026-09-06T03:59:59.999999Z"})
    after = client.get("/api/runs", params={"createdFrom": "2026-09-06T04:00:00.000Z"})
    assert [item["id"] for item in before.json()["items"]] == ids[:1]
    assert [item["id"] for item in after.json()["items"]] == ids[1:]


def test_result_keeps_cancel_request_and_unknown_separate_from_content(platform):
    client, store, _ = platform
    configured(client, store)
    run = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "hello"},
            "launchId": "result",
        },
    ).json()
    store.project_run(run["id"], "running")
    store.request_cancel(run["id"])
    result = client.get(f'/api/runs/{run["id"]}/result').json()
    assert result["status"] == "running" and result["cancelRequestedAt"]
    assert result["contentStatus"] == "not_available"
    from app.application.result_projection import project_result

    detail = store.get_run(run["id"])
    detail.output = {"text": "confirmed prior output", "sources": [{"name": "controlled source"}]}
    detail.evidence = [
        ExecutionEvidence(
            id="unknown-op", run_id=detail.id, node_id="write", kind="tool", status="unknown"
        )
    ]
    result = project_result(detail)
    assert result.sections[0].value == detail.output and result.content_status == "unknown"
    assert result.unknown_evidence_ids == ["unknown-op"]
    assert result.sources == []  # Historical aliases remain ordinary fields.


def test_deployment_connection_choices_validate_and_never_expose_credentials(
    platform, monkeypatch, tmp_path
):
    client, _, _ = platform
    monkeypatch.delenv("SIGNALDECK_CONNECTION_PRESETS_FILE", raising=False)
    assert client.get("/api/connection-presets").json() == {"items": []}
    path = tmp_path / "connections.json"
    data = {
        "items": [
            {
                "id": "local",
                "name": "受控模型",
                "resourceId": "research-model",
                "kind": "model",
                "config": {"baseUrl": "http://127.0.0.1:18081/v1", "modelId": "controlled"},
                "credentialFields": [{"key": "apiKey", "label": "访问密钥", "required": False}],
            }
        ]
    }
    path.write_text(json.dumps(data))
    monkeypatch.setenv("SIGNALDECK_CONNECTION_PRESETS_FILE", str(path))
    result = client.get("/api/connection-presets")
    assert result.status_code == 200 and result.json()["items"][0]["resourceId"] == "research-model"
    data["items"][0]["config"]["apiKey"] = "must-stay-private"
    path.write_text(json.dumps(data))
    result = client.get("/api/connection-presets")
    assert result.status_code == 503 and "must-stay-private" not in result.text


def test_history_uses_frozen_workflow_name_for_search_and_sort(platform):
    client, store, _ = platform
    configured(client, store)
    definition = json.loads(source())
    definition["workflows"]["main"]["name"] = "业务任务标题"
    client.patch(
        "/api/workflow-packages/api-package", json={"manifestSource": json.dumps(definition)}
    )
    original = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "named",
        },
    ).json()
    data = client.get("/api/runs", params={"q": "业务任务标题", "sort": "title_asc"}).json()
    assert data["total"] == 1 and data["items"][0]["title"] == original["title"] == "业务任务标题"


def test_prepare_rejects_unrelated_comparison_source(platform):
    client, store, _ = platform
    configured(client, store)
    original = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "original"},
            "launchId": "source",
        },
    ).json()
    client.post("/api/workflow-packages", json={"manifestSource": source("other")})
    result = client.post(
        "/api/workflow-packages/other/prepare",
        json={
            "workflowKey": "main",
            "parameters": {"text": "new"},
            "sourceRunId": original["id"],
        },
    )
    assert result.status_code == 409 and result.json()["code"] == "source_task_mismatch"


def test_result_links_confirmed_owner_and_does_not_mistake_recovered_attempt_for_unknown(platform):
    client, store, _ = platform
    configured(client, store)
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "linked",
        },
    ).json()
    from app.application.result_projection import project_result

    detail = store.get_run(record["id"])
    receipt = {"reportId": 7, "name": "报告"}
    detail.output = receipt
    detail.status = "succeeded"
    detail.evidence = [
        ExecutionEvidence(
            id="lost-response", run_id=detail.id, node_id="save", kind="attempt", status="unknown"
        ),
        ExecutionEvidence(
            id="confirmed-write",
            run_id=detail.id,
            node_id="save",
            kind="tool",
            tool_id="example/echo/copy",
            status="succeeded",
            output=receipt,
        ),
    ]
    projected = project_result(detail)
    assert projected.content_status == "available"
    assert projected.unknown_evidence_ids == []
    assert projected.attachments == []
    assert projected.sections[-1].plugin_id == "example/echo"
    assert projected.sections[-1].evidence_id == "confirmed-write"
    assert projected.sections[-1].value == receipt


def test_launch_identity_does_not_accept_different_explicit_revision(platform):
    client, store, _ = platform
    configured(client, store)
    first = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "revision-choice",
        },
    ).json()
    changed = json.loads(source())
    changed["metadata"]["name"] = "Revised"
    second_revision = client.patch(
        "/api/workflow-packages/api-package", json={"manifestSource": json.dumps(changed)}
    ).json()
    result = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "revision-choice",
            "revisionHash": second_revision["packageHash"],
        },
    )
    assert result.status_code == 409 and result.json()["code"] == "launch_identity_conflict"
    retry = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "revision-choice",
            "revisionHash": first["packageHash"],
        },
    )
    assert retry.status_code == 201 and retry.json()["id"] == first["id"]


@pytest.mark.parametrize("different_revision", [False, True])
def test_concurrent_launch_rechecks_explicit_revision_after_reservation(
    platform, monkeypatch, different_revision
):
    client, store, _ = platform
    store.install_plugin("example/echo", release())
    packages = "/api/workflow-packages"
    document = json.loads(source())
    workflow = document["workflows"]["main"]
    workflow["inputSchema"] = {"type": "number"}
    workflow["nodes"]["echo"]["inputMapping"] = {"value": {"text": "fixed"}}
    revisions = []
    for name in ("Original", "Revised"):
        document["metadata"]["name"] = name
        response = client.post(packages, json={"manifestSource": json.dumps(document)})
        assert response.status_code == 201
        revisions.append(response.json()["packageHash"])
    assert revisions[0] != revisions[1]
    lookup = store.get_run_by_launch_id
    both_checked = Barrier(2, timeout=10)

    def before_reservation(identity):
        previous = lookup(identity)
        both_checked.wait()
        return previous

    def start(index):
        return client.post(
            packages + "/api-package/launches",
            json={
                "workflowKey": "main",
                "launchId": "racing-revision",
                "revisionHash": revisions[index if different_revision else 0],
                "parameters": [12, 12.0][index],
            },
        )

    monkeypatch.setattr(store, "get_run_by_launch_id", before_reservation)
    with ThreadPoolExecutor(max_workers=2) as pool:
        replies = list(pool.map(start, range(2)))
    assert sorted(r.status_code for r in replies) == [201, 409 if different_revision else 201]
    assert len(store.list_runs()) == len(store.pending_commands()) == 1
    for index, reply in enumerate(replies):
        if reply.status_code == 409:
            assert reply.json()["code"] == "launch_identity_conflict"
        else:
            assert reply.json()["packageHash"] == revisions[index if different_revision else 0]
            assert reply.json()["id"] == store.list_runs()[0].id


def test_history_title_fallback_preserves_non_string_and_whitespace_inputs(platform):
    client, store, _ = platform
    configured(client, store)
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "base-title",
        },
    ).json()
    spec = store.get_run(record["id"]).spec
    for identity, parameters in (
        ("whitespace", {"title": " \n\t", "question": "  查询标题  "}),
        ("number", {"title": 123, "question": "数字字段不作标题"}),
    ):
        store.create_run(
            spec.model_copy(update={"run_id": identity, "parameters": parameters}), identity
        )
    for term in ("查询标题", "数字字段不作标题"):
        result = client.get("/api/runs", params={"q": term, "sort": "title_asc"}).json()
        assert result["total"] == 0
    for identity in ("whitespace", "number"):
        assert client.get(f"/api/runs/{identity}").json()["title"] == "API Package"


@pytest.mark.parametrize("large_tool_output", [False, True])
def test_receipt_owner_follows_frozen_deterministic_mapping(platform, large_tool_output):
    from app.application.result_projection import project_result
    from app.domain.definition_parser import parse_package_source

    client, store, artifacts = platform
    configured(client, store)
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "mapped-owner",
        },
    ).json()
    detail = store.get_run(record["id"])
    definition = json.loads(source())
    receipt = {
        "type": "object",
        "properties": {"storedId": {"type": "integer"}, "name": {"type": "string"}},
        "required": ["storedId", "name"],
    }
    agent = definition["agents"]["echo"]
    agent["outputSchema"] = receipt
    agent["strategy"]["outputMapping"] = {
        "object": {"storedId": {"ref": "tool.output.id"}, "name": {"ref": "tool.output.name"}}
    }
    workflow = definition["workflows"]["main"]
    workflow["outputSchema"] = receipt
    workflow["presentation"] = {
        "version": "signaldeck.presentation/1",
        "sections": [{"kind": "receipt", "ref": "nodes.echo.output", "label": "Saved receipt"}],
    }
    compiled = parse_package_source(json.dumps(definition))
    detail.spec.definition = compiled.package.model_dump(mode="json", by_alias=True)
    detail.status = "succeeded"
    detail.output = {"storedId": 7, "name": "Saved item"}
    tool_output = {"id": 7, "name": "Saved item", "content": "Body"}
    if large_tool_output:
        from app.infrastructure.evidence_payloads import persist_value

        tool_output["content"] *= 5000
        tool_output = persist_value(tool_output, artifacts)
        assert "$artifact" in tool_output
    detail.evidence = [
        ExecutionEvidence(
            id="storage-tool",
            run_id=detail.id,
            node_id="echo",
            kind="tool",
            tool_id="example/echo/copy",
            status="succeeded",
            output=tool_output,
        ),
        ExecutionEvidence(
            id="echo-node",
            run_id=detail.id,
            node_id="echo",
            kind="node",
            status="succeeded",
            output=detail.output,
        ),
    ]
    receipt = next(item for item in project_result(detail).sections if item.kind == "receipt")
    assert receipt.value["storedId"] == 7
    assert receipt.plugin_id == "example/echo" and receipt.evidence_id == "echo-node"


@pytest.mark.parametrize("effect", ["read", "write"])
def test_attention_group_and_summary_use_logical_unknown_not_old_network_attempt(platform, effect):
    client, store, _ = platform
    from app.domain.tool_contracts import PluginRelease, tool_contract_digest

    client.post("/api/workflow-packages", json={"manifestSource": source()})
    frozen = PluginRelease.model_validate(release())
    tools = (frozen.tools[0].model_copy(update={"effect": effect}),)
    frozen = frozen.model_copy(
        update={"tools": tools, "contract_digest": tool_contract_digest(tools)}
    )
    store.install_plugin("example/echo", frozen.model_dump(mode="json", by_alias=True))
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "attention",
        },
    ).json()
    run_id = record["id"]
    store.record_evidence_batch(
        [
            ExecutionEvidence(
                id="node", run_id=run_id, node_id="echo", kind="node", status="running"
            ),
            ExecutionEvidence(
                id="agent",
                run_id=run_id,
                parent_id="node",
                node_id="echo",
                kind="agent",
                status="running",
            ),
            ExecutionEvidence(
                id="tool",
                run_id=run_id,
                parent_id="agent",
                node_id="echo",
                kind="tool",
                tool_id="example/echo/copy",
                status="unknown",
            ),
            ExecutionEvidence(
                id="attempt",
                run_id=run_id,
                parent_id="tool",
                node_id="echo",
                kind="attempt",
                status="unknown",
            ),
        ]
    )
    history = client.get("/api/runs", params={"group": "attention"}).json()
    assert history["total"] == 1
    detail = client.get(f"/api/runs/{run_id}").json()
    attention = client.get("/api/attention").json()["items"][0]
    for projection in (history["items"][0], detail, attention):
        assert projection["hasUnknownEffects"] is (effect == "write")
        assert projection["hasUnknownResults"] is (effect == "read")
    result = client.get(f"/api/runs/{run_id}/result").json()
    assert result["unknownEvidenceIds"] == (["tool"] if effect == "write" else [])
    assert result["readUnknownEvidenceIds"] == (["tool"] if effect == "read" else [])
    assert next(item for item in detail["evidence"] if item["id"] == "tool")["status"] == "unknown"
    marked = client.patch(
        f"/api/attention/{attention['id']}", json={"expectedRevision": 0, "isRead": True}
    )
    assert marked.status_code == 200
    assert client.get("/api/attention").json()["total"] == (1 if effect == "write" else 0)
    assert client.get("/api/runs", params={"group": "attention"}).json()["total"] == 1
    store.record_evidence(
        ExecutionEvidence(
            id="tool",
            run_id=run_id,
            parent_id="agent",
            node_id="echo",
            kind="tool",
            tool_id="example/echo/copy",
            status="succeeded",
            output={"text": "confirmed"},
        )
    )
    assert client.get("/api/runs", params={"group": "attention"}).json()["total"] == 0
    assert client.get(f"/api/runs/{run_id}").json()["hasUnknownEffects"] is False


@pytest.mark.parametrize("kind", ["model", "agent", "node"])
def test_readonly_execution_timeout_is_visible_without_a_save_warning(platform, kind):
    client, store, _ = platform
    configured(client, store, model=True)
    definition = json.loads(source(model=True))
    definition["agents"]["echo"]["tools"] = []
    assert (
        client.patch(
            "/api/workflow-packages/api-package", json={"manifestSource": json.dumps(definition)}
        ).status_code
        == 200
    )
    run = client.post(
        "/api/workflow-packages/api-package/launches",
        json={"workflowKey": "main", "parameters": {"text": "hello"}, "launchId": "timeout"},
    ).json()
    item = ExecutionEvidence(
        id="uncertain",
        run_id=run["id"],
        node_id="echo",
        kind=kind,
        parent_id={"model": "owner-agent", "agent": "owner-node", "node": None}[kind],
        status="unknown",
        error_code="model_request_failed",
    )
    if kind != "node":
        store.record_evidence(
            ExecutionEvidence(
                id="owner-node",
                run_id=run["id"],
                node_id="echo",
                kind="node",
                status="failed",
            )
        )
    if kind == "model":
        store.record_evidence(
            ExecutionEvidence(
                id="owner-agent",
                run_id=run["id"],
                node_id="echo",
                kind="agent",
                status="failed",
                parent_id="owner-node",
            )
        )
    store.record_evidence(item)
    store.project_run(run["id"], "failed")
    detail = client.get(f'/api/runs/{run["id"]}').json()
    history = client.get("/api/runs", params={"group": "attention"}).json()
    attention = client.get("/api/attention").json()
    for projection in (detail, history["items"][0], attention["items"][0]):
        assert projection["hasUnknownEffects"] is False
        assert projection["hasUnknownResults"] is True
    result = client.get(f'/api/runs/{run["id"]}/result').json()
    assert result["contentStatus"] == "not_available"
    assert result["unknownEvidenceIds"] == []
    assert result["readUnknownEvidenceIds"] == [item.id]
    assert store.get_evidence(item.id) == item


def test_result_preserves_structured_source_warnings(platform):
    from app.application.result_projection import project_result

    client, store, _ = platform
    configured(client, store)
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "warnings",
        },
    ).json()
    detail = store.get_run(record["id"])
    detail.output = {
        "text": "报告正文",
        "warnings": [{"code": "controlled", "message": "此来源为受控本地数据"}],
    }
    detail.status = "succeeded"
    result = project_result(detail)
    assert result.content_status == "available" and result.missing == []
    assert result.sections[0].value == detail.output


def test_preparation_reports_last_failed_observation_without_claiming_live_health(platform):
    from datetime import UTC, datetime

    client, store, _ = platform
    configured(client, store)
    record = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
            "launchId": "observed",
        },
    ).json()
    run_id = record["id"]
    store.record_evidence_batch(
        [
            ExecutionEvidence(
                id="node", run_id=run_id, node_id="echo", kind="node", status="running"
            ),
            ExecutionEvidence(
                id="agent",
                run_id=run_id,
                parent_id="node",
                node_id="echo",
                kind="agent",
                status="running",
            ),
            ExecutionEvidence(
                id="tool",
                run_id=run_id,
                parent_id="agent",
                node_id="echo",
                kind="tool",
                tool_id="example/echo/copy",
                status="failed",
            ),
            ExecutionEvidence(
                id="attempt",
                run_id=run_id,
                parent_id="tool",
                node_id="echo",
                kind="attempt",
                tool_id="example/echo/copy",
                status="failed",
                finished_at=datetime.now(UTC),
                error_code="transport_unavailable",
            ),
        ]
    )
    prepared = client.post(
        "/api/workflow-packages/api-package/prepare",
        json={
            "workflowKey": "main",
            "parameters": {"text": "test"},
        },
    ).json()
    assert prepared["ready"] is True
    plugin = next(item for item in prepared["requirements"] if item["kind"] == "plugin")
    assert plugin["observation"] == "failed" and plugin["observedAt"]
    assert plugin["observationError"] == "transport_unavailable"


def test_budget_overrides_survive_reuse_rerun_and_allow_explicit_reset(platform):
    client, store, _ = platform
    configured(client, store)
    original = client.post(
        "/api/workflow-packages/api-package/launches",
        json={
            "workflowKey": "main",
            "parameters": {"text": "original"},
            "launchId": "budget-original",
            "executionOptions": {"agentBudgets": {"echo": {"maxToolCalls": 17}}},
        },
    )
    assert original.status_code == 201, original.text
    run_id = original.json()["id"]
    reusable = client.get(f"/api/runs/{run_id}/reuse").json()
    assert reusable["executionOptions"]["agentBudgets"]["echo"]["maxToolCalls"] == 17
    assert "echo" in reusable["agents"]
    for action, extra, expected in [
        ("rerun", {}, 17),
        ("reuse", {"parameters": {"text": "changed"}}, 17),
        ("reuse", {"parameters": {"text": "reset"}, "executionOptions": {}}, 32),
    ]:
        launched = client.post(
            f"/api/runs/{run_id}/{action}",
            json={"launchId": f"budget-{action}-{expected}", **extra},
        )
        assert launched.status_code == 201, launched.text
        detail = client.get(f'/api/runs/{launched.json()["id"]}').json()
        assert detail["spec"]["effectiveAgentBudgets"]["echo"]["maxToolCalls"] == expected
