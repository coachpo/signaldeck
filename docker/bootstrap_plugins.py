"""Install missing local plugin descriptors through Core's public HTTP boundary."""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request
from pathlib import Path


def request(url: str, *, payload: object | None = None) -> dict:
    headers = {"Content-Type": "application/json"}
    body = json.dumps(payload).encode() if payload is not None else None
    with urllib.request.urlopen(
        urllib.request.Request(url, data=body, headers=headers), timeout=5
    ) as response:
        return json.loads(response.read(4 * 1024 * 1024))


def failure(exc: BaseException) -> str:
    """Name a failure without echoing descriptors, response bodies or endpoint details."""
    if isinstance(exc, urllib.error.HTTPError):
        try:
            code = json.loads(exc.read(64 * 1024)).get("code")
        except (OSError, ValueError, AttributeError):
            code = None
        valid = isinstance(code, str) and code.replace("_", "").isalnum() and len(code) <= 64
        return f"HTTP {exc.code} {code}" if valid else f"HTTP {exc.code}"
    return type(exc).__name__


def main() -> None:
    api = os.environ.get("SIGNALDECK_API_URL", "http://app:8000/api").rstrip("/")
    enabled = set(os.environ.get("SIGNALDECK_PLUGINS", "").split(","))
    defaults = json.loads(Path(__file__).with_name("plugin-defaults.json").read_text())
    try:
        installed = {
            item["pluginId"]: item for item in request(api + "/plugins")["items"]
        }
        resources = {
            item["resourceId"] for item in request(api + "/resources")["items"]
        }
    except Exception as exc:
        print(
            f"Plugin bootstrap skipped: Core API unavailable ({failure(exc)}); "
            "existing configuration retained"
        )
        return
    for plugin in defaults:
        if plugin["profile"] not in enabled:
            continue
        previous = installed.get(plugin["pluginId"])
        refresh = os.environ.get("SIGNALDECK_BOOTSTRAP_REFRESH") == "1"
        release = previous["release"] if previous else None
        if previous and not refresh:
            print("Existing plugin configuration retained: " + plugin["pluginId"])
        else:
            release, reason = None, ""
            for attempt in range(10):
                try:
                    release = request(plugin["descriptorUrl"])
                    break
                except Exception as exc:
                    reason = failure(exc)
                    if attempt < 9:
                        time.sleep(1)
            if release is None:
                print(f"Plugin unavailable; Core remains usable: {plugin['pluginId']} ({reason})")
                continue

        try:
            if release["pluginId"] != plugin["pluginId"]:
                raise ValueError("Plugin descriptor identity mismatch")
            if previous is None or refresh:
                request(
                    api + "/plugins",
                    payload={
                        "release": release,
                        "enabled": previous["enabled"] if previous else True,
                    },
                )
            for resource in plugin["resources"]:
                if resource["resourceId"] not in resources:
                    request(api + "/resources", payload=resource)
                    resources.add(resource["resourceId"])
            print("Local plugin defaults ready: " + plugin["pluginId"])
        except Exception as exc:
            print(f"Plugin configuration rejected: {plugin['pluginId']} ({failure(exc)})")


if __name__ == "__main__":
    main()
