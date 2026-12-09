import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { profile } from '../lib/measure.mjs';
import { readJson, tmp, cli } from './helpers.mjs';
import { at, SANDBOX } from './up-helpers.mjs';
import { measureRun, writePerf, state, nth, NODE_PERF, WORKLOAD, LOAD_OUT } from './measure-helpers.mjs';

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

// The workload answers p95 = 9 + window number, so each window's output can be told apart.
const loadHook = () => ['/workload\\.mjs /workload\\.json', 0, '', nth(join(tmp(), 'n'),
  `const o = ${LOAD_OUT}; o.endpoints.list.p95 = 9 + n; process.stdout.write(JSON.stringify(o)); process.exit(0);`)];

test('profile with runs 3 opens three windows and writes three repeats', async () => {
  const { dir, lines } = measureRun([loadHook()]);
  const out = await profile(dir, 1, { runs: 3 });
  assert.equal(lines().filter((x) => /--force-recreate app$/.test(x)).length, 3);
  const reps = [1, 2, 3].map((i) => readJson(join(dir, 'repeats', '1', `${i}.json`)));
  assert.deepEqual(reps.map((r) => r.endpoints.list.p95), [10, 11, 12]);
  assert.equal(readJson(join(dir, 'findings', '1.json')).endpoints.list.p95, 10, 'findings come from window 1');
  assert.deepEqual(out, { scale: 1, runs: reps });
  const total = Object.entries(reps[0].cpu).find(([k]) => k.endsWith(':main'))[1];
  assert.equal(total, readJson(join(dir, 'findings', '1.json')).functions.find((f) => f.name === 'main').share * 100);
  assert.equal(reps[0].script, undefined);
});

test('runs defaults to one and writes no repeats', async () => {
  const { dir } = measureRun();
  const out = await profile(dir, 1);
  assert.equal(out.findings, 'findings/1.json');
  assert.equal(existsSync(join(dir, 'repeats')), false);
});

test('runs outside 1..5 is refused', async () => {
  const { dir, lines } = measureRun();
  for (const runs of [0, 6, 1.5, NaN]) await assert.rejects(profile(dir, 1, { runs }), /runs must be 1 to 5/);
  assert.equal(at(lines(), /--force-recreate/), -1);
  const r = cli('profile', dir, '--scale', '1', '--runs', '9');
  assert.deepEqual([r.status, r.err.trim()], [1, 'runs must be 1 to 5']);
});

test('a window with a missing or unreadable profile records cpu null and keeps its endpoints', async () => {
  const bad = { '1-0.cpuprofile': '{"nodes": [', '1-0.maps.json': '{}' };
  const cp = nth(join(tmp(), 'n'), `if (n === 1) { ${writePerf(NODE_PERF)} } if (n === 2) { ${writePerf(bad)} }`);
  const { dir } = measureRun([['cp app:/perf', 0, '', cp]]);
  const out = await profile(dir, 1, { runs: 3 });
  assert.deepEqual(out.runs.map((r) => r.cpu === null), [false, true, true]);
  assert.deepEqual(out.runs.map((r) => r.endpoints.list.ok), [10, 10, 10]);
});
