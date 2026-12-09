"""E2E fixture: an installed package served with python -m shop.server."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from other.work import other_slow


def shop_slow() -> int:
    x = 0
    for i in range(300_000):
        x += i * i
    return x


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        body = b'ok' if self.path == '/health' else str(shop_slow() + other_slow()).encode()
        self.send_response(200)
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args) -> None:
        pass


if __name__ == '__main__':
    ThreadingHTTPServer(('0.0.0.0', 8000), Handler).serve_forever()
