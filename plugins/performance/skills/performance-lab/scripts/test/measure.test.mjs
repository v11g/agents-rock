import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { profile } from '../lib/measure.mjs';
import { readJson } from './helpers.mjs';
import { at, SANDBOX } from './up-helpers.mjs';
import { measureRun, writePerf, state, NODE_PERF, WORKLOAD } from './measure-helpers.mjs';

const WORK = /exec -T loader node \/workload\.mjs \/workload\.json$/;

test('profile resets query stats before the workload', async () => {
  const { dir, lines } = measureRun();
  await profile(dir, 1);
  const l = lines();
  const reset = at(l, /exec -T db psql -U app -d shop -At -c SELECT pg_stat_statements_reset\(\)$/);
  assert.ok(reset >= 0 && reset < at(l, WORK), `${reset} ${at(l, WORK)}`);
});

test('profile writes findings per scale', async () => {
  const { dir, lines } = measureRun();
  await profile(dir, 1);
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.deepEqual([f.scale, f.cpuSeconds, f.timeKind, f.unmapped, f.hidden], [1, 0.006, 'cpu', false, 0]);
  assert.deepEqual(f.functions.map((r) => r.name), ['main', 'helper', 'rec']);
  assert.equal(f.endpoints.list.ok, 10);
  assert.deepEqual([f.queries[0].share, f.queries[0].callsPerRequest], [0.2, 2]);
  assert.equal(f.profileMissing, undefined);
  const l = lines();
  const order = [/up -d --no-deps --force-recreate app$/, /probe\.mjs/, /perf-ctl\.cjs start$/, WORK, /perf-ctl\.cjs stop$/,
    /cp app:\/perf \S+\/raw\/1$/, /up -d --no-deps app$/].map((re) => at(l, re));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), order.join(','));
  assert.ok(at(l.slice(order[5]), /probe\.mjs/) > 0, 'the app is probed again after the window');
});

test("a second scale does not reuse the first scale's profile", async () => {
  const { dir, lines } = measureRun([['cp app:/perf', 0, '', writePerf(NODE_PERF, '/raw/1$')]]);
  await profile(dir, 1);
  await profile(dir, 10);
  const f = readJson(join(dir, 'findings', '10.json'));
  assert.deepEqual([f.functions, f.cpuSeconds, f.profileMissing], [[], 0, 'no profile file arrived']);
  assert.equal(readJson(join(dir, 'findings', '1.json')).functions.length, 3);
  assert.equal(lines().filter((x) => /--force-recreate app$/.test(x)).length, 2);
});

test('query stats are read before the profiler stops', async () => {
  const { dir, lines } = measureRun();
  await profile(dir, 1);
  const l = lines();
  const read = at(l, /-At -c SELECT coalesce/);
  assert.ok(read > at(l, WORK) && read < at(l, /perf-ctl\.cjs stop$/));
});

test('profile fails when the profiler does not acknowledge start', async () => {
  const { dir, lines } = measureRun([['perf-ctl\\.cjs start', 1, 'perf-ctl start: timed out\n']]);
  await assert.rejects(profile(dir, 1), /profiler start failed[^]*timed out/);
  const l = lines();
  assert.equal(at(l, WORK), -1);
  assert.ok(at(l, /down -v --remove-orphans$/) >= 0);
});

test('an app that exits mid-window still yields findings with profileMissing and kept endpoints', async () => {
  const { dir, lines } = measureRun([['ps -a', 0, state('exited', 3)], [' logs ', 0, 'Error: boom\n']]);
  await profile(dir, 1);
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.equal(f.profileMissing, 'app exited (code 3) during the window');
  assert.deepEqual([f.endpoints.list.ok, f.queries.length, f.functions], [10, 1, []]);
  assert.match(readFileSync(join(dir, 'raw', '1', 'app.log'), 'utf8'), /Error: boom/);
  const l = lines();
  assert.equal(at(l, /perf-ctl\.cjs stop/), -1);
  assert.ok(at(l, /^cp c0ffee:\/perf \S+\/raw\/1$/) >= 0);
  assert.ok(at(l, /up -d --no-deps app$/) > at(l, / logs /));
  assert.equal(readJson(join(dir, 'run.json')).endedAt, undefined);
});

test('python: perf_ctl start is acknowledged before the workload runs', async () => {
  const samples = { intervalMs: 10, ticks: 9, busyObservations: 4,
    frames: [{ file: '/app/src/a.js', line: 3, name: 'handler', self: 4, total: 4 }] };
  const py = { ...SANDBOX, runtime: 'python', command: ['python', 'server.py'], runtimeBin: '/opt/venv/bin/python' };
  const { dir, lines } = measureRun([['cp app:/perf', 0, '', writePerf({ '7.samples.json': JSON.stringify(samples) })]], py);
  await profile(dir, 1);
  const l = lines();
  const start = at(l, /exec -T -e PERF_CTL=1 app \/opt\/venv\/bin\/python \/perf-lib\/perf_ctl\.py start$/);
  assert.ok(start >= 0 && start < at(l, WORK));
  assert.ok(at(l, /perf_ctl\.py stop$/) > at(l, WORK));
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.deepEqual([f.timeKind, f.cpuSeconds, f.functions.map((r) => r.name)], ['cpu-sampled', 0.04, ['handler']]);
});

test('editing workload.json after config does not change the measured workload', async () => {
  const { dir, lines } = measureRun();
  writeFileSync(join(dir, 'workload.json'), JSON.stringify({ ...WORKLOAD, seconds: 999 }));
  await profile(dir, 1);
  assert.deepEqual(readJson(join(dir, 'loader-workload.json')), WORKLOAD);
  assert.ok(at(lines(), /cp \S+\/loader-workload\.json loader:\/workload\.json$/) >= 0);
});

test('a truncated profile file yields profileMissing with the parse error and keeps the endpoints', async () => {
  const { dir } = measureRun([['cp app:/perf', 0, '', writePerf({ '1-0.cpuprofile': '{"nodes": [', '1-0.maps.json': '{}' })]]);
  await profile(dir, 1);
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.match(f.profileMissing, /^unreadable profile file 1-0\.cpuprofile: .*JSON/);
  assert.deepEqual([f.endpoints.list.ok, f.functions, f.cpuSeconds], [10, [], 0]);
});
