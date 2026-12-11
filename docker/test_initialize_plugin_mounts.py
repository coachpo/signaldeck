"""Protect retained plugin routing when application containers are recreated."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
from pathlib import Path

from initialize_plugin_mounts import merge_mounts


def registry(key="a", upstream="http://notes:8000"):
    return {
        "version": "signaldeck.pluginMounts/1",
        "mounts": [
            {
                "mountKey": key * 64,
                "pluginId": "example/notes",
                "artifactDigest": "sha256:" + key * 64,
                "upstream": upstream,
            }
        ],
    }


class MountInitializationTests(unittest.TestCase):
    def test_application_restart_keeps_exact_plugin_identity(self):
        previous = registry()
        self.assertEqual(merge_mounts(previous, registry()), previous)

    def test_new_release_keeps_old_route_with_an_independent_upstream(self):
        previous = registry()
        updated = merge_mounts(previous, registry("b", "http://notes-v2:8000"))
        self.assertEqual(updated["mounts"][0], previous["mounts"][0])
        self.assertEqual(len(updated["mounts"]), 2)

    def test_release_replacement_or_mount_rebinding_is_rejected(self):
        for replacement in (registry("b"), registry("a", "http://replacement:8000")):
            with self.subTest(replacement=replacement), self.assertRaises(ValueError):
                merge_mounts(registry(), replacement)

    def test_empty_selection_creates_registry_and_preserves_retained_routes(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plugin-mounts.json"
            env = {
                "PATH": os.environ["PATH"],
                "SIGNALDECK_PLUGINS": "",
                "SIGNALDECK_PLUGIN_MOUNTS_FILE": str(path),
            }
            command = [
                sys.executable,
                str(Path(__file__).with_name("initialize_plugin_mounts.py")),
            ]
            subprocess.run(command, env=env, check=True, capture_output=True)
            self.assertEqual(json.loads(path.read_text())["mounts"], [])
            path.write_text(json.dumps(registry()))
            subprocess.run(command, env=env, check=True, capture_output=True)
            self.assertEqual(json.loads(path.read_text()), registry())

    def test_unusable_descriptor_names_the_reason(self):
        import initialize_plugin_mounts

        descriptor = {
            "pluginId": "signaldeck/finance",
            "artifactDigest": "sha256:" + "c" * 64,
            "pageUrl": "http://localhost:8091/",
        }
        with tempfile.TemporaryDirectory() as directory:
            env = {
                "SIGNALDECK_PLUGINS": "finance",
                "SIGNALDECK_PLUGIN_MOUNTS_FILE": str(Path(directory) / "plugin-mounts.json"),
            }
            with (
                unittest.mock.patch.dict(os.environ, env),
                unittest.mock.patch.object(
                    initialize_plugin_mounts, "request", lambda url: descriptor
                ),
                self.assertRaises(SystemExit) as stopped,
            ):
                initialize_plugin_mounts.main()
        self.assertEqual(
            str(stopped.exception),
            "Plugin mounts not prepared: "
            "ValueError: Built descriptor does not expose its immutable mount",
        )


if __name__ == "__main__":
    unittest.main()
