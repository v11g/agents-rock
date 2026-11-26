"""A threaded stdlib server: warmup runs before ready, slow runs on the handler's worker thread."""
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def warmup():
    end = time.perf_counter() + 0.3
    while time.perf_counter() < end:
        pass


def slow():
    end = time.thread_time() + 0.05  # 50 ms of CPU, not wall time, so a loaded machine does not shrink it
    while time.thread_time() < end:
        pass


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        slow()
        time.sleep(0.1)  # the thread outlives slow(): every request thread is seen by some tick, whatever the load
        self.send_response(200)
        self.send_header('Content-Length', '2')
        self.end_headers()
        self.wfile.write(b'ok')

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    warmup()
    server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    print('ready', server.server_address[1], flush=True)
    server.serve_forever()
