"""Notes reads preserve immutable records and use literal, collection-scoped cursors."""

import asyncio
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from temporalio.exceptions import ApplicationError

from app.domain.tool_contracts import PluginRelease
from app.infrastructure.mcp_transport import McpToolTransport
from app.infrastructure.temporal_agent import FrozenToolset
from tests.test_independent_plugins import descriptor, invocation, notes_app


def test_long_model_operation_is_queryable_and_replays_one_note(database_url):
    class Headers:
        async def resolve(self, plugin_id, resources):
            return {}

    async def scenario(app):
        release = PluginRelease.model_validate(descriptor(app))
        create = next(t for t in release.tools if t.tool_id == "example/notes/create")
        transport = McpToolTransport(Headers(), httpx.ASGITransport(app=app))
        deps = invocation(create.tool_id)
        node = "n" * 120
        deps.update(
            nodeId=node,
            invocationId=f"{deps['runId']}:{node}:agent:1",
            toolAliases={"save": create.tool_id},
            agent={"tools": [create.tool_id], "resources": ["notes-workspace"]},
            resourceBindings={
                "notes-workspace": {"pluginId": release.plugin_id, "scope": {"collection": "test"}}
            },
        )
        contexts = []

        async def invoke(_bindings, tool_id, arguments, context):
            assert tool_id == create.tool_id
            contexts.append(context)
            return await transport.execute(release, create, arguments, context)

        tools = FrozenToolset(invoke)
        ctx = SimpleNamespace(deps=deps, run_step=1, tool_call_id="call-" + "x" * 80)
        payload = {"title": "Long operation", "text": "confirmed"}
        async with app.router.lifespan_context(app):
            first = await tools.call_tool("save", payload, ctx, None)
            assert first["id"] == contexts[0].operation_id and len(first["id"]) <= 200
            receipt = await transport.query(release, create, contexts[0])
            assert receipt.status == "succeeded" and receipt.output == first
            assert await tools.call_tool("save", payload, ctx, None) == first
            with pytest.raises(ApplicationError, match="plugin_operation_error"):
                await tools.call_tool("save", {**payload, "text": "conflict"}, ctx, None)
            ctx.tool_call_id += "b"
            second = await tools.call_tool("save", payload, ctx, None)
            assert first["id"] != second["id"]
            with app.state.engine.connect() as connection:
                assert connection.scalar(text("SELECT count(*) FROM notes")) == 2
                assert connection.scalar(text("SELECT count(*) FROM plugin_operations")) == 2

    app = notes_app(database_url)
    try:
        asyncio.run(scenario(app))
    finally:
        app.state.engine.dispose()


def test_notes_workspace_literal_search_pagination_and_encoded_identity(database_url):
    app = notes_app(database_url)
    create = "example/notes/create"
    special = " /?#&+%_中文" + "x" * 180
    with TestClient(app) as client:
        for index in range(45):
            app.state.execute(
                create,
                {"title": f"Note {index}", "text": "literal %_\\ content"},
                invocation(create, f"note-{index:03}"),
            )
        context = invocation(create, special)
        context["resourceBindings"]["notes-workspace"]["collection"] = "separate"
        saved = app.state.execute(
            create,
            {"title": "Special identity", "text": "<script>not executable</script>"},
            context,
        )
        with app.state.engine.connect() as connection:
            before = connection.execute(text("SELECT count(*) FROM plugin_operations")).scalar()
        assert client.get("/api/collections").json() == {
            "collections": [
                {"name": "research", "count": 45},
                {"name": "separate", "count": 1},
            ]
        }
        ids = []
        after = None
        while True:
            params = {"collection": "research", "query": "%_\\", "limit": 20}
            if after is not None:
                params["after"] = after
            response = client.get("/api/notes", params=params)
            assert response.status_code == 200
            data = response.json()
            ids.extend(note["id"] for note in data["notes"])
            after = data["nextCursor"]
            if after is None:
                break
        assert ids == [f"note-{index:03}" for index in range(45)]
        assert (
            client.get("/api/notes", params={"collection": "separate", "query": "%"}).json()[
                "notes"
            ]
            == []
        )
        assert client.get("/api/note", params={"id": special}).json() == saved
        assert client.get("/api/note", params={"id": "unknown"}).status_code == 404
        assert (
            client.get("/api/notes", params={"collection": "research", "limit": 51}).status_code
            == 422
        )
        assert client.get("/").status_code == 200
        assert client.get("/assets/app.js").status_code == 200
        assert client.delete("/api/note", params={"id": special}).status_code == 405
        with app.state.engine.connect() as connection:
            assert connection.execute(text("SELECT count(*) FROM notes")).scalar() == 46
            assert (
                connection.execute(text("SELECT count(*) FROM plugin_operations")).scalar()
                == before
            )
    app.state.engine.dispose()


def test_notes_link_is_frozen_and_old_release_has_no_implicit_link(database_url):
    from copy import deepcopy

    from app.application.result_projection import project_result
    from app.domain.tool_contracts import PluginRelease, tool_contract_digest
    from tests.test_result_declarations import evidence, run_fixture

    app = notes_app(database_url)
    binding = descriptor(app)
    release = PluginRelease.model_validate(binding)
    run = run_fixture()
    sections = run.spec.definition["workflows"]["main"]["presentation"]["sections"]
    sections[1].update(toolId="example/notes/create", linkKey="note")
    unusual = " /?#&+%_中文" + "x" * 180
    run.spec.plugin_releases = [deepcopy(binding)]
    run.evidence = [
        evidence("node", {"text": "Saved body"}),
        evidence(
            "tool",
            {
                "id": unusual,
                "text": "Saved body",
                "collection": "research",
                "title": "Saved",
            },
            tool_id="example/notes/create",
            operation_id=unusual,
        ),
    ]
    link = project_result(run).sections[1]
    assert parse_qs(urlparse(link.href).query) == {"noteId": [unusual]}
    # A catalog upgrade cannot mutate a run's release snapshot.
    binding["pageUrl"] = "https://unrelated.invalid/"
    assert project_result(run).sections[1].href == link.href
    legacy_tools = tuple(tool.model_copy(update={"result_links": ()}) for tool in release.tools)
    legacy = release.model_copy(
        update={
            "tools": legacy_tools,
            "page_url": None,
            "ui": None,
            "contract_digest": tool_contract_digest(legacy_tools),
        }
    )
    old_run = run.model_copy(deep=True)
    old_run.spec.plugin_releases = [legacy.model_dump(mode="json", by_alias=True)]
    assert all(section.kind != "link" for section in project_result(old_run).sections)
    assert project_result(old_run).sections[0].value == "Saved body"
    assert project_result(run).sections[0].value == "Saved body"
    app.state.engine.dispose()


def test_notes_provenance_atomic_scope_and_explicit_filter(database_url):
    import pytest

    app = notes_app(database_url)
    create, search = "example/notes/create", "example/notes/search"
    with TestClient(app) as client:
        original = {"title": "Claim A", "text": "One", "sourceKind": "original"}
        app.state.execute(create, original, invocation(create, "original"))
        # Historical records have no sidecar; content never determines classification.
        with app.state.engine.begin() as connection:
            connection.execute(
                text(
                    "INSERT INTO notes (id, collection, title, text) "
                    "VALUES ('legacy', 'research', 'Summary', 'derived-looking text')"
                )
            )
        for index in range(3):
            found = app.state.execute(
                search, {"includeDerived": False}, invocation(search, f"search-{index}")
            )
            assert found["sourceNoteIds"] == ["legacy", "original"]
            args = {
                "title": "Summary",
                "text": "Both claims remain",
                "sourceKind": "derived",
                "sourceNoteIds": found["sourceNoteIds"],
            }
            context = invocation(create, f"derived-{index}")
            saved = app.state.execute(create, args, context)
            assert app.state.execute(create, args, context) == saved
            assert app.state.journal.query(context["operationId"])["output"] == saved
        app.state.execute(
            create,
            {**original, "title": "Claim B", "text": "Contradiction"},
            invocation(create, "new-original"),
        )
        assert app.state.execute(search, {"includeDerived": False}, invocation(search, "fresh"))[
            "sourceNoteIds"
        ] == ["legacy", "new-original", "original"]
        assert (
            len(
                app.state.execute(search, {"includeDerived": True}, invocation(search, "all"))[
                    "notes"
                ]
            )
            == 6
        )
        other = invocation(create, "other")
        other["resourceBindings"]["notes-workspace"]["collection"] = "private"
        app.state.execute(create, original, other)
        for index, sources in enumerate((["absent"], ["other"], ["original", "original"])):
            with pytest.raises(ValueError):
                app.state.execute(
                    create,
                    {
                        "title": "Invalid",
                        "text": "No write",
                        "sourceKind": "derived",
                        "sourceNoteIds": sources,
                    },
                    invocation(create, f"invalid-{index}"),
                )
            assert app.state.journal.query(f"invalid-{index}") == {"status": "not_found"}
            assert client.get("/api/note", params={"id": f"invalid-{index}"}).status_code == 404
        with pytest.raises(ValueError):
            app.state.execute(
                create,
                {**original, "sourceNoteIds": ["original"]},
                invocation(create, "original-with-sources"),
            )
        legacy = client.get("/api/note", params={"id": "legacy"}).json()
        assert legacy["sourceKind"] == "unclassified" and legacy["sourceNoteIds"] == []
        assert legacy["text"] == "derived-looking text"
        assert (
            len(
                client.get(
                    "/api/notes",
                    params={"collection": "research", "includeDerived": False},
                ).json()["notes"]
            )
            == 3
        )
        assert (
            len(
                client.get(
                    "/api/notes",
                    params={"collection": "research", "includeDerived": True},
                ).json()["notes"]
            )
            == 6
        )
        assert (
            client.get(
                "/api/notes",
                params={"collection": "research", "includeDerived": "invalid"},
            ).status_code
            == 422
        )
        with app.state.engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT count(*) FROM note_provenance WHERE note_id = 'legacy'")
                ).scalar()
                == 0
            )
    app.state.engine.dispose()


def test_notes_rolls_back_business_record_when_provenance_write_fails(database_url):
    import pytest
    from sqlalchemy.exc import IntegrityError

    app = notes_app(database_url)
    create = "example/notes/create"
    with TestClient(app) as client:
        with app.state.engine.begin() as connection:
            connection.execute(
                text("ALTER TABLE note_provenance ADD CONSTRAINT test_reject CHECK (false)")
            )
        with pytest.raises(IntegrityError):
            app.state.execute(
                create,
                {"title": "Atomic", "text": "Must roll back", "sourceKind": "original"},
                invocation(create, "rollback"),
            )
        assert client.get("/api/note", params={"id": "rollback"}).status_code == 404
        assert app.state.journal.query("rollback") == {"status": "not_found"}
        with app.state.engine.connect() as connection:
            assert connection.execute(text("SELECT count(*) FROM notes")).scalar() == 0
            assert connection.execute(text("SELECT count(*) FROM note_provenance")).scalar() == 0
    app.state.engine.dispose()
