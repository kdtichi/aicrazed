import http.client
import json
import os
import tempfile
import threading
import unittest

from admin import datastore
from admin.server import AdminConfig, make_preview_server, make_server
from tests.helpers import git, make_repo, sample_data

TOKEN = "test-token"


class ServerTestCase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.work, _ = make_repo(self.tmp.name)
        self.data_path = os.path.join(self.work, "data", "brands.json")
        datastore.write_atomic(self.data_path, sample_data())
        git(self.work, "add", ".")
        git(self.work, "commit", "-m", "add sample data")
        self.build_marker = os.path.join(self.work, "built.txt")
        config = AdminConfig(
            root=self.work,
            token=TOKEN,
            build_cmd=["/bin/sh", "-c", "echo built > built.txt && echo done"],
        )
        self.server = make_server(config, port=0)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)

    def call(self, method, path, body=None, headers=None, token=True, host=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        sent = {"Content-Type": "application/json"} if body is not None else {}
        if token:
            sent["X-Admin-Token"] = TOKEN
        if host:
            sent["Host"] = host
        sent.update(headers or {})
        payload = json.dumps(body) if body is not None and not isinstance(body, bytes) else body
        conn.request(method, path, body=payload, headers=sent)
        response = conn.getresponse()
        raw = response.read()
        conn.close()
        try:
            return response.status, json.loads(raw), response
        except ValueError:
            return response.status, raw, response

    def load_current(self):
        status, payload, _ = self.call("GET", "/api/data")
        self.assertEqual(status, 200)
        return payload


class PageAndSecurityTest(ServerTestCase):
    def test_index_page_embeds_the_token_and_locks_down_the_browser(self):
        status, raw, response = self.call("GET", "/", token=False)
        self.assertEqual(status, 200)
        self.assertIn(TOKEN, raw.decode("utf-8"))
        self.assertIn("default-src 'self'", response.getheader("Content-Security-Policy"))
        self.assertEqual(response.getheader("X-Frame-Options"), "DENY")

    def test_api_requires_the_token(self):
        self.assertEqual(self.call("GET", "/api/data", token=False)[0], 403)
        self.assertEqual(self.call("GET", "/api/data", headers={"X-Admin-Token": "wrong"}, token=False)[0], 403)

    def test_unexpected_host_header_is_refused(self):
        self.assertEqual(self.call("GET", "/", token=False, host="evil.example")[0], 403)
        self.assertEqual(self.call("GET", "/api/data", host="evil.example:%d" % self.port)[0], 403)

    def test_writes_require_json_content_type(self):
        status, _, _ = self.call("PUT", "/api/data", body=b"{}", headers={"Content-Type": "text/plain"})
        self.assertEqual(status, 415)

    def test_oversized_body_is_refused(self):
        big = b"{" + b" " * (2 * 1024 * 1024 + 10) + b"}"
        status, _, _ = self.call("PUT", "/api/data", body=big)
        self.assertEqual(status, 413)

    def test_unknown_paths_are_404(self):
        self.assertEqual(self.call("GET", "/api/nothing")[0], 404)
        self.assertEqual(self.call("GET", "/static/../server.py", token=False)[0], 404)
        self.assertEqual(self.call("GET", "/static/admin.js", token=False)[0] in (200, 404), True)

    def test_bad_json_is_400(self):
        status, _, _ = self.call("PUT", "/api/data", body=b"{not json")
        self.assertEqual(status, 400)


class DataApiTest(ServerTestCase):
    def test_get_data_returns_data_hash_and_options(self):
        payload = self.load_current()
        self.assertEqual(payload["data"]["brands"][0]["slug"], "alpha")
        self.assertTrue(payload["hash"])
        self.assertIn("chat", payload["options"]["chatTypes"])

    def test_validate_reports_errors_without_saving(self):
        payload = self.load_current()
        data = payload["data"]
        data["brands"][0]["phone"] = "nope"
        status, report, _ = self.call("POST", "/api/validate", body={"data": data})
        self.assertEqual(status, 200)
        self.assertTrue(report["errors"])
        self.assertEqual(self.load_current()["data"]["brands"][0]["phone"], "1-800-555-0100")

    def test_save_valid_changes_and_rebuild(self):
        payload = self.load_current()
        data = payload["data"]
        data["brands"][0]["phoneNote"] = "Weekdays only."
        status, result, _ = self.call("PUT", "/api/data", body={"data": data, "hash": payload["hash"]})
        self.assertEqual(status, 200)
        self.assertTrue(result["build"]["ok"])
        self.assertTrue(os.path.exists(self.build_marker))
        self.assertEqual(self.load_current()["data"]["brands"][0]["phoneNote"], "Weekdays only.")

    def test_save_invalid_is_422_and_nothing_changes(self):
        payload = self.load_current()
        data = payload["data"]
        data["brands"][0]["chatUrl"] = "http://insecure.example"
        status, result, _ = self.call("PUT", "/api/data", body={"data": data, "hash": payload["hash"]})
        self.assertEqual(status, 422)
        self.assertTrue(result["errors"])
        self.assertFalse(os.path.exists(self.build_marker))

    def test_stale_hash_is_409(self):
        payload = self.load_current()
        with open(self.data_path, "a", encoding="utf-8") as f:
            f.write(" ")
        status, _, _ = self.call("PUT", "/api/data", body={"data": payload["data"], "hash": payload["hash"]})
        self.assertEqual(status, 409)


class StatusAndPublishTest(ServerTestCase):
    def test_status_reports_changes_summary(self):
        payload = self.load_current()
        data = payload["data"]
        data["brands"][0]["phoneNote"] = "Changed."
        self.call("PUT", "/api/data", body={"data": data, "hash": payload["hash"]})
        status, info, _ = self.call("GET", "/api/status")
        self.assertEqual(status, 200)
        self.assertTrue(info["git"]["dataChanged"])
        self.assertEqual(info["summary"]["brandsChanged"], ["alpha"])
        self.assertTrue(info["defaultMessage"])

    def test_publish_needs_explicit_confirmation(self):
        status, _, _ = self.call("POST", "/api/publish", body={"message": "Update"})
        self.assertEqual(status, 400)

    def test_publish_commits_and_pushes_the_data_file(self):
        payload = self.load_current()
        data = payload["data"]
        data["brands"][0]["phoneNote"] = "Changed."
        self.call("PUT", "/api/data", body={"data": data, "hash": payload["hash"]})
        status, result, _ = self.call("POST", "/api/publish", body={"message": "Update Alpha note", "confirm": True})
        self.assertEqual(status, 200, result)
        self.assertTrue(result["ok"])

    def test_publish_with_nothing_to_publish_is_409(self):
        status, _, _ = self.call("POST", "/api/publish", body={"message": "x", "confirm": True})
        self.assertEqual(status, 409)


class PreviewServerTest(unittest.TestCase):
    def test_serves_files_only_from_the_site_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            dist = os.path.join(tmp, "dist")
            os.makedirs(dist)
            with open(os.path.join(dist, "index.html"), "w", encoding="utf-8") as f:
                f.write("<h1>preview</h1>")
            with open(os.path.join(tmp, "secret.txt"), "w", encoding="utf-8") as f:
                f.write("secret")
            server = make_preview_server(dist, port=0)
            port = server.server_address[1]
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            conn.request("GET", "/")
            self.assertEqual(conn.getresponse().status, 200)
            conn.close()
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=10)
            conn.request("GET", "/../secret.txt")
            self.assertEqual(conn.getresponse().status, 404)
            conn.close()


if __name__ == "__main__":
    unittest.main()
