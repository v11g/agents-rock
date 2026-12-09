// Real Docker: builds fixture images, runs the lab end to end. Skipped unless PERF_E2E=1 with a Docker daemon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './helpers.mjs';
import { NODE, findings, hasDocker, inSandbox, labRun, listener, ok, topSelf } from './e2e-helpers.mjs';

const skip = !hasDocker && 'set PERF_E2E=1 (needs a Docker daemon)';
const engine = hasDocker && Number(spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8' }).stdout.split('.')[0]);
const SCRIPT = { ...NODE, kind: 'script', command: ['node', 'script.js'], port: undefined, readyPath: undefined };
const get = (name, path, weight = 1) => ({ name, method: 'GET', path, weight });
const SLOW = { target: 'http://app:3000', seconds: 4, clients: 2, requests: [get('slow', '/slow')] };
const SEED = { requests: [{ method: 'POST', path: '/items', body: { a: 1 } }], repeat: 3 };
const names = (f) => f.functions.map((r) => r.name);

function checkWindow(dir, scale) {
  const f = findings(dir, scale);
  assert.equal(topSelf(f), 'slowFn', JSON.stringify(f.functions));
  assert.ok(f.functions.find((r) => r.name === 'slowFn').share > 0.8);
  assert.ok(!names(f).includes('startupWork'));
  assert.equal(f.timeKind, 'cpu');
  const hits = Number(inSandbox(dir, ['exec', '-T', 'loader', 'node', '-e', "fetch('http://app:3000/hits').then((r) => r.text()).then(console.log)"]));
  assert.ok(f.endpoints.slow.ok > 0 && hits >= f.endpoints.slow.ok, `hits ${hits}, ok ${f.endpoints.slow.ok}`);
}

test('node server: slow function tops the ranking and startup work is absent; the configured requests reach the app; 1x then 10x both produce findings',
  { skip, timeout: 600e3 }, (t) => {
    const { dir } = labRun(t, { fixture: 'node-server', sandbox: NODE, workload: SLOW });
    ok('up', dir);
    const seedFile = join(dir, '..', 'seed.json');
    writeFileSync(seedFile, JSON.stringify(SEED));
    assert.equal(ok('seed-api', dir, seedFile).created, 3, 'seed-api works right after up');
    ok('seed-record', dir, '--scale', '1', '--items', '3', '--seconds', '1');
    for (const scale of ['1', '10']) {
      ok('profile', dir, '--scale', scale);
      checkWindow(dir, scale);
    }
  });

test('an app that crashes mid-window: findings still build and say the profile is missing', { skip, timeout: 600e3 }, (t) => {
  const workload = { ...SLOW, requests: [get('slow', '/slow'), get('crash', '/crash')] };
  const { dir } = labRun(t, { fixture: 'node-server', sandbox: NODE, workload });
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  assert.equal(f.profileMissing, 'app exited (code 3) during the window');
  assert.ok('slow' in f.endpoints && 'crash' in f.endpoints);
  assert.ok(existsSync(join(dir, 'raw', '1', 'app.log')));
  assert.equal(JSON.parse(inSandbox(dir, ['ps', '--format', 'json', 'app']).split('\n')[0]).State, 'running', 'restarted after the window');
});

test('on this machine the isolated network blocks TCP and UDP to the host',
  { skip: skip || (engine < 28 && `Docker Engine ${engine} < 28 has no isolated gateway mode`), timeout: 600e3 }, async (t) => {
    const l = await listener(t);
    const { dir } = labRun(t, { fixture: 'node-script', sandbox: SCRIPT });
    ok('up', dir); // up's own check: host TCP ports, a host UDP and a host TCP listener all unreachable from loader
    const run = readJson(join(dir, 'run.json'));
    assert.deepEqual([run.isolation, run.hostReach], ['enforced', undefined]);
    const js = `fetch('${l.url}/iso', { signal: AbortSignal.timeout(3000) }).then(() => console.log('reached'), () => console.log('blocked'))`;
    assert.equal(inSandbox(dir, ['exec', '-T', 'loader', 'node', '-e', js]), 'blocked');
    assert.deepEqual(l.hits, []);
  });

test('node script with its own ENTRYPOINT: slow function tops the ranking', { skip, timeout: 600e3 }, (t) => {
  const { dir } = labRun(t, { fixture: 'node-script', sandbox: SCRIPT });
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  assert.equal(f.script.exitCode, 0, 'the sandbox command ran, not the image ENTRYPOINT (exit 9)');
  assert.equal(topSelf(f), 'slowFn', JSON.stringify(f.functions));
  assert.ok(names(f).includes('main'));
});

test('python threading server: the slow handler on a worker thread tops the ranking', { skip, timeout: 600e3 }, (t) => {
  const sandbox = { ...NODE, runtime: 'python', command: ['python', 'server.py'], port: 8000 };
  const workload = { ...SLOW, target: 'http://app:8000' };
  const { dir } = labRun(t, { fixture: 'python-server', sandbox, workload });
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  assert.equal(f.timeKind, 'cpu-sampled');
  assert.equal(topSelf(f), 'do_GET', JSON.stringify(f.functions));
  assert.equal(f.functions[0].name, 'do_GET');
  assert.ok(f.functions[0].share > 0.5);
  assert.match(readFileSync(join(dir, 'compose.json'), 'utf8'), /perf_run\.py/);
});
