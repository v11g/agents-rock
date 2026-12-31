import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCgroup, resources, checkLimits } from '../lib/cgroup.mjs';
import { writeCompose } from '../lib/compose.mjs';
import { fakeDocker } from './helpers.mjs';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'perf-lib');
const READERS = [['node', 'cgroup-read.cjs'], ['python3', 'cgroup_read.py']];
const NULLS = { memoryCurrent: null, memoryPeak: null, cpuUsec: null, ioRead: null, ioWrite: null };
const tmp = () => mkdtempSync(join(tmpdir(), 'cgroup-'));

function read([bin, file], files) {
  const dir = tmp();
  for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c);
  const r = spawnSync(bin, [join(LIB, file)], { env: { ...process.env, PERF_CGROUP: dir }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('both readers report counters and take the largest device in io.stat', () => {
  const files = { 'memory.current': '1000\n', 'memory.peak': '734003200\n',
    'cpu.stat': 'usage_usec 1200000\nuser_usec 1\n',
    'io.stat': '259:0 rbytes=10 wbytes=20 rios=1\n252:0 rbytes=5 wbytes=1 rios=1\n' };
  for (const reader of READERS) {
    assert.deepEqual(read(reader, files), { memoryCurrent: 1000, memoryPeak: 734003200, cpuUsec: 1200000,
      ioRead: 10, ioWrite: 20 }, reader[1]);
  }
});

test('a missing counter is null, and an empty io.stat is zero', () => {
  for (const reader of READERS) {
    assert.deepEqual(read(reader, {}), NULLS, reader[1]);
    assert.deepEqual(read(reader, { 'io.stat': '', 'memory.peak': '' }), { ...NULLS, ioRead: 0, ioWrite: 0 }, reader[1]);
  }
});

const snap = (cpuUsec, io = 0, mem = 500) => ({ memoryCurrent: mem, memoryPeak: mem, cpuUsec, ioRead: io, ioWrite: io });

test('resources subtracts the reader cost and divides by ok requests', () => {
  const r = resources({ first: snap(1000, 100), second: snap(1060, 110), after: snap(61060, 3110) }, 300, 15);
  assert.equal(r.cpuMs, 59.94);
  assert.ok(Math.abs(r.cpuMsPerRequest - 0.1998) < 1e-12);
  assert.ok(Math.abs(r.cores - 0.003996) < 1e-12);
  assert.deepEqual([r.readBytes, r.writeBytes, r.readPerRequest, r.memoryPeak, r.memoryCurrent], [2990, 2990, 2990 / 300, 500, 500]);
  assert.deepEqual(r.unavailable, []);
});

test('resources floors deltas at zero and has no per-request value without ok requests', () => {
  const r = resources({ first: snap(0), second: snap(100), after: snap(150) }, 0, 15);
  assert.deepEqual([r.cpuMs, r.cpuMsPerRequest, r.readPerRequest, r.writePerRequest], [0, null, null, null]);
});

test('all-null snapshots give null readings and list what is unavailable', () => {
  const { unavailable, ...readings } = resources({ first: NULLS, second: NULLS, after: NULLS }, 300, 15);
  assert.deepEqual(unavailable, ['memory', 'cpu', 'io']);
  assert.deepEqual(Object.values(readings), Array(9).fill(null));
});

const win = (over = {}) => ({ memoryPeak: 100, cpuMs: 60, cores: 0.5, readPerRequest: 10, writePerRequest: 10, ...over });
const states = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.state]));

test('checkLimits reports exceeded, pass, none and the worst window', () => {
  const r = checkLimits([win(), win({ memoryPeak: 734003200 })], { maxMemory: 700 * 1024 * 1024, maxCpu: 1, maxRead: 20 });
  assert.deepEqual(states(r), { memory: 'exceeded', cpu: 'pass', read: 'pass', write: 'none' });
  assert.equal(r.memory.worst, 734003200);
  assert.deepEqual(states(checkLimits([win()])), { memory: 'none', cpu: 'none', read: 'none', write: 'none' });
});

test('checkLimits never passes a window it cannot judge', () => {
  const limits = { maxMemory: 1000, maxCpu: 1, maxRead: 20, maxWrite: 5 };
  const r = checkLimits([win(), win({ cpuMs: 40, memoryPeak: null, readPerRequest: null })], limits);
  assert.deepEqual(states(r), { memory: 'unavailable', cpu: 'inconclusive', read: 'unavailable', write: 'exceeded' });
  assert.equal(checkLimits([win({ cpuMs: null, cores: null })], limits).cpu.state, 'unavailable');
  assert.equal(checkLimits([], limits).memory.state, 'unavailable');
});

function upDir(code, out) {
  const dir = tmp();
  writeCompose(dir, { name: 'perf-x' });
  const log = fakeDocker(dir, [['cgroup', code, out]]);
  return { dir, args: () => log()[0].args.join(' ') };
}

test('readCgroup runs the runtime reader inside the app container', async () => {
  const node = upDir(0, JSON.stringify(snap(5)) + '\n');
  assert.deepEqual(await readCgroup(node.dir, { runtime: 'node' }), snap(5));
  assert.match(node.args(), /exec -T -e PERF_CTL=1 -e NODE_OPTIONS= app node \/perf-lib\/cgroup-read\.cjs$/);
  const py = upDir(0, JSON.stringify(snap(5)));
  await readCgroup(py.dir, { runtime: 'python' });
  assert.match(py.args(), /exec -T -e PERF_CTL=1 app python \/perf-lib\/cgroup_read\.py$/);
});

test('readCgroup gives an all-null snapshot when the exec fails or prints nothing usable', async () => {
  for (const [code, out] of [[1, ''], [0, 'boom']]) {
    assert.deepEqual(await readCgroup(upDir(code, out).dir, { runtime: 'node' }), NULLS);
  }
});
