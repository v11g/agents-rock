"""E2E fixture: a WSGI app served by waitress; requests run on waitress worker threads."""


def slow_handler() -> bytes:
    x = 0
    for i in range(300_000):
        x += i * i
    return str(x).encode()


def app(environ, start_response):
    body = b'ok' if environ['PATH_INFO'] == '/health' else slow_handler()
    start_response('200 OK', [('content-length', str(len(body)))])
    return [body]
