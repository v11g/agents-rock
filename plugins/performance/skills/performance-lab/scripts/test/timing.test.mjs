import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { timing, timedWindow } from '../lib/timing.mjs';
import { compose } from '../lib/docker.mjs';
import { writeCompose } from '../lib/compose.mjs';
import { readJson, tmp, fakeDocker, cli } from './helpers.mjs';
import { at } from './up-helpers.mjs';
import { measureRun, writePerf, SCRIPT } from './measure-helpers.mjs';

const SNAP = JSON.stringify({ memoryCurrent: 400, memoryPeak: 900, cpuUsec: 1000, ioRead: 0, ioWrite: 0 });
const LIST = { count: 10, ok: 10, failed: 0, failRate: 0, rps: 2, p50: 5, p95: 9, p99: 9 };
const LOAD = JSON.stringify({ seconds: 5, endpoints: { list: LIST }, pooled: LIST });
const SERVER = [['cgroup-read', 0, SNAP], ['/workload\\.mjs /workload\\.json', 0, LOAD]];

test('timing writes every window with its resources, summary, noise and limits', async () => {
  const { dir } = measureRun(SERVER);
  const scenario = readJson(join(dir, 'scenario.json'));
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ ...scenario, limits: { maxMemory: 800 } }));
  const out = await timing(dir, 1, { windows: 2 });
  assert.deepEqual(out, { scale: 1, timing: 'timing/1.json', noise: 0 });
  const f = readJson(join(dir, 'timing', '1.json'));
  assert.deepEqual([f.windows.length, f.noise, f.limits.memory.state, f.limits.cpu.state], [2, 0, 'exceeded', 'none']);
  assert.deepEqual(f.windows.map((w) => w.resources.memoryPeak), [900, 900]);
  assert.deepEqual([f.summary.routes.list.count, f.summary.pooled.count], [20, 20]);
  assert.ok(f.startupMs >= 0 && f.windows.every((w) => w.startupMs >= 0));
  assert.equal(f.windows[0].queries[0].callsPerRequest, 2);
});

test('a timed window recreates the app, reads cgroup around the workload and never touches the profiler', async () => {
  const { dir, lines } = measureRun(SERVER);
  await timing(dir, 1, { windows: 1 });
  const l = lines();
  const order = [/up -d --no-deps --force-recreate app$/, /probe\.mjs/, /pg_stat_statements_reset/, /cgroup-read\.cjs$/,
    /cgroup-read\.cjs$/, /workload\.json$/, /-At -c SELECT coalesce/, /cgroup-read\.cjs$/];
  let from = 0;
  for (const re of order) {
    const i = at(l.slice(from), re);
    assert.ok(i >= 0, `${re} missing after line ${from}: ${l.join('\n')}`);
    from += i + 1;
  }
  assert.equal(l.filter((x) => /cgroup-read/.test(x)).length, 3);
  assert.equal(at(l, /perf-ctl/), -1);
});

test('a script window times only, with no resources, and applies the override', async () => {
  const cp = ['cp perf-\\S+-script:/perf', 0, '', writePerf({ 'script-time.json': '{"seconds":0.5}' })];
  const { dir, lines } = measureRun([cp], SCRIPT);
  const w = await timedWindow(dir, readJson(join(dir, 'scenario.json')), { override: 'compose-ref.json' });
  assert.deepEqual(w, { startupMs: null, script: { exitCode: 0, seconds: 0.5 }, resources: null });
  assert.ok(at(lines(), /-f compose-ref\.json .*run -T --no-deps --name \S+ -e PERF_WINDOW=time app$/) >= 0);
  assert.equal((await timing(dir, 1, { windows: 2 })).noise, null);
  const f = readJson(join(dir, 'timing', '1.json'));
  assert.deepEqual([f.startupMs, f.summary.routes, f.limits.memory.state], [null, {}, 'none']);
});

test('a failing timed window tears the sandbox down', async () => {
  const { dir, lines } = measureRun([['/workload\\.mjs /workload\\.json', 1, 'boom']]);
  await assert.rejects(timing(dir, 1), /the workload failed/);
  assert.ok(at(lines(), /down -v --remove-orphans$/) >= 0);
});

test('compose puts the override right after compose.json', async () => {
  const dir = tmp();
  writeCompose(dir, { name: 'perf-x' });
  const log = fakeDocker(dir);
  await compose(dir, ['ps'], { override: 'compose-ref.json' });
  assert.match(log()[0].args.join(' '), /^compose -f compose\.json -f compose-ref\.json -p perf-x /);
});

test('lab.mjs timing runs the windows and checks its flags', () => {
  const { dir } = measureRun(SERVER);
  const r = cli('timing', dir, '--scale', '1', '--windows', '1');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { scale: 1, timing: 'timing/1.json', noise: null });
  assert.match(readFileSync(join(dir, 'timing', '1.json'), 'utf8'), /"windows"/);
  assert.match(cli('timing').err, /usage[^]*timing <runDir> --scale N/);
});
