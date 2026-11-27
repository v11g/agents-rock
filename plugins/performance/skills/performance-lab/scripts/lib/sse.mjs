const PING = 15e3;

// Server-sent events for open pages. A client is {res, run, n?}: the report listens with no n, a trial page with its n.
export function makeHub(ping = PING) {
  const clients = new Set();
  const timer = setInterval(() => clients.forEach((c) => c.res.write(':\n\n')), ping);
  timer.unref();
  const add = (res, where) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(':\n\n');
    const c = { res, ...where };
    clients.add(c);
    res.on('close', () => clients.delete(c));
  };
  // n omitted: every page of the run (update); n given: only that trial's pages (log, chat).
  const send = (run, event, n) => [...clients].filter((c) => c.run === run && (n === undefined || c.n === n))
    .forEach((c) => c.res.write(`event: ${event}\ndata: ${JSON.stringify({ n: n ?? null })}\n\n`));
  const close = () => {
    clearInterval(timer);
    clients.forEach((c) => c.res.end());
  };
  return { add, send, close, count: () => clients.size };
}
