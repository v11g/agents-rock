const PING = 15e3;

// Server-sent events for open report pages. A client is {res, run}.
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
  // Every open page of the run.
  const send = (run, event) => [...clients].filter((c) => c.run === run).forEach((c) => c.res.write(`event: ${event}\ndata: {}\n\n`));
  const close = () => {
    clearInterval(timer);
    clients.forEach((c) => c.res.end());
  };
  return { add, send, close, count: () => clients.size };
}
