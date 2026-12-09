import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newRun } from '../lib/lab.mjs';
import { buildCompose, escapeCompose, writeCompose } from '../lib/compose.mjs';
import { compose, inspectionArgs } from '../lib/docker.mjs';
import { setup, fakeDocker } from './helpers.mjs';

const run = { id: '20261125-120000', projectHash: 'abcd1234', dir: '/lab/runs/20261125-120000' };
const ctx = { image: { name: 'perf-img-app', user: 'node', workdir: '/srv', env: [] }, engineMajor: 29 };
const sandbox = { runtime: 'node', kind: 'server', command: ['node', 'server.js'], port: 3000, readyPath: '/',
  env: { DB_PASSWORD: 'pa$$word', GREETING: '${HOME}' }, volumes: [{ name: 'uploads', path: '/srv/uploads' }],
  services: [{ name: 'db', image: 'postgres:16', env: { POSTGRES_PASSWORD: 'pa$$word' } }] };
const LABELS = { 'performance-lab.project': 'abcd1234', 'performance-lab.run': '20261125-120000',
  'performance-lab.dir': '/lab/runs/20261125-120000' };
const ALLOWED = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
  'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY'];

test('compose puts every service on an internal network', () => {
  const c = buildCompose(sandbox, run, ctx);
  assert.deepEqual(Object.keys(c.services).sort(), ['app', 'db', 'loader']);
  for (const s of Object.values(c.services)) assert.deepEqual(s.networks, ['lab']);
  assert.equal(c.networks.lab.internal, true);
  assert.equal(c.networks.lab.enable_ipv6, false);
  assert.equal(c.networks.lab.driver_opts['com.docker.network.bridge.gateway_mode_ipv4'], 'isolated');
  assert.equal(c.name, 'perf-abcd1234-20261125-120000');
});

test('an engine older than 28 needs allowHostReach and then omits the gateway option', () => {
  const old = { ...ctx, engineMajor: 27 };
  assert.throws(() => buildCompose(sandbox, run, old), /--allow-host-reach/);
  const lab = buildCompose(sandbox, run, { ...old, allowHostReach: true }).networks.lab;
  assert.equal(lab.driver_opts, undefined);
  assert.equal(lab.internal, true);
});

test('every service carries project and run labels', () => {
  const c = buildCompose(sandbox, run, ctx);
  for (const o of [...Object.values(c.services), c.networks.lab, c.volumes.uploads]) assert.deepEqual(o.labels, LABELS);
});

test('dollar signs are escaped', () => {
  assert.equal(escapeCompose('pa$$word'), 'pa$$$$word');
  assert.equal(escapeCompose('${HOME}'), '$${HOME}');
  const c = buildCompose(sandbox, run, ctx);
  assert.equal(c.services.app.environment.DB_PASSWORD, 'pa$$$$word');
  assert.equal(c.services.app.environment.GREETING, '$${HOME}');
  assert.equal(c.services.db.environment.POSTGRES_PASSWORD, 'pa$$$$word');
});

test('declared volumes are mounted in app and kept across recreate', () => {
  const c = buildCompose(sandbox, run, ctx);
  assert.deepEqual(c.services.app.volumes, [{ type: 'volume', source: 'uploads', target: '/srv/uploads' }]);
  assert.ok(c.volumes.uploads, 'a named volume outlives its containers and --force-recreate');
  assert.equal(c.services.loader.volumes, undefined);
});

test('app entrypoint overrides the image ENTRYPOINT', () => {
  const { app } = buildCompose(sandbox, run, ctx).services;
  assert.deepEqual(app.entrypoint, ['node', 'server.js']);
  assert.deepEqual(app.command, []);
  assert.equal(app.image, 'perf-img-app');
  assert.equal(app.healthcheck, undefined);
});

test('python script and module launches are wrapped by perf_run.py', () => {
  const py = { ...sandbox, runtime: 'python', runtimeBin: '/usr/local/bin/python3',
    python: { script: 'main.py', args: ['--port', '8000'] } };
  assert.deepEqual(buildCompose(py, run, ctx).services.app.entrypoint,
    ['/usr/local/bin/python3', '/perf-lib/perf_run.py', '--script', 'main.py', '--', '--port', '8000']);
  const mod = { ...py, runtimeBin: undefined, python: undefined, command: ['uvicorn', 'app:app', '--port', '8000'] };
  assert.deepEqual(buildCompose(mod, run, ctx).services.app.entrypoint,
    ['python', '/perf-lib/perf_run.py', '--module', 'uvicorn', '--', 'app:app', '--port', '8000']);
});

test('postgres gets pg_stat_statements and a readiness check; loader idles', () => {
  const { db, loader } = buildCompose(sandbox, run, ctx).services;
  assert.deepEqual(db.command, ['postgres', '-c', 'shared_preload_libraries=pg_stat_statements']);
  assert.match(db.healthcheck.test.join(' '), /pg_isready/);
  assert.deepEqual([loader.image, loader.command], ['node:22-alpine', ['sleep', 'infinity']]);
  const named = { ...sandbox, services: [{ name: 'app', image: 'redis:7' }] };
  assert.throws(() => buildCompose(named, run, ctx), /reserved/);
});

test('compose runs with a reduced env and empty env file', async () => {
  const { root, project, lab } = setup();
  const { dir } = newRun(lab, { project });
  writeFileSync(join(project, '.env'), 'COMPOSE_PROJECT_NAME=evil\n');
  const log = fakeDocker(root);
  process.env.COMPOSE_FILE = join(project, 'evil.yml');
  writeCompose(dir, buildCompose(sandbox, { ...run, dir }, ctx));
  await compose(dir, ['ps']).finally(() => delete process.env.COMPOSE_FILE);
  const [call] = log();
  assert.deepEqual(call.args, ['compose', '-f', 'compose.json', '-p', 'perf-abcd1234-20261125-120000',
    '--env-file', 'empty.env', 'ps']);
  assert.equal(call.cwd, dir);
  assert.equal(readFileSync(join(dir, 'empty.env'), 'utf8'), '');
  // Node itself hands NODE_V8_COVERAGE to children while coverage runs.
  assert.deepEqual(Object.keys(call.env).filter((k) => !ALLOWED.includes(k) && k !== 'NODE_V8_COVERAGE'), []);
});

test('inspection containers run with no network and their own entrypoint', () => {
  const ctx = { run, dir: run.dir, image: 'img', runtimeBin: '/nodejs/bin/node', name: 'perf-x-inspect' };
  const args = inspectionArgs(ctx, ['/perf-lib/list-files.cjs', '/srv']);
  assert.deepEqual(args, ['run', '--rm', '--name', 'perf-x-inspect', '--network', 'none', '--entrypoint', '/nodejs/bin/node',
    '-e', 'NODE_OPTIONS=', '-e', 'PERF_CTL=1', '--label', 'performance-lab.project=abcd1234',
    '--label', 'performance-lab.run=20261125-120000', '--label', 'performance-lab.dir=/lab/runs/20261125-120000',
    'img', '/perf-lib/list-files.cjs', '/srv']);
});
