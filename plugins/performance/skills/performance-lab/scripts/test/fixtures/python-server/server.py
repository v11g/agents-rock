"""E2E fixture: stdlib threading server; every request runs do_GET on its own worker thread."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        x = 0
        if self.path != '/health':
            for i in range(300_000):
                x += i * i
        body = str(x).encode()
        self.send_response(200)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args) -> None:
        pass


ThreadingHTTPServer(('0.0.0.0', 8000), Handler).serve_forever()
