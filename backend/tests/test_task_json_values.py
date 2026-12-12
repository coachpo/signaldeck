"""JSON booleans and numbers must stay distinct across saved task inputs."""

import json
from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from app.api import platform_schedules
from app.application.definitions import canonical_source, compile_definition
from app.domain.execution import ResolvedRunSpec
from app.domain.tool_contracts import canonical_digest
from app.infrastructure.platform_models import RunRow
from app.infrastructure.schedule_store import ScheduleStore
from tests.test_platform_api import platform_environment, release, source


@pytest.fixture
def platform(session_factory, tmp_path):
    yield from platform_environment(session_factory, tmp_path, inline_threshold=4096)


def publish(client, kind):
    document = json.loads(source())
    workflow = document["workflows"]["main"]
    workflow["inputSchema"] = {"type": "array", "items": {"type": kind}}
    workflow["nodes"]["echo"]["inputMapping"] = {"value": {"text": "fixed"}}
    response = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(document)})
    assert response.status_code == 201, response.text
    return response.json()["packageHash"]


def test_draft_type_change_is_an_edit_and_pending_input_stays_locked(platform):
    client, _, _ = platform
    payload = {
        "revision": 0,
        "name": "Partial input",
        "launchId": "stable",
        "packageKey": "api-package",
        "workflowKey": "main",
        "packageHash": publish(client, "boolean"),
        "parameters": [0],
    }
    url = "/api/task-drafts/partial"
    assert client.put(url, json=payload).json()["revision"] == 1
    edit = {**payload, "parameters": [False], "revision": 1}
    assert client.put(url, json=edit).json()["revision"] == 2
    assert client.get(url).json()["parameters"][0] is False
    assert client.put(url, json=edit).json()["revision"] == 2
    conflict = client.put(url, json={**payload, "revision": 1})
    assert conflict.status_code == 409 and conflict.json()["code"] == "draft_conflict"
    pending = {**edit, "revision": 2, "pending": True, "bindingToken": "checked"}
    assert client.put(url, json=pending).json()["revision"] == 3
    refused = client.put(url, json={**pending, "revision": 3, "parameters": [0]})
    assert refused.status_code == 409 and refused.json()["code"] == "draft_pending"
    assert client.get(url).json()["parameters"][0] is False


@pytest.mark.parametrize("target", ["preset", "draft", "launch"])
def test_overflowing_parameter_rejected_without_overwriting_saved_state(platform, target):
    client, store, _ = platform
    revision = publish(client, "number")
    base = {"packageKey": "api-package", "workflowKey": "main", "parameters": [0]}
    if target == "preset":
        payload = {"name": "Choice", "packageHash": revision, "parameters": [0]}
        saved = client.post("/api/task-presets", json={**base, **payload})
        assert saved.status_code == 201
        url = f"/api/task-presets/{saved.json()['id']}"
    elif target == "draft":
        url = "/api/task-drafts/numbers"
        payload = {**base, "name": "Draft", "packageHash": revision, "revision": 0, "launchId": "a"}
        assert client.put(url, json=payload).status_code == 200
        payload["revision"] = 1
    else:
        store.install_plugin("example/echo", release())
        url = "/api/workflow-packages/api-package/launches"
        payload = {"workflowKey": "main", "parameters": [0], "launchId": "a"}
        assert client.post(url, json=payload).status_code == 201
    response = client.request(
        "POST" if target == "launch" else "PUT",
        url,
        content=json.dumps(payload).replace("[0]", "[1e309]"),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 422, response.text
    if target == "launch":
        assert len(store.pending_commands()) == 1
        assert store.get_run_by_launch_id("a").spec.parameters == [0]
    else:
        assert client.get(url).json()["parameters"] == [0]


def test_preset_type_change_revalidates_and_persists_the_reviewed_input(platform):
    client, _, _ = platform
    fields = {"name": "Choice", "packageHash": publish(client, "boolean"), "parameters": [True]}
    created = client.post(
        "/api/task-presets",
        json={**fields, "packageKey": "api-package", "workflowKey": "main"},
    )
    assert created.status_code == 201
    url = f"/api/task-presets/{created.json()['id']}"
    edit = {**fields, "parameters": [1]}
    assert client.put(url, json=edit).status_code == 422
    current = publish(client, "integer")
    stale = client.put(url, json=edit)
    assert stale.status_code == 409 and stale.json()["code"] == "preset_package_changed"
    assert client.get(url).json()["parameters"][0] is True
    updated = client.put(url, json={**edit, "packageHash": current})
    assert updated.status_code == 200 and updated.json()["validationStatus"] == "valid"
    assert type(client.get(url).json()["parameters"][0]) is int


@pytest.fixture
def schedule(platform, monkeypatch):
    client, store, _ = platform
    schedules = ScheduleStore(store.session_factory)
    schedules.initialize()

    async def save(definition, identity=None, **options):
        return schedules.save(definition, identity, **options)

    client.app.dependency_overrides[platform_schedules.get_schedule_service] = (
        lambda: SimpleNamespace(store=schedules, save=save)
    )
    monkeypatch.setattr(platform_schedules, "get_platform_store", lambda: store)
    publish(client, "boolean")
    settings = {
        "name": "Daily",
        "packageKey": "api-package",
        "workflowKey": "main",
        "parameters": [False],
        "cron": "0 9 * * *",
    }
    response = client.post("/api/schedules", json={**settings, "requestId": "daily"})
    assert response.status_code == 201, response.text
    return client, {**settings, "parameters": [0]}


def test_schedule_replay_rejects_different_json_types(schedule):
    client, edit = schedule
    replay = client.post("/api/schedules", json={**edit, "requestId": "daily"})
    assert replay.status_code == 409 and replay.json()["code"] == "schedule_identity_conflict"
    assert client.get("/api/schedules/daily").json()["parameters"][0] is False


def test_overflowing_parameter_cannot_replay_a_schedule_with_null(schedule):
    client, edit = schedule
    publish(client, "null")
    request = {**edit, "requestId": "nullable", "parameters": [None]}
    assert client.post("/api/schedules", json=request).status_code == 201
    reply = client.post(
        "/api/schedules",
        content=json.dumps(request).replace("[null]", "[-1e309]"),
        headers={"content-type": "application/json"},
    )
    assert reply.status_code == 422
    assert client.get("/api/schedules/nullable").json()["parameters"] == [None]


def test_schedule_type_change_cannot_bypass_validation(schedule):
    client, edit = schedule
    url = "/api/schedules/daily"
    assert client.patch(url, json=edit).status_code == 422
    assert client.get(url).json()["revision"] == 1


def test_schedule_persists_valid_type_change_for_the_next_fire(schedule):
    client, edit = schedule
    publish(client, "integer")
    assert client.patch("/api/schedules/daily", json=edit).status_code == 200
    saved = client.get("/api/schedules/daily").json()
    assert saved["revision"] == 2 and type(saved["parameters"][0]) is int


def test_resource_scope_round_trip_preserves_a_type_only_update(platform):
    client, store, _ = platform
    document = json.loads(source())
    document["agents"]["echo"]["resources"] = ["archive"]
    package = "/api/workflow-packages/api-package"
    response = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(document)})
    assert response.status_code == 201
    store.install_plugin("example/echo", release())
    inputs = {"workflowKey": "main", "parameters": {"text": "Trial"}}

    def save_scope(setting):
        response = client.post(
            "/api/resources",
            json={
                "resourceId": "archive",
                "kind": "tool",
                "config": {"pluginId": "example/echo", "scope": {"choices": [setting]}},
            },
        )
        assert response.status_code == 200
        stored = client.get("/api/resources").json()["items"][0]
        return stored["config"]["scope"]["choices"][0]

    assert save_scope(False) is False
    prepared = client.post(package + "/prepare", json=inputs).json()
    request = {**inputs, "bindingToken": prepared["bindingToken"], "launchId": "first"}
    run = client.post(package + "/launches", json=request)
    assert run.status_code == 201
    new_choice = save_scope(0)
    assert type(new_choice) is int and new_choice == 0
    stale = client.post(package + "/launches", json={**request, "launchId": "second"})
    assert stale.status_code == 409 and stale.json()["code"] == "binding_changed"
    comparison = client.post(
        package + "/prepare", json={**inputs, "sourceRunId": run.json()["id"]}
    ).json()
    assert comparison["changedBindings"] == ["resources"]
    assert comparison["previousBindings"]["resources"]["archive"]["scope"]["choices"][0] is False


@pytest.mark.parametrize("overflow", ["1e309", "-1e309"])
def test_resource_scope_rejects_overflow_before_freezing_bindings(platform, overflow):
    client, store, _ = platform
    document = json.loads(source())
    document["agents"]["echo"]["resources"] = ["archive"]
    package = "/api/workflow-packages/api-package"
    saved = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(document)})
    assert saved.status_code == 201
    store.install_plugin("example/echo", release())
    resource = {
        "resourceId": "archive",
        "kind": "tool",
        "config": {"pluginId": "example/echo", "scope": {"choices": [0.25, None]}},
    }
    original = client.post("/api/resources", json=resource)
    assert original.status_code == 200
    request = {"workflowKey": "main", "parameters": {"text": "Trial"}}
    prepared = client.post(package + "/prepare", json=request).json()
    assert prepared["ready"]
    invalid = client.post(
        "/api/resources",
        content=json.dumps(resource).replace("0.25", overflow),
        headers={"content-type": "application/json"},
    )
    assert invalid.status_code == 422, invalid.text
    assert client.get("/api/resources").json()["items"] == [original.json()]
    result = client.post(
        package + "/launches", json={**request, "bindingToken": prepared["bindingToken"]}
    )
    assert result.status_code == 201
    frozen = client.get(f"/api/runs/{result.json()['id']}").json()["spec"]["resourceBindings"]
    assert frozen["archive"]["scope"] == {"choices": [0.25, None]}


def test_decimal_step_survives_authoring_preparation_and_launch(platform):
    client, store, _ = platform
    document = json.loads(source())
    workflow = document["workflows"]["main"]
    workflow["inputSchema"] = {
        "type": "number",
        "multipleOf": 0.1,
        "x-signaldeck-schema": "signaldeck.schema/2",
        "default": 0.3,
    }
    workflow["nodes"]["echo"]["inputMapping"] = {"value": {"text": "fixed"}}
    published = client.post("/api/workflow-packages", json={"manifestSource": json.dumps(document)})
    assert published.status_code == 201
    store.install_plugin("example/echo", release())
    package = "/api/workflow-packages/api-package"
    invalid = {"workflowKey": "main", "parameters": 0.30000000000000004}
    assert client.post(package + "/prepare", json=invalid).status_code == 422
    assert client.post(package + "/launches", json=invalid).status_code == 422
    assert not store.list_runs()
    inputs = {"workflowKey": "main", "parameters": 0.7}
    prepared = client.post(package + "/prepare", json=inputs).json()
    assert prepared["ready"]
    launched = client.post(
        package + "/launches", json={**inputs, "bindingToken": prepared["bindingToken"]}
    )
    assert launched.status_code == 201
    frozen = client.get(f"/api/runs/{launched.json()['id']}").json()["spec"]
    assert frozen["parameters"] == 0.7
    assert frozen["definition"]["workflows"]["main"]["inputSchema"] == workflow["inputSchema"]


def test_stored_annotations_remain_readable_without_accepting_them_in_new_packages(platform):
    client, store, _ = platform
    compiled, definition, _ = compile_definition(source(model=True))
    current = client.post("/api/workflow-packages", json={"manifestSource": source()}).json()
    bookmark = {
        "name": "Bookmark",
        "packageKey": "api-package",
        "workflowKey": "main",
        "packageHash": current["packageHash"],
    }
    assert client.post("/api/task-presets", json=bookmark).status_code == 201
    # This optional annotation passed the original binary-float multipleOf check.
    annotation = {
        "type": "number",
        "x-signaldeck-schema": "signaldeck.schema/2",
        "multipleOf": 0.1,
        "examples": [0.7000000000000001],
    }
    workflow = definition["workflows"]["main"]
    for owner in (workflow, definition["agents"]["echo"]):
        for field in ("inputSchema", "outputSchema"):
            owner[field]["properties"]["amount"] = annotation
    old_source = canonical_source(definition)
    digest = canonical_digest(definition).removeprefix("sha256:")
    plan = compiled.plans["main"].model_dump(mode="json", by_alias=True)
    store.save_package("api-package", old_source, definition, {"main": plan}, digest)
    spec = ResolvedRunSpec(
        run_id="historical",
        package_key="api-package",
        workflow_key="main",
        package_hash=digest,
        definition=definition,
        plan=plan,
        parameters={"text": "old"},
        core_artifact="sha256:" + "a" * 64,
        deadline=datetime.now(UTC),
    )
    store.create_run(spec, "old-launch")
    store.project_run(spec.run_id, "succeeded", {"text": "confirmed"})
    packages = "/api/workflow-packages"
    listed = client.get(packages)
    assert listed.status_code == 200 and listed.json()["items"][0]["definition"] == definition
    assert client.get("/api/task-presets").json()["items"][0]["needsRevalidation"] is True
    assert client.get(packages + "/api-package").json()["source"] == old_source
    result = client.get("/api/runs/historical/result").json()
    assert result["status"] == "succeeded" and result["contentStatus"] == "available"
    reused = client.get("/api/runs/historical/reuse").json()
    assert reused["workflow"] == workflow and reused["agents"] == definition["agents"]
    assert reused["executionOptions"]["agentBudgets"]["echo"]["maxTokens"] == 100000
    draft = {
        "revision": 0,
        "name": "Historical",
        "launchId": "edit",
        "packageKey": "api-package",
        "workflowKey": "main",
        "packageHash": digest,
    }
    assert client.put("/api/task-drafts/edit", json=draft).status_code == 200
    assert client.get("/api/task-drafts").json()["items"][0]["workflow"] == workflow
    rejected = client.post(packages, json={"manifestSource": old_source})
    assert rejected.status_code == 422 and "multipleOf" in rejected.text
    assert client.get(packages + "/api-package").json()["packageHash"] == digest
    inputs = {"workflowKey": "main", "parameters": spec.parameters}
    prepared = client.post(packages + "/api-package/prepare", json=inputs)
    assert prepared.status_code == 422 and "multipleOf" in prepared.text


def test_large_decimal_step_keeps_its_value_and_identity_after_storage(platform):
    client, store, _ = platform
    document = json.loads(source())
    workflow = document["workflows"]["main"]
    workflow["inputSchema"] = {"type": "number", "multipleOf": 1e23, "minimum": 1e23}
    workflow["nodes"]["echo"]["inputMapping"] = {"value": {"text": "fixed"}}
    packages = "/api/workflow-packages"
    saved = client.post(packages, json={"manifestSource": json.dumps(document)})
    assert saved.status_code == 201
    store.install_plugin("example/echo", release())
    package = packages + "/api-package"
    inputs = {"workflowKey": "main", "parameters": 1e23}
    prepared = client.post(package + "/prepare", json=inputs)
    assert prepared.status_code == 200 and prepared.json()["ready"]
    stored = client.get(package).json()
    assert stored["definition"]["workflows"]["main"]["inputSchema"]["multipleOf"] == 10**23
    workflow["inputSchema"]["multipleOf"] = 10**23
    again = client.post(packages, json={"manifestSource": json.dumps(document)})
    assert again.json()["packageHash"] == stored["packageHash"]
    invalid = {**inputs, "parameters": 10**23 - 1}
    assert client.post(package + "/prepare", json=invalid).status_code == 422
    launched = client.post(
        package + "/launches", json={**inputs, "bindingToken": prepared.json()["bindingToken"]}
    )
    assert launched.status_code == 201
    run_id = launched.json()["id"]
    reuse = client.get(f"/api/runs/{run_id}/reuse").json()
    assert reuse["parameters"] == 10**23
    draft = {
        "revision": 0,
        "name": "Large number",
        "launchId": "large",
        "packageKey": "api-package",
        "packageHash": stored["packageHash"],
        **inputs,
    }
    for _ in range(2):
        assert client.put("/api/task-drafts/large", json=draft).json()["revision"] == 1


@pytest.mark.parametrize(
    ("submitted", "browser"),
    [(1e23, 1e23), (-0.0, 0), (12.0, 12), (0.25, 0.25)],
)
def test_rerun_accepts_review_of_the_same_number_after_browser_roundtrip(
    platform, submitted, browser
):
    client, store, _ = platform
    revision = publish(client, "number")
    store.install_plugin("example/echo", release())
    package = "/api/workflow-packages/api-package"
    inputs = {"workflowKey": "main", "parameters": [submitted]}
    launched = client.post(package + "/launches", json=inputs)
    assert launched.status_code == 201
    run_id = launched.json()["id"]
    reuse = client.get(f"/api/runs/{run_id}/reuse").json()
    expected = 10**23 if submitted == 1e23 else submitted
    assert reuse["parameters"] == [expected] and reuse["packageHash"] == revision
    # JSON.stringify in the browser sends the stored integer in exponent notation.
    review = client.post(
        package + "/prepare",
        json={
            **inputs,
            "parameters": [browser],
            "executionOptions": reuse["executionOptions"],
            "revisionHash": reuse["packageHash"],
            "sourceRunId": run_id,
        },
    ).json()
    rerun = client.post(
        f"/api/runs/{run_id}/rerun",
        json={"launchId": "repeat-large", "bindingToken": review["bindingToken"]},
    )
    assert rerun.status_code == 201, rerun.text
    assert rerun.json()["origin"]["sourceRunId"] == run_id
    assert rerun.json()["id"] != run_id
    assert store.get_run(rerun.json()["id"]).spec.parameters == [expected]


def test_decimal_review_and_replay_still_require_the_same_launch_intent(platform):
    client, store, _ = platform
    publish(client, "number")
    store.install_plugin("example/echo", release())
    package = "/api/workflow-packages/api-package"
    inputs = {"workflowKey": "main", "parameters": [1e23, -0.0, 12.0, 0.25]}
    reviewed = client.post(package + "/prepare", json=inputs).json()
    request = {
        **inputs,
        "parameters": [10**23, 0, 12, 0.25],
        "launchId": "decimal-replay",
        "bindingToken": reviewed["bindingToken"],
    }
    changed = {**request, "parameters": [10**23 - 1, 0, 12, 0.25]}
    rejected = client.post(package + "/launches", json=changed)
    assert rejected.status_code == 409 and rejected.json()["code"] == "binding_changed"
    assert not store.list_runs()
    accepted = client.post(package + "/launches", json=request)
    assert accepted.status_code == 201, accepted.text
    run_id = accepted.json()["id"]
    store.set_plugin_enabled("example/echo", False)
    replay = client.post(package + "/launches", json={**request, **inputs})
    assert replay.status_code == 201 and replay.json()["id"] == run_id
    for different in (changed, {**request, "parameters": [10**23, False, 12, 0.25]}):
        conflict = client.post(package + "/launches", json=different)
        assert conflict.status_code == 409 and conflict.json()["code"] == "launch_identity_conflict"
    wrong_origin = client.post(
        f"/api/runs/{run_id}/reuse",
        json={
            "parameters": inputs["parameters"],
            "launchId": request["launchId"],
            "executionOptions": {},
        },
    )
    assert (
        wrong_origin.status_code == 409
        and wrong_origin.json()["code"] == "launch_identity_conflict"
    )
    assert len(store.list_runs()) == len(store.pending_commands()) == 1


def test_preexisting_exponent_digest_replays_without_rewriting_history(platform):
    client, store, _ = platform
    spec = ResolvedRunSpec(
        run_id="before",
        package_key="old",
        workflow_key="main",
        package_hash="frozen",
        definition={},
        plan={},
        parameters={"items": [1e23]},
        core_artifact="old",
        deadline=datetime.now(UTC),
    ).model_dump(mode="json", by_alias=True)
    intent = {k: spec[k] for k in ("packageKey", "workflowKey", "parameters", "origin")}
    digest = canonical_digest(intent)
    with store.session_factory() as session, session.begin():
        session.add(
            RunRow(
                id="before",
                launch_id="original",
                launch_digest=digest,
                spec=spec,
                status="succeeded",
                created_at=datetime.now(UTC),
            )
        )
    path = "/api/workflow-packages/old/launches"
    payload = {"workflowKey": "main", "launchId": "original"}
    for amount in (10**23, 1e23):
        replay = client.post(path, json={**payload, "parameters": {"items": [amount]}})
        assert replay.status_code == 201 and replay.json()["id"] == "before"
    conflict = client.post(path, json={**payload, "parameters": {"items": [10**23 + 1]}})
    assert conflict.status_code == 409 and conflict.json()["code"] == "launch_identity_conflict"
    with store.session_factory() as session:
        original = session.get(RunRow, "before")
        assert original.launch_digest == digest and original.spec["parameters"] == {
            "items": [10**23]
        }
    assert not store.pending_commands()
