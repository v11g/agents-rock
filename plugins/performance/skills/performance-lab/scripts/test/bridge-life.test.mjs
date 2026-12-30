import { afterEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, utimesSync, writeFileSync } from 'node:fs';
import { serveBridge } from '../lib/bridge-serve.mjs';
import { dirname, join } from 'node:path';
import { startTime } from '../lib/pids.mjs';
import { readJson } from './helpers.mjs';
import { until } from './remeasure-helpers.mjs';
import { rev, trial, trialRun } from './revision-helpers.mjs';
import { call, cli, closeAll, served } from './bridge-helpers.mjs';

afterEach(closeAll);

const URL_RE = /^http:\/\/127\.0\.0\.1:(\d+)\/r\/([\d-]+)\/\?t=[0-9a-f]{64}$/;
const urlOf = (r) => JSON.parse(r.out).url;

function lab() {
  const r = trialRun();
  return { ...r, lab: dirname(dirname(r.dir)) };
}

test('start reuses a live bridge and writes bridge.json', { timeout: 30e3 }, async () => {
  const { dir, lab: home, run } = lab();
  const first = await cli(['start', dir]);
  assert.equal(first.status, 0, first.err);
  const [, port, id] = URL_RE.exec(urlOf(first));
  const info = readJson(join(home, 'bridge.json'));
  assert.deepEqual([info.port, id, typeof info.startedAt], [Number(port), run.id, 'string']);
  assert.ok(startTime(info.pid), 'the bridge runs detached');
  const health = await fetch(`http://127.0.0.1:${port}/health?t=${info.token}`);
  assert.equal(health.status, 200);
  const second = await cli(['start', dir]);
  assert.equal(urlOf(second), urlOf(first));
  assert.equal(readJson(join(home, 'bridge.json')).pid, info.pid);
  assert.equal((await cli(['stop', dir])).status, 0);
});

test('two starts at once leave one bridge', { timeout: 30e3 }, async () => {
  const { dir, lab: home } = lab();
  const [a, b] = await Promise.all([cli(['start', dir]), cli(['start', dir])]);
  assert.deepEqual([a.status, b.status], [0, 0], a.err + b.err);
  assert.equal(urlOf(a), urlOf(b));
  const info = readJson(join(home, 'bridge.json'));
  assert.equal(readJson(join(home, 'bridge.lock')).pid, info.pid);
  await cli(['stop', dir]);
});

test('stop ends it', { timeout: 30e3 }, async () => {
  const { dir, lab: home } = lab();
  await cli(['start', dir]);
  const { pid } = readJson(join(home, 'bridge.json'));
  const stop = await cli(['stop', dir]);
  assert.deepEqual([stop.status, JSON.parse(stop.out)], [0, { stopped: true }], stop.err);
  assert.equal(startTime(pid), null);
  assert.deepEqual([existsSync(join(home, 'bridge.json')), existsSync(join(home, 'bridge.lock'))], [false, false]);
  assert.deepEqual(JSON.parse((await cli(['stop', dir])).out), { stopped: false });
});

test('try, revise and close from the command line', { timeout: 60e3 }, async () => {
  const { dir, lab: home } = lab();
  const tried = await cli(['try', dir, 'p1']);
  assert.deepEqual([tried.status, JSON.parse(tried.out)], [0, { n: 1 }], tried.err);
  const revised = await cli(['revise', dir, '1', '--from', 'v1', '--brief-text', 'Smaller.'], { PERF_MESSAGE_ID: 'm-1' });
  assert.match(JSON.parse(revised.out).request, /^[0-9a-f-]{36}$/);
  assert.equal(readJson(join(dir, 'applied', '1', 'requests.json'))[0].message, 'm-1', 'the chat message it came from');
  assert.equal((await cli(['revise', dir, '1', '--from', 'v9', '--brief-text', 'x'])).status, 1);
  const closed = await cli(['close', dir, '1']);
  assert.deepEqual([closed.status, JSON.parse(closed.out)], [0, { closed: 1 }], closed.err);
  assert.equal(readJson(join(dir, 'applied', '1', 'trial.json')).closed, true);
  assert.match((await cli(['revise', dir, '1', '--from', 'v1', '--brief-text', 'x'])).err, /closed/);
  await cli(['stop', dir]);
  assert.deepEqual(JSON.parse((await cli(['close', dir, '1'])).out), { closed: 1 }, 'with no bridge, on the files');
  assert.equal(existsSync(join(home, 'bridge.json')), false);
  assert.match((await cli(['nope'])).err, /^usage:/);
});

test('revise refuses a run made by 0.1', async () => {
  const { dir } = lab();
  const { labVersion, ...old } = readJson(join(dir, 'run.json'));
  writeFileSync(join(dir, 'run.json'), JSON.stringify(old));
  const r = await cli(['revise', dir, '1', '--from', 'baseline', '--brief-text', 'x']);
  assert.deepEqual([r.status, r.err.trim()], [1, 'made by performance-lab 0.1 — start a new run']);
});

test('an unreadable lock is held while fresh and replaced once it is old', async () => {
  const { lab: home } = lab();
  writeFileSync(join(home, 'bridge.lock'), '');
  assert.equal(await serveBridge(home), null, 'a lock being written');
  utimesSync(join(home, 'bridge.lock'), new Date(Date.now() - 5e3), new Date(Date.now() - 5e3));
  const b = await serveBridge(home, { rebuild: () => {} });
  assert.ok(b, 'an old unreadable lock is dead');
  assert.equal(readJson(join(home, 'bridge.lock')).pid, process.pid);
  await b.shutdown();
});

test('idle bridge exits after the idle time', { timeout: 30e3 }, async () => {
  let exited = false;
  const { b, lab: home, id } = await served({ idleMs: 150, onExit: () => { exited = true; } });
  const sse = await call(b, { path: `/r/${id}/api/events` });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(exited, false, 'an open page keeps it');
  sse.res.destroy();
  await until(() => exited);
  assert.equal(exited, true);
  assert.equal(existsSync(join(home, 'bridge.json')), false);
});

test('a detached bridge exits by itself when idle', { timeout: 30e3 }, async () => {
  const { dir, lab: home } = lab();
  await cli(['start', dir], { PERF_BRIDGE_IDLE_MS: '200' });
  const { pid } = readJson(join(home, 'bridge.json'));
  await until(() => startTime(pid) === null);
  assert.equal(startTime(pid), null);
});

test('one unreadable trial does not stop the bridge from starting and serving the others', { timeout: 30e3 }, async () => {
  const { dir, lab: home } = lab();
  const [bad, good] = [trial(dir, 'p1', 'x'), trial(dir, 'p2', 'x')];
  writeFileSync(join(dir, 'applied', String(bad), 'requests.json'), '[{"id":');
  const errors = mock.method(console, 'error', () => {});
  const b = await serveBridge(home, { rebuild: () => {} }).catch((e) => e);
  assert.ok(!(b instanceof Error), `the bridge started: ${b.message}`);
  await until(() => rev(dir, good, 1).endedAt);
  assert.equal(rev(dir, good, 1).error, 'the worker changed no file', 'the other trial\'s v1 was queued and ran');
  assert.ok(errors.mock.calls.some((c) => String(c.arguments[0]).startsWith(`restore ${dir}#${bad}: `)));
  mock.restoreAll();
  await b.shutdown();
});
