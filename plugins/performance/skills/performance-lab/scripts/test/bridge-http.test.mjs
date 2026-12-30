import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { record } from '../lib/lab.mjs';
import { join } from 'node:path';
import { listTrials, readTrial, updateTrial } from '../lib/trial-store.mjs';
import { tdir } from '../lib/trial-paths.mjs';
import { append, openJob } from '../lib/revision-job.mjs';
import { until } from './remeasure-helpers.mjs';
import { rev, trial } from './revision-helpers.mjs';
import { call, closeAll, served } from './bridge-helpers.mjs';

afterEach(closeAll);

test('rejects a missing or wrong token', async () => {
  const { b } = await served();
  const [none, wrong, short, ok] = await Promise.all([null, 'f'.repeat(64), encodeURIComponent('é'.repeat(64)), undefined]
    .map((token) => call(b, { path: '/health', token })));
  assert.deepEqual([none.status, wrong.status, short.status, ok.status], [403, 403, 403, 200]);
  assert.deepEqual([wrong.body, JSON.parse(ok.body).pid], ['', process.pid]);
  const stop = await call(b, { method: 'POST', path: '/ctl/stop' });
  assert.equal(stop.status, 403, 'the page token cannot stop the bridge');
});

test('rejects a foreign Host', async () => {
  const { b } = await served();
  const hosts = [`localhost:${b.port}`, 'evil.test', `127.0.0.1:${b.port + 1}`, '127.0.0.1'];
  const out = await Promise.all(hosts.map((host) => call(b, { path: '/health', headers: { host } })));
  assert.deepEqual(out.map((r) => r.status), [403, 403, 403, 403]);
});

test('rejects a cross-origin POST and SSE', async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const post = (origin) => call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p2' }, headers: { origin } });
  const sse = (path, origin) => call(b, { path, headers: { origin } });
  const site = (v) => call(b, { path: `/r/${id}/api/events`, headers: { origin: null, 'sec-fetch-site': v } });
  const bad = await Promise.all([post('http://evil.test'), post(null), sse(`/r/${id}/api/events`, 'http://evil.test'),
    sse(`/r/${id}/api/trial/${n}/events`, `http://127.0.0.1:${b.port + 1}`), site('cross-site'), site('same-site')]);
  assert.deepEqual(bad.map((r) => r.status), [403, 403, 403, 403, 403, 403]);
  assert.equal(listTrials(dir).length, 1, 'no trial was started');
  // A same-origin EventSource sends no Origin (Fetch standard); with or without Sec-Fetch-Site: same-origin it is let in.
  const good = await Promise.all([sse(`/r/${id}/api/trial/${n}/events`, null), site('same-origin'), sse(`/r/${id}/api/events`)]);
  assert.deepEqual(good.map((r) => [r.status, r.headers['content-type']]), Array(3).fill([200, 'text/event-stream']));
  good.forEach((r) => r.res.destroy());
});

test('try refuses with a short reason; other failures say nothing more', async () => {
  const { b, id, dir } = await served();
  const go = (proposal) => call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal } });
  await go('p1');
  assert.deepEqual([(await go('p1')).status, JSON.parse((await go('p1')).body)], [409, { error: 'this proposal already has a trial' }]);
  const leak = await go('p4');
  assert.deepEqual([leak.status, JSON.parse(leak.body)], [409, { error: 'trials for leak and size proposals come in a later version' }]);
  assert.equal(listTrials(dir).length, 1, 'no trial for the leak proposal');
  rmSync(join(dir, 'findings'), { recursive: true });
  const broken = await go('p2');
  assert.deepEqual([broken.status, JSON.parse(broken.body)], [500, { error: 'internal error' }]);
  record(dir, { git: null });
  assert.deepEqual(JSON.parse((await go('p3')).body), { error: 'the project is not a git repository with a commit' });
});

test('rejects an unknown proposal id', async () => {
  const { b, id, dir } = await served();
  const out = await Promise.all(['nope', 5, undefined].map((proposal) => call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal } })));
  assert.deepEqual(out.map((r) => r.status), [400, 400, 400]);
  const big = await call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p1', pad: 'x'.repeat(70e3) } });
  assert.equal(big.status, 400, 'a body over 64 KB is refused');
  assert.equal((await call(b, { method: 'POST', path: '/r/20000101-000000/api/try', body: { proposal: 'p1' } })).status, 404);
  assert.deepEqual(listTrials(dir), []);
});

test('raw refuses paths outside the run, also through a symlink', async () => {
  const { b, id, dir, root } = await served();
  writeFileSync(join(root, 'secret.txt'), 'secret');
  symlinkSync(join(root, 'secret.txt'), join(dir, 'link.txt'));
  symlinkSync(root, join(dir, 'linkdir'));
  const paths = ['..%2F..%2F..%2Fsecret.txt', '%2Fetc%2Fhostname', 'link.txt', 'linkdir/secret.txt', '%E0%A4%A'];
  const out = await Promise.all(paths.map((p) => call(b, { path: `/r/${id}/raw/${p}` })));
  assert.deepEqual(out.map((r) => r.status), [403, 403, 403, 403, 403]);
  assert.ok(out.every((r) => !r.body.includes('secret')));
  const ok = await call(b, { path: `/r/${id}/raw/run.json` });
  assert.deepEqual([ok.status, JSON.parse(ok.body).id], [200, id]);
  assert.equal((await call(b, { path: `/r/${id}/raw/missing.json` })).status, 404);
});

test('a run made by 0.1 is a 404 that says so', async () => {
  const { b, id, dir } = await served();
  const { labVersion, ...old } = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  writeFileSync(join(dir, 'run.json'), JSON.stringify(old));
  const asks = [{ path: `/r/${id}/` }, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p1' } }];
  for (const r of await Promise.all(asks.map((o) => call(b, o)))) {
    assert.deepEqual([r.status, JSON.parse(r.body)], [404, { error: 'made by performance-lab 0.1 — start a new run' }]);
  }
  assert.deepEqual(listTrials(dir), []);
});

test('close stays open to a run made by 0.1: it is cleanup', async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const { labVersion, ...old } = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  writeFileSync(join(dir, 'run.json'), JSON.stringify(old));
  const r = await call(b, { method: 'POST', path: `/ctl/r/${id}/trial/${n}/close`, token: b.control });
  assert.deepEqual([r.status, readTrial(dir, n).trial.closed], [200, true]);
});

test('raw sends html with a sandbox CSP', async () => {
  const { b, id, dir } = await served();
  mkdirSync(join(dir, 'raw'));
  writeFileSync(join(dir, 'raw', 'page.html'), '<script>alert(1)</script>');
  const r = await call(b, { path: `/r/${id}/raw/raw/page.html` });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-security-policy'], 'sandbox');
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-type'], /^text\/html/);
});

test('pages: newest run, report, trial page and 404s', async () => {
  const { b, id, dir } = await served();
  assert.equal((await call(b, { path: '/' })).status, 404, 'no run has a report yet');
  writeFileSync(join(dir, 'report.html'), '<h1>report</h1>');
  const root = await call(b, { path: '/' });
  assert.deepEqual([root.status, root.headers.location], [302, `/r/${id}/?t=${b.token}`]);
  const page = await call(b, { path: `/r/${id}/` });
  assert.deepEqual([page.status, page.body, page.headers['referrer-policy']], [200, '<h1>report</h1>', 'no-referrer']);
  const n = trial(dir, 'p1', 'x');
  writeFileSync(join(dir, `trial-${n}.html`), 'trial');
  assert.equal((await call(b, { path: `/r/${id}/trial/${n}` })).body, 'trial');
  const missing = ['/r/20000101-000000/', `/r/${id}/trial/9`, `/r/${id}/nope`, `/r/${id}/trial/${n}/log/1`];
  const out = await Promise.all(missing.map((path) => call(b, { path })));
  assert.deepEqual(out.map((r) => r.status), [404, 404, 404, 200]);
});

test('try creates trial 1 and queues v1', { timeout: 30e3 }, async () => {
  const { b, id, dir, seen } = await served();
  const r = await call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p1' } });
  assert.deepEqual([r.status, JSON.parse(r.body)], [200, { n: 1 }]);
  const { trial: t, revs } = readTrial(dir, 1);
  assert.deepEqual([t.proposal, revs.length, revs[0].from], ['p1', 1, 'baseline']);
  assert.match(readFileSync(join(tdir(dir, 1), 'brief-v1.md'), 'utf8'), /^# Cache the list/);
  assert.ok(seen.rebuilt.includes(dir), 'pages rebuilt');
  await until(() => rev(dir, 1, 1).endedAt);
  assert.equal(rev(dir, 1, 1).error, 'the worker changed no file', 'v1 ran from the queue');
  const again = await call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p1' } });
  assert.equal(again.status, 409);
});

test('message is stored before delivery', async () => {
  const { b, id, dir, seen } = await served({ deliver: (_, runDir, n) => seen.delivered.push(readTrial(runDir, n).chat.messages) });
  const n = trial(dir, 'p1', 'x');
  const send = (text, k = n) => call(b, { method: 'POST', path: `/r/${id}/api/trial/${k}/message`, body: { text } });
  const r = await send('hello');
  assert.equal(r.status, 200);
  await until(() => seen.delivered.length);
  assert.deepEqual(seen.delivered[0].map((m) => [m.id, m.from, m.text, m.status]), [[JSON.parse(r.body).id, 'human', 'hello', 'queued']]);
  assert.deepEqual([(await send('x'.repeat(4001))).status, (await send(' ')).status, (await send('hi', 9)).status], [400, 400, 404]);
  updateTrial(dir, n, { closed: true });
  assert.equal((await send('hi')).status, 409);
  assert.equal(readTrial(dir, n).chat.messages.length, 1);
});

test('keep marks an existing revision', async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const keep = (k) => call(b, { method: 'POST', path: `/r/${id}/api/trial/${n}/keep`, body: { rev: k } });
  assert.deepEqual([(await keep(7)).status, (await keep('1')).status], [400, 400]);
  assert.equal((await keep(1)).status, 200);
  assert.equal(readTrial(dir, n).trial.kept, 1);
});

test('a log line reaches the trial page as a log event', { timeout: 30e3 }, async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const sse = await call(b, { path: `/r/${id}/api/trial/${n}/events` });
  let text = '';
  sse.res.on('data', (d) => (text += d));
  append(openJob(b.work.ctx, dir, { n, k: 1 }), 'a line');
  await until(() => /event: log/.test(text));
  assert.match(text, new RegExp(`event: log\ndata: {"n":${n}}`));
  sse.res.destroy();
});

test('a stopping bridge refuses new work with 503', async (t) => {
  const { b, id, dir } = await served();
  let release;
  t.after(() => release?.());
  b.work.chats.set('slow', { cancel: () => new Promise((r) => { release = r; }) });
  const stopped = b.shutdown();
  const r = await call(b, { method: 'POST', path: `/r/${id}/api/try`, body: { proposal: 'p1' } });
  assert.deepEqual([r.status, r.body], [503, '']);
  assert.deepEqual(listTrials(dir), []);
  release();
  await stopped;
});
