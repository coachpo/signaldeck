"""The local stack publishes its credential-free entry points on loopback only."""

import json
import os
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def local_config(**overrides):
    # An empty env file keeps the repository's ignored .env, which may hold provider
    # credentials, out of the rendered configuration.
    result = subprocess.run(
        [
            "docker",
            "compose",
            "--env-file",
            os.devnull,
            "-f",
            str(ROOT / "docker-compose.yml"),
            "--profile",
            "finance",
            "--profile",
            "digital-oracle",
            "--profile",
            "notes",
            "config",
            "--format",
            "json",
        ],
        env={**{key: os.environ[key] for key in ("PATH", "HOME")}, **overrides},
        capture_output=True,
        text=True,
        check=False,
    )
    if result.returncode:
        raise AssertionError(result.stderr)
    return json.loads(result.stdout)["services"]


class LocalComposeTests(unittest.TestCase):
    def test_only_the_app_and_temporal_ui_are_published_on_loopback(self):
        for overrides in ({}, {"APP_PORT": "18080", "TEMPORAL_UI_PORT": "18233"}):
            services = local_config(**overrides)
            published = {
                name: service["ports"] for name, service in services.items() if service.get("ports")
            }
            with self.subTest(overrides=overrides):
                self.assertEqual(set(published), {"app", "temporal"})
                self.assertEqual([port["target"] for port in published["app"]], [8080])
                self.assertEqual([port["target"] for port in published["temporal"]], [8233])
                for ports in published.values():
                    self.assertEqual({port.get("host_ip") for port in ports}, {"127.0.0.1"})
                self.assertEqual(
                    published["app"][0]["published"], overrides.get("APP_PORT", "8080")
                )


if __name__ == "__main__":
    unittest.main()
