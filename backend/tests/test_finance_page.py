"""The Finance page runs against the real plugin service and isolated records."""

import os
import socket
import subprocess
import threading
import time
from pathlib import Path

import uvicorn
from fastapi.testclient import TestClient

from tests.test_independent_plugins import finance_app

ROOT = Path(__file__).resolve().parents[2]
PAGE_TESTS = ROOT / "plugins/finance/tests"


def test_format_editing_and_error_messages():
    subprocess.run(["node", str(PAGE_TESTS / "authoring.mjs")], check=True, timeout=60)


def test_finance_page_in_browser(database_url):
    subprocess.run(["pnpm", "build:plugin-ui"], cwd=ROOT / "frontend", check=True, timeout=120)
    app = finance_app(database_url)
    with TestClient(app) as client:
        client.post(
            "/api/templates",
            json={
                "name": "研究格式",
                "content": (
                    "<!-- input: company | 公司名称 | required -->\n"
                    "<!-- input: notes | 补充说明 | optional -->\n"
                    "# {{inputs.company}}\n{{inputs.notes}}"
                ),
            },
        )
        for index in range(19):
            client.post(
                "/api/reports",
                json={"name": f"Report {index:02d}", "content": "Historical evidence"},
            )
        app.state.execute(
            "signaldeck/finance/reports_create",
            {"name": "任务生成结果", "content": "任务保存的原始正文。"},
            {
                "operationId": "browser-private-operation",
                "runId": "browser-private-run",
                "nodeId": "browser-private-node",
                "invocationId": "browser-private-invocation",
            },
        )
        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        server = uvicorn.Server(uvicorn.Config(app, log_level="error", lifespan="off"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.02)
            assert server.started
            subprocess.run(
                ["node", str(PAGE_TESTS / "browser.mjs")],
                env={**os.environ, "FINANCE_TEST_URL": f"http://127.0.0.1:{port}/"},
                check=True,
                timeout=120,
            )
        finally:
            server.should_exit = True
            thread.join(timeout=10)
            sock.close()
    app.state.engine.dispose()
