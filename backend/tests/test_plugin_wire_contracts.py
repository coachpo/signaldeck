"""Publication keeps constraints observable at the same wire validation boundary."""

import asyncio
import json
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from pydantic import BaseModel, ConfigDict, Field

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "plugins" / "runtime"))

from plugin_runtime.serialization import input_contract, model_wire_schema  # noqa: E402
from plugin_runtime.server import application, obj, release, tool  # noqa: E402
from plugin_runtime.wire_validation import WireValidator  # noqa: E402

from app.application.tool_gateway import ToolGateway  # noqa: E402
from app.domain.schema_contract import (  # noqa: E402
    DomainValidationError,
    validate_schema,
    validate_value,
)
from app.domain.tool_contracts import (  # noqa: E402
    PluginRelease,
    ToolCatalog,
    ToolInvocationContext,
    canonical_digest,
)
from app.infrastructure.mcp_transport import EmptySecretResolver, McpToolTransport  # noqa: E402
from tests.test_platform_api import platform_environment, source  # noqa: E402
from tests.test_tool_gateway_target import Evidence, context  # noqa: E402


class LimitedOutput(BaseModel):
    values: list[int] = Field(min_length=2, max_length=3)


def test_frozen_tool_digest_preserves_prior_integral_float_spelling():
    shape = obj({"weight": {"type": "number", "minimum": 0.0, "maximum": 12.0}})
    tools = [tool("example/echo", "weight", shape, shape, "Weight")]
    previous = release("example/echo", "1.0", "http://plugin.test/mcp/", tools, [])
    previous["tools"] = tools
    previous["contractDigest"] = canonical_digest(tools)
    frozen = PluginRelease.from_snapshot(previous)
    assert frozen.contract_digest == previous["contractDigest"]
    assert PluginRelease.model_validate(previous) == frozen


def test_install_original_release_numbers_and_reject_lossy_submission(session_factory, tmp_path):
    shape = obj(
        {
            "ratio": {"type": "number", "minimum": 0.0, "maximum": 12.0},
            "exact": {"type": "integer", "const": 10**23 + 1},
        }
    )
    tools = [tool("example/echo", "copy", shape, shape, "Copy text")]
    original = release("example/echo", "1.0", "http://plugin.test/mcp/", tools, [])
    original.update(tools=tools, contractDigest=canonical_digest(tools))
    for client, store, _ in platform_environment(session_factory, tmp_path, inline_threshold=4096):
        lossy = json.loads(json.dumps(original))
        properties = lossy["tools"][0]["inputSchema"]["properties"]
        properties["ratio"]["minimum"] = 0
        properties["exact"]["const"] = 10**23
        refused = client.post("/api/plugins", json={"release": lossy, "enabled": False})
        assert refused.status_code == 422 and store.list_plugins() == []
        installed = client.post(
            "/api/plugins",
            content=json.dumps({"release": original, "enabled": False}),
            headers={"content-type": "application/json"},
        )
        assert installed.status_code == 200 and not installed.json()["enabled"]
        saved = store.get_plugin_release(original["pluginId"], original["artifactDigest"])
        assert PluginRelease.from_snapshot(saved).contract_digest == original["contractDigest"]
        assert saved["tools"][0]["inputSchema"]["properties"]["exact"]["const"] == 10**23 + 1


@pytest.mark.parametrize("browser", [False, True])
def test_published_decimal_contract_survives_plugin_installation(
    session_factory, tmp_path, browser
):
    for client, store, _ in platform_environment(session_factory, tmp_path, inline_threshold=4096):
        shape = obj({"text": {"type": "string"}}, ["text"])
        definition = tool("example/echo", "copy", shape, shape, "Copy text")
        scale = obj(
            {
                "scale": {"type": "number", "minimum": -0.0, "multipleOf": 1e23},
                "limit": {"type": "number", "maximum": 12.0},
            }
        )
        tools = [definition, tool("example/echo", "scale", scale, scale, "Scale")]
        binding = release("example/echo", "1.0", "http://plugin.test/mcp/", tools, [])
        descriptor = PluginRelease.model_validate(binding).model_dump(mode="json", by_alias=True)
        if browser:
            # A client that reserializes its input can send equivalent numbers as exponents.
            posted = json.loads(
                subprocess.check_output(
                    [
                        "node",
                        "-e",
                        "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(0,'utf8'))))",
                    ],
                    input=json.dumps(binding).encode(),
                )
            )
            installed = client.post("/api/plugins", json={"release": posted, "enabled": False})
            assert installed.status_code == 200, installed.text
            assert installed.json()["enabled"] is False
            assert installed.json()["release"]["contractDigest"] == binding["contractDigest"]
            posted["tools"][1]["inputSchema"]["properties"]["limit"]["maximum"] = 13
            assert client.post("/api/plugins", json={"release": posted}).status_code == 422
            assert (
                client.patch("/api/plugins/example/echo", json={"enabled": True}).status_code == 200
            )
        else:
            store.install_plugin("example/echo", descriptor)
        packages = "/api/workflow-packages"
        assert client.post(packages, json={"manifestSource": source()}).status_code == 201
        inputs = {"workflowKey": "main", "parameters": {"text": "test"}}
        prepared = client.post(packages + "/api-package/prepare", json=inputs).json()
        assert prepared["ready"], prepared["issues"]
        response = client.post(
            packages + "/api-package/launches",
            json={**inputs, "bindingToken": prepared["bindingToken"]},
        )
        assert response.status_code == 201
        spec = client.get(f"/api/runs/{response.json()['id']}").json()["spec"]
        frozen = PluginRelease.model_validate(spec["pluginReleases"][0])
        assert frozen.contract_digest == binding["contractDigest"]


@pytest.mark.parametrize("extra", [None, "input", "output"])
def test_implicit_object_closure_matches_catalog_and_rejects_extra_fields(extra):
    async def scenario():
        shape = {
            "type": "object",
            "properties": {
                "rows": {
                    "type": "array",
                    "items": {
                        "$schema": "https://json-schema.org/draft/2020-12/schema",
                        "type": "object",
                    },
                }
            },
        }
        definition = tool("example/record", "copy", shape, shape, "Copy records")
        binding = release("example/record", "1.0", "http://plugin.test/mcp/", [definition], [])
        frozen = PluginRelease.model_validate(binding)
        calls = []

        def execute(_name, arguments, _context):
            calls.append(arguments)
            return {"rows": [{"extra": True} if extra == "output" else {}]}

        app = application(binding, execute, lambda *_: {"status": "not_found"})
        context = ToolInvocationContext(
            run_id="run",
            node_id="step",
            invocation_id="assistant",
            operation_id="operation",
            deadline=datetime.now(UTC) + timedelta(seconds=30),
            tool_grants=(definition["toolId"],),
        )
        transport = McpToolTransport(EmptySecretResolver(), httpx.ASGITransport(app=app))
        arguments = {"rows": [{"extra": True} if extra == "input" else {}]}
        async with app.router.lifespan_context(app):
            result = await transport.execute(frozen, frozen.tools[0], arguments, context)
        assert calls == ([] if extra == "input" else [arguments])
        if extra is None:
            assert result.status == "succeeded" and result.output == arguments
        else:
            assert result.code == "plugin_operation_error" and result.output is None
        assert PluginRelease.model_validate(binding) == frozen

    asyncio.run(scenario())


def test_array_cardinality_survives_plugin_publication() -> None:
    schema = model_wire_schema(LimitedOutput)
    validate_schema(schema)
    validate_value(schema, {"values": [1, 2]})
    for value in ([], [1], [1, 2, 3, 4]):
        with pytest.raises(DomainValidationError):
            validate_value(schema, {"values": value})


def test_explicit_open_model_cannot_publish_a_false_closed_contract() -> None:
    class OpenOutput(BaseModel):
        model_config = ConfigDict(extra="allow")
        label: str

    with pytest.raises(ValueError, match="unsupported_wire_map"):
        model_wire_schema(OpenOutput)


def test_input_union_does_not_silently_select_its_first_alternative() -> None:
    with pytest.raises(ValueError, match="unsupported_input_union"):
        input_contract({"type": ["string", "number", "null"]})
    assert input_contract({"type": ["string", "null"], "maxLength": 10}) == {
        "type": "string",
        "maxLength": 10,
    }


@pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan")])
@pytest.mark.parametrize("constraints", [{}, {"multipleOf": 0.1}])
def test_wire_rejects_nonfinite_nested_numbers(value, constraints):
    item = {"type": "number", **constraints}
    schema = obj({"entries": {"type": "array", "items": item}, "marker": {"type": "null"}})
    validator = WireValidator(schema)
    assert validator.is_valid({"entries": [0.3, 1e308], "marker": None})
    assert not validator.is_valid({"entries": [0.3, value], "marker": None})


@pytest.mark.parametrize("marker", ["null", "1e309", "-1e309", "NaN"])
def test_raw_mcp_input_cannot_replace_overflow_with_null(marker):
    async def scenario():
        shape = obj({"marker": {"type": "null"}, "note": {"type": "string"}}, ["marker"])
        definition = tool("example/value", "store", shape, shape, "Store value", write=True)
        binding = release("example/value", "1", "http://plugin.test/mcp/", [definition], [])
        frozen = PluginRelease.model_validate(binding)
        calls = []

        def execute(_name, arguments, _context):
            calls.append(arguments)
            return arguments

        app = application(binding, execute, lambda *_: {"status": "not_found"})
        context = ToolInvocationContext(
            run_id="run",
            node_id="step",
            invocation_id="assistant",
            operation_id="operation",
            deadline=datetime.now(UTC) + timedelta(seconds=30),
            tool_grants=(definition["toolId"],),
        )
        asgi = httpx.ASGITransport(app=app)
        sent = []

        async def submit(request):
            if request.method == "POST":
                message = json.loads(request.content)
                if message.get("method") == "tools/call":
                    # Exercise the actual plugin HTTP decoder, not a pre-parsed float.
                    message["params"]["arguments"]["marker"] = "numeric_token"
                    raw = json.dumps(message).replace('"numeric_token"', marker)
                    sent.append(raw)
                    headers = request.headers.copy()
                    del headers["content-length"]
                    request = httpx.Request("POST", request.url, content=raw, headers=headers)
            return await asgi.handle_async_request(request)

        transport = McpToolTransport(EmptySecretResolver(), httpx.MockTransport(submit))
        arguments = {"marker": None, "note": "literal 1e309"}
        async with app.router.lifespan_context(app):
            result = await transport.execute(frozen, frozen.tools[0], arguments, context)
        assert len(sent) == 1
        if marker == "null":
            assert calls == [arguments]
            assert result.status == "succeeded" and result.output == arguments
        else:
            assert calls == []
            assert result.code == "plugin_operation_error" and result.output is None

    asyncio.run(scenario())


@pytest.mark.parametrize("marker", [None, float("inf"), float("-inf"), float("nan")])
def test_operation_receipt_cannot_turn_nonfinite_output_into_confirmed_null(marker):
    async def scenario():
        shape = obj({"entries": {"type": "array", "items": {"type": "null"}}}, ["entries"])
        definition = tool("example/value", "store", obj(), shape, "Store value", write=True)
        binding = release("example/value", "1", "http://plugin.test/mcp/", [definition], [])
        frozen = PluginRelease.model_validate(binding)
        invocation = context(frozen.tools[0])
        writes, lookups = [], []

        def execute(_name, _arguments, context):
            writes.append(context["operationId"])
            raise RuntimeError("Write reply lost")

        def query(operation_id, _resources, _grants):
            lookups.append(operation_id)
            entry = marker if len(lookups) == 1 else None
            return {"status": "succeeded", "output": {"entries": [entry]}}

        app = application(binding, execute, query)
        transport = McpToolTransport(EmptySecretResolver(), httpx.ASGITransport(app=app))
        evidence = Evidence()
        gateway = ToolGateway(ToolCatalog((frozen,)), transport, evidence)
        async with app.router.lifespan_context(app):
            result = await gateway.call(definition["toolId"], {}, invocation)
            assert writes == lookups == [invocation.operation_id]
            if marker is not None:
                assert result.status == "unknown" and result.output is None
                assert (await evidence.get_operation(invocation.operation_id)).result == result
                assert evidence.attempts[-1][2].code == "plugin_operation_error"
                result = await gateway.call(definition["toolId"], {}, invocation)
                assert lookups == [invocation.operation_id] * 2
            assert result.status == "succeeded" and result.output == {"entries": [None]}
            assert (await evidence.get_operation(invocation.operation_id)).result == result
            assert writes == [invocation.operation_id]

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("interval", "sent", "returned", "expected", "dispatched"),
    [
        (0.1, 0.3, 0.7, "succeeded", True),
        (0.1, 0.2, 0.7, "succeeded", True),
        (0.1, 0.31, 0.7, "unknown", False),
        (0.1, 0.2, 0.31, "unknown", True),
        (0.3, 1e20, 0.6, "unknown", False),
        (0.3, 0.6, 1e20, "unknown", True),
        (10**23, 1e23, 1e23, "succeeded", True),
        (10**23, 1e23, 2e23, "unknown", True),
        (10**23, 2e23, 1e23, "unknown", False),
        (None, 0.3, 0.7, "succeeded", True),
        (None, 0.3, float("inf"), "unknown", True),
        (None, 0.3, float("-inf"), "unknown", True),
        (None, 0.3, float("nan"), "unknown", True),
    ],
)
def test_decimal_steps_across_core_and_plugin_http(interval, sent, returned, expected, dispatched):
    async def scenario():
        step = {
            "type": "number",
            "$schema": "https://json-schema.org/draft/2020-12/schema",
        }
        if interval is not None:
            step["multipleOf"] = interval
        if interval == 10**23:
            step["const"] = interval
        shape = obj({"entries": {"type": "array", "items": step}}, ["entries"])
        definition = tool("example/scale", "convert", shape, shape, "Convert test values")
        binding = release("example/scale", "1.0", "http://plugin.test/mcp/", [definition], [])
        frozen = PluginRelease.model_validate(binding)
        calls = []

        def execute(name, arguments, _context):
            calls.append((name, arguments))
            return {"entries": [returned]}

        app = application(binding, execute, lambda *_: {"status": "not_found"})
        context = ToolInvocationContext(
            run_id="run",
            node_id="step",
            invocation_id="assistant",
            operation_id="operation",
            deadline=datetime.now(UTC) + timedelta(seconds=30),
            tool_grants=(definition["toolId"],),
        )
        transport = McpToolTransport(EmptySecretResolver(), httpx.ASGITransport(app=app))
        arguments = {"entries": [sent]}
        async with app.router.lifespan_context(app):
            result = await transport.execute(frozen, frozen.tools[0], arguments, context)
        assert calls == ([(definition["toolId"], arguments)] if dispatched else [])
        assert result.status == expected
        if expected == "succeeded":
            assert result.output == {"entries": [returned]}
        else:
            assert result.code == "plugin_operation_error" and result.output is None

    asyncio.run(scenario())
