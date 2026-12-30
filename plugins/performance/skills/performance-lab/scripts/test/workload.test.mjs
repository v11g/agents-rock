import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { LIMITS, percentile, runCheck, runSeed, runWorkload } from '../workload.mjs';
import { percentile as shared } from '../lib/stats.mjs';

const routes = {
  '/a': (q, s) => s.end('a'),
  '/b': (q, s) => s.end('b'),
  '/bad': (q, s) => { s.statusCode = 503; s.end('no'); },
  '/drop': (q) => q.socket.destroy(),
  '/401': (q, s) => { s.statusCode = 401; s.end(); },
  '/404': (q, s) => { s.statusCode = 404; s.end(); },
  '/redir': (q, s) => { s.statusCode = 302; s.setHeader('location', '/a'); s.end(); },
  '/hang': () => {},
  '/hangbody': (q, s) => { s.writeHead(200); s.write('x'); },
  '/made': (q, s) => { s.statusCode = 201; s.end(); },
  '/422': (q, s) => { s.statusCode = 422; s.end(); },
  '/echo': (q, s) => { s.statusCode = q.headers['content-type'] === 'application/json' ? 201 : 415; s.end(); },
  '/json': (q, s) => { s.setHeader('content-type', 'application/json; charset=utf-8'); s.end('{"a":[1,{"b":null}]}'); },
  '/big': (q, s) => s.end('x'.repeat(70000)),
};
const seen = [];
const server = http.createServer((q, s) => {
  seen.push({ url: q.url, check: q.headers['x-check'] === '1' });
  routes[q.url](q, s);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const target = 'http://127.0.0.1:' + server.address().port;
after(() => { server.closeAllConnections(); server.close(); });

const run = (requests, seconds = 1) => runWorkload({ target, seconds, clients: 4, requests });
const get = (name, path, extra = {}) => ({ name, method: 'GET', path, weight: 1, ...extra });

test('percentile nearest-rank', () => {
  const v = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  for (const f of [percentile, shared]) {
    assert.equal(f(v, 50), 5);
    assert.equal(f(v, 95), 10);
    assert.equal(f(v, 10), 1);
    assert.equal(f([], 50), null);
  }
});

test('weights split requests roughly by weight', async () => {
  const r = await run([get('a', '/a'), get('b', '/b', { weight: 3 })]);
  const { a, b } = r.endpoints;
  const share = a.count / (a.count + b.count);
  const n = a.count + b.count;
  assert.ok(n >= 200, 'enough samples: ' + n);
  // picks are random: allow 4 standard deviations of a binomial share, so the test fails ~1 in 15,000 runs
  const tol = 4 * Math.sqrt(0.25 * 0.75 / n);
  assert.ok(Math.abs(share - 0.25) < tol, `share ${share}, tolerance ${tol}`);
});

test('failures are kept apart from latency', async () => {
  const r = await run([get('ok', '/a'), get('bad', '/bad'), get('drop', '/drop')]);
  const { ok, bad, drop } = r.endpoints;
  assert.ok(ok.ok > 0 && ok.failed === 0 && ok.p50 !== null);
  for (const e of [bad, drop]) {
    assert.ok(e.failed > 0 && e.ok === 0 && e.failRate === 1);
    assert.equal(e.p50, null);
    assert.equal(e.latencySumMs, 0);
  }
});

test('unexpected 401 and 404 count as failures and reach the 50% exclusion', async () => {
  const r = await run([get('u', '/401'), get('n', '/404')]);
  for (const e of Object.values(r.endpoints)) assert.ok(e.failRate >= 0.5 && e.ok === 0);
});

test('an expected 302 counts as ok', async () => {
  const r = await run([get('r', '/redir', { expect: [302] }), get('x', '/redir')]);
  assert.equal(r.endpoints.r.failed, 0);
  assert.ok(r.endpoints.r.ok > 0);
  assert.equal(r.endpoints.x.ok, 0);
});

for (const path of ['/hang', '/hangbody']) {
  test('a hanging ' + (path === '/hang' ? 'response' : 'body') + ' is cancelled at the deadline', async () => {
    const t0 = Date.now();
    const r = await run([get('h', path)]);
    assert.ok(Date.now() - t0 < 3000);
    assert.ok(r.endpoints.h.cancelled >= 1);
    assert.equal(r.endpoints.h.failed, 0);
  });
}

const seedOf = (paths, repeat = 1) => ({ target, repeat, requests: paths.map((path) => ({ method: 'POST', path, body: { a: 1 } })) });

test('seed-api stops at the first failing request', async () => {
  const r = await runSeed(seedOf(['/made', '/bad', '/made'], 2));
  assert.deepEqual(r, { created: 1, failed: 1, stopped: 'POST /bad -> 503' });
  assert.deepEqual(await runSeed(seedOf(['/echo', '/made'], 3)), { created: 6, failed: 0 });
});

test('a 401 or 422 stops seeding and is not counted as created', async () => {
  for (const path of ['/401', '/422']) {
    assert.deepEqual(await runSeed(seedOf(['/made', path, '/made'])), { created: 1, failed: 1, stopped: `POST ${path} -> ${path.slice(1)}` });
  }
  assert.match((await runSeed(seedOf(['/drop']))).stopped, /^POST \/drop -> \S/);
});

test('a seed request with hanging headers or body is aborted', async (t) => {
  LIMITS.requestMs = 300;
  t.after(() => { LIMITS.requestMs = 30000; });
  for (const path of ['/hang', '/hangbody']) {
    const t0 = Date.now();
    assert.deepEqual(await runSeed(seedOf([path])), { created: 0, failed: 1, stopped: `POST ${path} -> aborted after 0.3 s` });
    assert.ok(Date.now() - t0 < 2000);
  }
});

test('a JSON body is sent as application/json unless the request names its own content-type', async () => {
  const post = (name, extra) => ({ name, method: 'POST', path: '/echo', weight: 1, body: { a: 1 }, ...extra });
  const r = await run([post('json'), post('typed', { headers: { 'Content-Type': 'text/plain' } })]);
  assert.ok(r.endpoints.json.ok > 0 && r.endpoints.json.failed === 0, JSON.stringify(r.endpoints.json));
  assert.ok(r.endpoints.typed.failed > 0 && r.endpoints.typed.ok === 0, JSON.stringify(r.endpoints.typed));
});

const RESPONSES = [{ name: 'j', status: 200, body: { a: [1, { b: null }] } }, { name: 't', status: 200, body: 'a' },
  { name: 'n', status: 404, body: '' }, { name: 'p', status: 201, body: '' }];
const big = { sha256: createHash('sha256').update('x'.repeat(70000)).digest('hex'), bytes: 70000 };

test('check sends every request once in order and records status and body', async () => {
  const marked = (q) => ({ ...q, headers: { ...q.headers, 'x-check': '1' } });
  const requests = [get('j', '/json'), get('t', '/a'), get('n', '/404'), { name: 'p', method: 'POST', path: '/echo', body: { a: 1 } }];
  seen.length = 0;
  assert.deepEqual(await runCheck({ target, requests: requests.map(marked) }), { responses: RESPONSES });
  assert.deepEqual(seen.filter((s) => s.check).map((s) => s.url), ['/json', '/a', '/404', '/echo']);
});

test('a large body is kept as its hash', async () => {
  assert.deepEqual(await runCheck({ target, requests: [get('big', '/big')] }), { responses: [{ name: 'big', status: 200, body: big }] });
});

// Fixed picks and clock: route a answers in 1, 2, 3 ms and b in 10 ms, then b fails once and the last request hangs.
function script(t) {
  const picks = [0, 0, 0, 0.9, 0.9];
  const clock = [0, 1, 0, 2, 0, 3, 0, 10];
  const statuses = [200, 200, 200, 200, 503];
  t.mock.method(Math, 'random', () => picks.shift() ?? 0);
  t.mock.method(performance, 'now', () => clock.shift() ?? 0);
  t.mock.method(globalThis, 'fetch', (url, { signal }) => (statuses.length
    ? Promise.resolve(new Response(null, { status: statuses.shift() }))
    : new Promise((r, reject) => signal.addEventListener('abort', () => reject(signal.reason)))));
}

test('pooled summarizes the ok latencies of all routes and sums failed and cancelled', async (t) => {
  script(t);
  const { pooled } = await runWorkload({ target, seconds: 0.2, clients: 1, requests: [get('a', '/a'), get('b', '/b')] });
  const { ok, failed, cancelled, p50, p95 } = pooled;
  assert.deepEqual({ ok, failed, cancelled, p50, p95 }, { ok: 4, failed: 1, cancelled: 1, p50: 2, p95: 10 });
});
