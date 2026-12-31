import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, readJson } from './helpers.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, '..', '..', 'assets', 'perf-lib');
const FIX = join(HERE, 'fixtures', 'python');
const RUN = join(LIB, 'perf_run.py');
const hasPython3 = spawnSync('python3', ['--version']).status === 0;
const opt = { skip: !hasPython3 };
const apps = [];
after(() => apps.forEach((p) => p.kill()));

// perf_run.py as the lab launches it; script window (PERF_WINDOW=all) unless env says otherwise.
function runPy(args, env = { PERF_WINDOW: 'all' }) {
  const dir = tmp();
  const r = spawnSync('python3', [RUN, ...args], { cwd: FIX, encoding: 'utf8', env: { ...process.env, PERF_DIR: dir, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return { out: r.stdout, dir };
}

const samplesOf = (dir) => readJson(join(dir, readdirSync(dir).find((f) => f.endsWith('.samples.json'))));
const sum = (s, name) => s.frames.filter((f) => f.name === name).reduce((a, f) => ({ self: a.self + f.self, total: a.total + f.total }), { self: 0, total: 0 });
const threads = (mode) => samplesOf(runPy(['--script', 'threads.py', '--', mode]).dir);
const ctl = (dir, cmd) => spawnSync('python3', [join(LIB, 'perf_ctl.py'), cmd], { env: { ...process.env, PERF_DIR: dir, PERF_CTL: '1' } }).status;

function ready(app) {
  return new Promise((resolve, reject) => {
    app.stdout.on('data', (d) => /ready (\d+)/.test(String(d)) && resolve(Number(/ready (\d+)/.exec(String(d))[1])));
    app.on('exit', (code) => reject(new Error('server exited with ' + code)));
  });
}

// The server under perf_run.py in server mode, one start/stop window with 20 requests (20 x 50 ms of slow()).
async function serverWindow() {
  const dir = tmp();
  const app = spawn('python3', [RUN, '--script', 'server.py', '--'], { cwd: FIX, env: { ...process.env, PERF_DIR: dir } });
  apps.push(app);
  const port = await ready(app);
  assert.equal(ctl(dir, 'start'), 0);
  for (let i = 0; i < 20; i++) await (await fetch(`http://127.0.0.1:${port}/`)).text();
  assert.equal(ctl(dir, 'stop'), 0);
  return { dir, pid: app.pid, samples: readJson(join(dir, `${app.pid}.samples.json`)) };
}

test('perf_run runs a script\'s guarded __main__ block', opt, () => {
  const out = JSON.parse(runPy(['--script', 'main_guard.py', '--', 'a', '--b']).out);
  assert.deepEqual(out.argv, ['main_guard.py', 'a', '--b']);
  assert.equal(out.paths[0], FIX);
  assert.ok(!out.paths.includes(LIB));
});

test('a nested script can import its sibling', opt, () => {
  assert.equal(runPy(['--script', 'nested/sub/main.py', '--']).out.trim(), 'sibling 42');
});

test('-m with an uninstalled local module works', opt, () => {
  assert.equal(runPy(['--module', 'localpkg.mod', '--', 'x']).out.trim(), "mod ran ['x']");
});

test('a script given by a relative path is sampled under its absolute path, as python reports __main__', opt, () => {
  const files = new Set(threads('sleep').frames.filter((f) => f.name === 'spin').map((f) => f.file));
  assert.deepEqual([...files], [join(FIX, 'threads.py')]);
});

test('a project function sleeping in time.sleep is not counted as busy', opt, () => {
  const s = threads('sleep');
  assert.ok(sum(s, 'spin').total >= 20, JSON.stringify(sum(s, 'spin')));
  assert.ok(sum(s, 'napper').total <= 1);
});

test('a thread blocked in socket.recv is not counted', opt, () => {
  const s = threads('recv');
  assert.ok(sum(s, 'spin').total >= 20);
  assert.ok(sum(s, 'receiver').total <= 1);
});

test('a busy handler running beside idle threads tops the ranking and the denominator only holds busy observations', opt, () => {
  const t0 = Date.now();
  const s = threads('idle');
  assert.equal(s.frames.toSorted((a, b) => b.self - a.self)[0].name, 'spin');
  // One busy thread: its 10 ms CPU steps fit in the wall time; counting the three idle threads would not.
  assert.ok(s.busyObservations * 10 <= Date.now() - t0, JSON.stringify(s));
  assert.ok(sum(s, 'spin').total / s.busyObservations >= 0.8, JSON.stringify(s));
});

test('the sampler is not counted', opt, () => {
  const own = threads('idle').frames.filter((f) => f.file.endsWith('perf_run.py')).map((f) => f.name);
  assert.deepEqual(own.filter((n) => ['run', 'tick', 'observe', 'cpu_ticks', 'serve'].includes(n)), []);
});

test('two threads in one function never push its share above 1', opt, () => {
  const s = threads('two');
  const spin = sum(s, 'spin');
  assert.ok(spin.total <= s.busyObservations && spin.self <= s.busyObservations);
  assert.ok(spin.total / s.busyObservations >= 0.8);
});

test('perf_run samples a handler running on a worker thread', opt, async () => {
  const { samples } = await serverWindow();
  // 20 x 50 ms of CPU = 100 units of 10 ms; measured 85-92, also with every core busy (the rest lands on do_GET at
  // the next tick). Each request runs on a fresh thread whose CPU before its first tick must count (it did not: 41-61).
  assert.ok(sum(samples, 'slow').total >= 75, JSON.stringify(sum(samples, 'slow')));
});

test('perf_run samples only between start and stop', opt, async () => {
  const { samples } = await serverWindow();
  assert.ok(sum(samples, 'slow').total > 0);
  assert.equal(sum(samples, 'warmup').total, 0);
});

test('a script is sampled until exit', opt, () => {
  const { dir } = runPy(['--script', 'tail.py', '--']);
  assert.ok(readdirSync(dir).some((f) => f.endsWith('.done')));
  assert.ok(sum(samplesOf(dir), 'finale').total >= 10);
});

test('a script writes its own duration to script-time.json', opt, () => {
  const { dir } = runPy(['--script', 'tail.py', '--']);
  const { seconds } = readJson(join(dir, 'script-time.json'));
  assert.ok(seconds >= 0.1 && seconds < 30, String(seconds));
});

test('perf_ctl is never sampled', opt, async () => {
  const { dir, pid } = await serverWindow();
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.started')), [`${pid}.started`]);
});

test('pkg_files lists the own dist\'s installed Python files and top-level names', opt, () => {
  const site = join(tmp(), 'lib', 'site');
  const record = ['shop/__init__.py', 'shop/cart.py', 'acme/shop/tax.py', 'shop/__pycache__/cart.cpython-314.pyc',
    'shop/data.json', 'shop-1.0.dist-info/RECORD', '../../bin/shop'];
  // importlib.metadata skips RECORD entries whose file is missing, so the dist is laid out for real.
  for (const f of record) {
    mkdirSync(dirname(join(site, f)), { recursive: true });
    writeFileSync(join(site, f), '');
  }
  writeFileSync(join(site, 'shop-1.0.dist-info', 'METADATA'), 'Metadata-Version: 2.1\nName: shop\nVersion: 1.0\n');
  writeFileSync(join(site, 'shop-1.0.dist-info', 'RECORD'), record.map((f) => f + ',,\n').join(''));
  const r = spawnSync('python3', [join(LIB, 'pkg_files.py'), 'shop'], { encoding: 'utf8', env: { ...process.env, PYTHONPATH: site } });
  assert.deepEqual(JSON.parse(r.stdout), { ownPackages: ['acme', 'shop'], packageRoots: ['acme/shop/tax.py', 'shop/__init__.py', 'shop/cart.py'] });
});

test('PERF_WINDOW=time records the script duration and never samples', opt, () => {
  const { dir } = runPy(['--script', 'tail.py', '--'], { PERF_WINDOW: 'time' });
  assert.ok(readJson(join(dir, 'script-time.json')).seconds >= 0.1);
  assert.deepEqual(readdirSync(dir), ['script-time.json']);
});
