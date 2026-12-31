// Real Docker: Node images beyond the plain one (distroless, generic, multistage, preloads, build output, volumes, workers).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './helpers.mjs';
import { NODE, SERVER_JS, findings, hasDocker, inSandbox, labRun, ok, topSelf } from './e2e-helpers.mjs';

const skip = !hasDocker && 'set PERF_E2E=1 (needs a Docker daemon)';
const SLOW = { target: 'http://app:3000', seconds: 4, clients: 2, requests: [{ name: 'slow', method: 'GET', path: '/slow', weight: 1 }] };
const TAIL = 'WORKDIR /srv/app\nCOPY server.js .\nUSER node\n';
const fetchApp = (dir, path) => inSandbox(dir, ['exec', '-T', 'loader', 'node', '-e',
  `fetch('http://app:3000${path}').then((r) => r.text()).then(console.log)`]);

const NO_DATA = { stack: ['node'], verdict: { text: 'Nothing to fix.' }, proposals: [], ruledOut: [] };

// Two clean windows: each reads its memory peak, or says why not.
function timed(dir) {
  ok('timing', dir, '--scale', '1', '--windows', '2');
  const { windows } = readJson(join(dir, 'timing', '1.json'));
  assert.equal(windows.length, 2);
  for (const { resources: r } of windows) assert.ok(r.memoryPeak > 0 || r.unavailable.includes('memory'), JSON.stringify(r));
}

// up + one 1x window; returns the run dir and its findings.
function profiled(t, run) {
  const { dir, project } = labRun(t, { workload: SLOW, ...run });
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  return { dir, project, f: findings(dir, 1) };
}

function slowTops(f) {
  assert.equal(topSelf(f), 'slowFn', JSON.stringify(f.functions));
  assert.equal(f.profileMissing, undefined);
}

test('a non-root distroless image (gcr.io/distroless/nodejs22-debian12:nonroot) profiles with runtimeBin', { skip, timeout: 600e3 }, (t) => {
  const bin = '/nodejs/bin/node';
  const files = { Dockerfile: 'FROM gcr.io/distroless/nodejs22-debian12:nonroot\nWORKDIR /srv/app\nCOPY server.js .\nUSER nonroot\n',
    'server.js': SERVER_JS };
  const { f } = profiled(t, { files, sandbox: { ...NODE, command: [bin, 'server.js'], runtimeBin: bin } });
  slowTops(f);
});

test('a project without a Dockerfile builds with the generic one', { skip, timeout: 600e3 }, (t) => {
  const pkg = { name: 'g', version: '1.0.0' };
  const lock = { ...pkg, lockfileVersion: 3, requires: true, packages: { '': pkg } };
  const files = { 'package.json': JSON.stringify(pkg), 'package-lock.json': JSON.stringify(lock), 'server.js': SERVER_JS };
  const { dir } = labRun(t, { files, sandbox: { ...NODE, dockerfile: undefined }, workload: SLOW });
  ok('up', dir);
  timed(dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  writeFileSync(join(dir, 'data.json'), JSON.stringify(NO_DATA));
  assert.equal(ok('report', dir, '--json').schema, 'performance-lab/report@2');
  assert.equal(readJson(join(dir, 'run.json')).build.dockerfile, 'generic');
  slowTops(f);
});

test('a multistage Dockerfile with FROM builder AS production and FROM scratch builds', { skip, timeout: 600e3 }, (t) => {
  const Dockerfile = 'FROM node:22-alpine AS builder\nWORKDIR /build\nCOPY server.js .\n'
    + 'FROM scratch AS assets\nCOPY --from=builder /build/server.js /server.js\n'
    + 'FROM builder AS production\nWORKDIR /srv/app\nCOPY --from=assets /server.js .\nUSER node\n';
  const { dir, f } = profiled(t, { files: { Dockerfile, 'server.js': SERVER_JS }, sandbox: NODE });
  assert.equal(readJson(join(dir, 'run.json')).build.network, 'none');
  slowTops(f);
});

test('an image with NODE_OPTIONS=--require ./instrumentation.cjs still starts and is profiled', { skip, timeout: 600e3 }, (t) => {
  const files = { Dockerfile: `FROM node:22-alpine\nENV NODE_OPTIONS="--require ./instrumentation.cjs"\nCOPY instrumentation.cjs /srv/app/\n${TAIL}`,
    'instrumentation.cjs': "require('node:fs').writeFileSync('/tmp/instrumented', 'yes');\n", 'server.js': SERVER_JS };
  const { dir, f } = profiled(t, { files, sandbox: NODE });
  slowTops(f);
  assert.equal(inSandbox(dir, ['exec', '-T', 'app', 'cat', '/tmp/instrumented']), 'yes', 'the image preload still ran');
});

test('a TypeScript build with ignored dist output and no source maps keeps its slow function, marked as built', { skip, timeout: 600e3 }, (t) => {
  const stale = { 'dist/server.js': '// stale local build: git-ignored, never staged\n' };
  const sandbox = { ...NODE, command: ['node', 'dist/server.js'] };
  const { dir, project } = labRun(t, { fixture: 'node-ts', files: stale, sandbox, workload: SLOW });
  assert.equal(spawnSync('git', ['init', '-q', project]).status, 0);
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  const row = f.functions.find((r) => r.name === 'slowFn');
  assert.deepEqual([topSelf(f), row?.file, row?.built, f.unmapped], ['slowFn', 'dist/server.js', true, true], JSON.stringify(f.functions));
  assert.ok(!readJson(join(dir, 'scenario.json')).projectFiles.includes('dist/server.js'));
});

test('SQLite data seeded through seed survives app recreation (declared volume)', { skip, timeout: 600e3 }, (t) => {
  const sandbox = { ...NODE, volumes: [{ name: 'data', path: '/data' }] };
  const { dir } = labRun(t, { fixture: 'node-sqlite', sandbox, workload: SLOW });
  ok('up', dir);
  ok('seed', dir, '--', 'node', 'seed.js', '25');
  ok('profile', dir, '--scale', '1'); // recreates the app before and after the window
  assert.equal(fetchApp(dir, '/count'), '25');
  assert.equal(findings(dir, 1).endpoints.slow.failed, 0);
});

test('worker threads inherit the preload inside the image: a worker\'s slow function is profiled', { skip, timeout: 600e3 }, (t) => {
  const script = "const { Worker, isMainThread } = require('node:worker_threads');\n"
    + 'function workerSlow() { let x = 0; for (let i = 0; i < 4e7; i++) x += Math.sqrt(i); return x; }\n'
    + 'if (isMainThread) new Worker(__filename); else workerSlow();\n';
  const files = { Dockerfile: 'FROM node:22-alpine\nWORKDIR /srv/app\nCOPY script.js .\nUSER node\n', 'script.js': script };
  const sandbox = { ...NODE, kind: 'script', command: ['node', 'script.js'], port: undefined, readyPath: undefined };
  const { dir } = labRun(t, { files, sandbox });
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  const f = findings(dir, 1);
  assert.equal(f.script.exitCode, 0);
  assert.equal(topSelf(f), 'workerSlow', JSON.stringify(f.functions));
});
