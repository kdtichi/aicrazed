"""Serve the project for browser tests. /admin/* maps to public/admin/*, and the shared
validator is served at /admin/validate.js exactly as the real build publishes it."""
import functools
import os
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Handler(SimpleHTTPRequestHandler):
    def translate_path(self, path):
        clean = path.split("?")[0]
        if clean == "/admin/validate.js":
            return os.path.join(ROOT, "netlify", "lib", "validate.js")
        if clean.startswith("/admin/"):
            return os.path.join(ROOT, "public", clean.lstrip("/"))
        return super().translate_path(path)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4190
    server = ThreadingHTTPServer(("127.0.0.1", port), functools.partial(Handler, directory=ROOT))
    server.serve_forever()
