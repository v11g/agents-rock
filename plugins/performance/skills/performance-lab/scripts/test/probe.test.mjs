import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { probe } from '../probe.mjs';

const servers = [];
const serve = async (handler, port = 0) => {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise((r) => s.listen(port, '127.0.0.1', r));
  return 'http://127.0.0.1:' + s.address().port;
};
after(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

const timed = async (url, secs) => {
  const t0 = Date.now();
  const ok = await probe(url, secs);
  return { ok, ms: Date.now() - t0 };
};

test('probe waits until the server answers', async () => {
  const url = await serve((q, s) => s.end('up'));
  const port = new URL(url).port;
  servers.pop().close();
  setTimeout(() => serve((q, s) => { s.statusCode = 404; s.end(); }, Number(port)), 1200);
  const r = await timed(url, 10);
  assert.ok(r.ok && r.ms >= 1000);
});

test('probe exits 1 after the timeout', async () => {
  const url = await serve((q, s) => { s.statusCode = 503; s.end(); });
  const r = await timed(url, 2);
  assert.ok(!r.ok && r.ms < 4000);
});

test('probe does not hang on a server that never sends headers', async () => {
  const r = await timed(await serve(() => {}), 2);
  assert.ok(!r.ok && r.ms < 4000);
});

test('probe does not hang on an endless body', async () => {
  const url = await serve((q, s) => { s.writeHead(200); const t = setInterval(() => s.write('x'), 50); s.on('close', () => clearInterval(t)); });
  const r = await timed(url, 5);
  assert.ok(r.ok && r.ms < 3000);
});
