"""Plugin registration reports why a plugin was skipped without printing its configuration."""

import contextlib
import io
import json
import os
import unittest
import urllib.error
from unittest import mock

import bootstrap_plugins


def http_error(status, body):
    return urllib.error.HTTPError(
        "http://app:8000/api/plugins", status, "error", {}, io.BytesIO(json.dumps(body).encode())
    )


class BootstrapTests(unittest.TestCase):
    def run_bootstrap(self, responses):
        def request(url, *, payload=None):
            response = responses(url, payload)
            if isinstance(response, BaseException):
                raise response
            return response

        output = io.StringIO()
        with (
            mock.patch.dict(os.environ, {"SIGNALDECK_PLUGINS": "notes"}, clear=False),
            mock.patch.object(bootstrap_plugins, "request", request),
            mock.patch.object(bootstrap_plugins.time, "sleep", lambda _: None),
            contextlib.redirect_stdout(output),
        ):
            bootstrap_plugins.main()
        return output.getvalue()

    def test_rejected_registration_names_the_api_error_code_only(self):
        descriptor = {"pluginId": "example/notes", "settings": {"apiToken": "configured-value"}}

        def responses(url, payload):
            if url.endswith("/api/plugins") and payload is None:
                return {"items": []}
            if url.endswith("/api/resources") and payload is None:
                return {"items": []}
            if url.endswith("/release"):
                return descriptor
            return http_error(409, {"code": "release_conflict", "details": [descriptor]})

        output = self.run_bootstrap(responses)
        self.assertIn("Plugin configuration rejected: example/notes (HTTP 409 release_conflict)", output)
        self.assertNotIn("configured-value", output)

    def test_unavailable_plugin_and_api_name_the_failure_kind(self):
        def plugin_offline(url, payload):
            if url.endswith("/release"):
                return urllib.error.URLError("connection refused")
            return {"items": []}

        self.assertIn(
            "Plugin unavailable; Core remains usable: example/notes (URLError)",
            self.run_bootstrap(plugin_offline),
        )
        self.assertIn(
            "Plugin bootstrap skipped: Core API unavailable (HTTP 503)",
            self.run_bootstrap(lambda url, payload: http_error(503, {"detail": "starting"})),
        )


if __name__ == "__main__":
    unittest.main()
