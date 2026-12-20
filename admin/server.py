"""Local admin panel server. Binds to this computer only (127.0.0.1)."""
from __future__ import annotations

import argparse
import functools
import hmac
import json
import logging
import os
import secrets
import subprocess
import sys
import threading
import webbrowser
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, SimpleHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, Optional, Sequence, Tuple

from admin import datastore, gitops, validate

LOG = logging.getLogger("admin")
HOST = "127.0.0.1"
DEFAULT_PORT = 8765
MAX_BODY = 2 * 1024 * 1024
DRAIN_LIMIT = 8 * 1024 * 1024
BUILD_TIMEOUT = 120
TIMEZONES = ("America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles")
STATIC_FILES = {
    "admin.js": "text/javascript; charset=utf-8",
    "admin.css": "text/css; charset=utf-8",
}
SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; "
        "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    ),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
}
ADMIN_DIR = os.path.dirname(os.path.abspath(__file__))


@dataclass(frozen=True)
class AdminConfig:
    root: str
    token: str
    build_cmd: Sequence[str] = (sys.executable, "build/build.py")
    data_rel: str = "data/brands.json"

    @property
    def data_path(self) -> str:
        return os.path.join(self.root, self.data_rel)

    @property
    def dist_dir(self) -> str:
        return os.path.join(self.root, "dist")


class HttpError(Exception):
    def __init__(self, status: int, message: str, extra: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(message)
        self.status = status
        self.extra = extra or {}


def run_build(config: AdminConfig) -> Dict[str, Any]:
    try:
        result = subprocess.run(
            list(config.build_cmd), cwd=config.root, capture_output=True, text=True, timeout=BUILD_TIMEOUT
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "output": "The build took too long and was stopped."}
    output = (result.stdout + result.stderr).strip()
    return {"ok": result.returncode == 0, "output": output[-2000:]}


def _options() -> Dict[str, Any]:
    return {
        "chatTypes": list(validate.CHAT_TYPES),
        "hoursModes": list(validate.HOURS_MODES),
        "hoursDays": list(validate.HOURS_DAYS),
        "timezones": list(TIMEZONES),
        "issuesMin": validate.ISSUES_MIN,
        "issuesMax": validate.ISSUES_MAX,
    }


class Handler(BaseHTTPRequestHandler):
    server_version = "AicrazedAdmin"

    @property
    def config(self) -> AdminConfig:
        return self.server.config  # type: ignore[attr-defined]

    def log_message(self, format: str, *args: Any) -> None:
        LOG.info("%s %s", self.address_string(), format % args)

    # ---- plumbing -------------------------------------------------------

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        for name, value in SECURITY_HEADERS.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload: Any) -> None:
        self._send(status, json.dumps(payload).encode("utf-8"), "application/json")

    def _check_host(self) -> None:
        port = self.server.server_address[1]
        allowed = {"127.0.0.1:%d" % port, "localhost:%d" % port}
        if (self.headers.get("Host") or "").lower() not in allowed:
            raise HttpError(403, "Unexpected host.")

    def _check_token(self) -> None:
        sent = self.headers.get("X-Admin-Token") or ""
        if not hmac.compare_digest(sent.encode("utf-8"), self.config.token.encode("utf-8")):
            raise HttpError(403, "Missing or wrong admin token. Reload the page.")

    def _read_json(self) -> Dict[str, Any]:
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            raise HttpError(415, "Send JSON.")
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BODY:
            remaining = min(length, DRAIN_LIMIT)
            while remaining > 0:
                chunk = self.rfile.read(min(65536, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
            raise HttpError(413, "That request is too large.")
        try:
            body = json.loads(self.rfile.read(length).decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise HttpError(400, "The request was not valid JSON.")
        if not isinstance(body, dict):
            raise HttpError(400, "The request must be a JSON object.")
        return body

    def _dispatch(self, routes: Dict[str, Any]) -> None:
        try:
            self._check_host()
            path = self.path.split("?", 1)[0]
            if path == "/" and self.command == "GET":
                return self._page()
            if path.startswith("/static/") and self.command == "GET":
                return self._static(path[len("/static/"):])
            handler = routes.get(path)
            if not path.startswith("/api/") or handler is None:
                raise HttpError(404, "Not found.")
            self._check_token()
            self._json(200, handler())
        except HttpError as error:
            self._json(error.status, dict(error.extra, error=str(error)))
        except Exception:  # noqa: BLE001 - last line of defence, never leak internals
            LOG.exception("Unhandled error")
            self._json(500, {"error": "Something went wrong. See the terminal for details."})

    def do_GET(self) -> None:
        self._dispatch({"/api/data": self._get_data, "/api/status": self._get_status})

    def do_POST(self) -> None:
        self._dispatch({"/api/validate": self._post_validate, "/api/build": self._post_build, "/api/publish": self._post_publish})

    def do_PUT(self) -> None:
        self._dispatch({"/api/data": self._put_data})

    # ---- pages ----------------------------------------------------------

    def _page(self) -> None:
        with open(os.path.join(ADMIN_DIR, "static", "index.html"), encoding="utf-8") as f:
            html = f.read().replace("__ADMIN_TOKEN__", self.config.token)
        self._send(200, html.encode("utf-8"), "text/html; charset=utf-8")

    def _static(self, name: str) -> None:
        content_type = STATIC_FILES.get(name)
        if content_type is None:
            raise HttpError(404, "Not found.")
        with open(os.path.join(ADMIN_DIR, "static", name), "rb") as f:
            self._send(200, f.read(), content_type)

    # ---- API ------------------------------------------------------------

    def _get_data(self) -> Dict[str, Any]:
        data, digest = datastore.load(self.config.data_path)
        return {"data": data, "hash": digest, "options": _options()}

    def _post_validate(self) -> Dict[str, Any]:
        data = self._read_json().get("data")
        saved, _ = datastore.load(self.config.data_path)
        report = validate.validate(data)
        warnings = report["warnings"] + (validate.change_warnings(saved, data) if isinstance(data, dict) else [])
        return {"errors": report["errors"], "warnings": warnings}

    def _put_data(self) -> Dict[str, Any]:
        body = self._read_json()
        try:
            saved = datastore.save(self.config.data_path, body.get("data"), str(body.get("hash", "")))
        except datastore.Conflict as error:
            raise HttpError(409, str(error))
        except datastore.ValidationFailed as error:
            raise HttpError(422, "The data has errors.", error.report)
        saved["build"] = run_build(self.config)
        return saved

    def _post_build(self) -> Dict[str, Any]:
        return run_build(self.config)

    def _get_status(self) -> Dict[str, Any]:
        fetch = "fetch=1" in self.path
        git_status = gitops.status(self.config.root, self.config.data_rel, fetch=fetch)
        current, _ = datastore.load(self.config.data_path)
        committed = gitops.committed_text(self.config.root, self.config.data_rel)
        previous = json.loads(committed) if committed else {}
        summary = datastore.summarize_changes(previous, current)
        return {
            "git": git_status,
            "summary": summary,
            "defaultMessage": datastore.default_commit_message(summary),
            "previewPort": getattr(self.server, "preview_port", None),
        }

    def _post_publish(self) -> Dict[str, Any]:
        body = self._read_json()
        if body.get("confirm") is not True:
            raise HttpError(400, "Publishing must be confirmed.")
        current, _ = datastore.load(self.config.data_path)
        report = validate.validate(current)
        if report["errors"]:
            raise HttpError(422, "Fix the errors before publishing.", report)
        try:
            return gitops.publish(self.config.root, self.config.data_rel, str(body.get("message", "")))
        except gitops.GitError as error:
            raise HttpError(409, str(error))


class AdminServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address: Tuple[str, int], config: AdminConfig) -> None:
        super().__init__(address, Handler)
        self.config = config
        self.preview_port: Optional[int] = None


def make_server(config: AdminConfig, port: int = DEFAULT_PORT) -> AdminServer:
    return AdminServer((HOST, port), config)


class _PreviewHandler(SimpleHTTPRequestHandler):
    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, format: str, *args: Any) -> None:
        LOG.debug(format, *args)


def make_preview_server(dist_dir: str, port: int) -> ThreadingHTTPServer:
    """Serves the built site on its own port so previewed pages can never reach the admin API."""
    handler = functools.partial(_PreviewHandler, directory=dist_dir)
    server = ThreadingHTTPServer((HOST, port), handler)
    server.daemon_threads = True
    return server


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="python3 -m admin", description="aicrazed admin panel (this computer only)")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--root", default=os.path.dirname(ADMIN_DIR))
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.WARNING, format="%(message)s")

    config = AdminConfig(root=os.path.abspath(args.root), token=secrets.token_urlsafe(32))
    if not os.path.exists(config.data_path):
        LOG.error("Cannot find %s", config.data_path)
        return 1
    if not os.path.isdir(config.dist_dir):
        run_build(config)
    try:
        server = make_server(config, args.port)
        preview = make_preview_server(config.dist_dir, args.port + 1)
    except OSError as error:
        LOG.error("Could not start (is the panel already running on port %d?): %s", args.port, error)
        return 1
    server.preview_port = preview.server_address[1]
    threading.Thread(target=preview.serve_forever, daemon=True).start()

    url = "http://%s:%d/" % (HOST, args.port)
    sys.stdout.write("aicrazed admin panel running at %s\nPress Ctrl+C to stop.\n" % url)
    if not args.no_browser:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        sys.stdout.write("\nStopped.\n")
    finally:
        server.server_close()
        preview.server_close()
    return 0
