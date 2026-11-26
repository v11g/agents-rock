// Real Docker: Dockerfile refusals, build cancellation and the isolation order. Skipped unless PERF_E2E=1 with a Docker daemon.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { up } from '../lib/sandbox.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { cli, readJson, tmp } from './helpers.mjs';
import { NODE, SERVER_JS, hasDocker, labRun, listener, ok } from './e2e-helpers.mjs';
import './up-helpers.mjs'; // captures failure-cleanup stderr from in-process up()

const skip = !hasDocker && 'set PERF_E2E=1 (needs a Docker daemon)';
const TAIL = 'WORKDIR /srv/app\nCOPY server.js .\nUSER node\n';
const sleeping = (secs) => ({ ...NODE, buildArgs: { SECS: secs } });
const dockerOk = (args, input) => assert.equal(spawnSync('docker', args, { input, encoding: 'utf8' }).status, 0, args.join(' '));

// Real docker for everything; only the reach check answers "reached", as on a machine that leaks.
function leakyDocker() {
  const shim = join(tmp(), 'docker-shim.mjs');
  writeFileSync(shim, `#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
const args = process.argv.slice(2);
if (args.includes('/reach.mjs')) { console.log('{"reached":["shim:1"]}'); process.exit(0); }
process.exit(spawnSync('docker', args, { stdio: 'inherit' }).status ?? 1);
`, { mode: 0o755 });
  return shim;
}

// Names of the run's containers that started since a unix time. The project label keeps out same-second runs of other files.
function startedSince({ id, projectHash }, since) {
  const ev = spawnSync('docker', ['events', '--since', String(since), '--until', String(Math.floor(Date.now() / 1000) + 1), '--filter', 'type=container',
    '--filter', 'event=start', '--filter', `label=performance-lab.run=${id}`,
    '--filter', `label=performance-lab.project=${projectHash}`, '--format', '{{.Actor.Attributes.name}}'], { encoding: 'utf8' });
  return ev.stdout.trim().split('\n').filter(Boolean);
}

// up must refuse the project's Dockerfile before any build step can reach the listener.
async function refused(t, dockerfile, why) {
  const { dir } = labRun(t, { files: { Dockerfile: dockerfile, 'server.js': SERVER_JS }, sandbox: NODE });
  const r = cli('up', dir);
  assert.equal(r.status, 1);
  assert.match(r.err, why);
  assert.equal(readJson(join(dir, 'run.json')).images, undefined, 'nothing was built');
}

test('a project Dockerfile with ADD http://<host listener> never builds and the listener receives no request', { skip, timeout: 300e3 }, async (t) => {
  const l = await listener(t);
  await refused(t, `FROM node:22-alpine\nADD ${l.url}/add /x\n${TAIL}`, /ADD from a remote or variable source/);
  assert.deepEqual(l.hits, []);
});

test('a Dockerfile with RUN --network=default wget <listener> is refused and the listener receives no request', { skip, timeout: 300e3 }, async (t) => {
  const l = await listener(t);
  await refused(t, `FROM node:22-alpine\nRUN --network=default wget -qO- ${l.url}/run\n${TAIL}`, /RUN with network access/);
  assert.deepEqual(l.hits, []);
});

test('a local base with ONBUILD ADD http://<listener> is refused and the listener receives no request', { skip, timeout: 300e3 }, async (t) => {
  const l = await listener(t);
  const base = `perf-e2e-onbuild-${process.pid}`;
  dockerOk(['build', '-q', '-t', base, '-'], `FROM node:22-alpine\nONBUILD ADD ${l.url}/onbuild /x\n`);
  t.after(() => spawnSync('docker', ['image', 'rm', '-f', base]));
  await refused(t, `FROM ${base}\n${TAIL}`, /ONBUILD/);
  assert.deepEqual(l.hits, []);
});

// A project whose npm postinstall and image ENTRYPOINT both call url; the postinstall also leaves a marker file.
function callingHome(url) {
  const call = (path) => `fetch('${url}${path}', { signal: AbortSignal.timeout(3000) }).catch(() => {})`;
  const Dockerfile = `FROM node:22-alpine\nWORKDIR /srv/app\nCOPY . .\nRUN npm install\nENTRYPOINT ["node", "-e", "${call('/entry')}"]\nUSER node\n`;
  const life = `require('node:fs').writeFileSync('lifecycle-ran', '');\n${call('/life')};\n`;
  const pkg = JSON.stringify({ name: 'life', version: '1.0.0', scripts: { postinstall: 'node life.js' } });
  return { Dockerfile, 'package.json': pkg, 'life.js': life, 'server.js': SERVER_JS };
}

test('a project Dockerfile whose lifecycle script and ENTRYPOINT call a host listener cannot reach it', { skip, timeout: 300e3 }, async (t) => {
  const l = await listener(t);
  const { dir } = labRun(t, { files: callingHome(l.url), sandbox: NODE });
  ok('up', dir);
  assert.equal(readJson(join(dir, 'run.json')).build.network, 'none');
  assert.ok(readJson(join(dir, 'scenario.json')).imageFiles.includes('lifecycle-ran'), 'the lifecycle script ran during the build');
  assert.deepEqual(l.hits, []);
});

test('a build past its deadline is cancelled within 40 s and an immediate rebuild of the same Dockerfile completes', { skip, timeout: 600e3 }, async (t) => {
  const files = { Dockerfile: `FROM node:22-alpine\nARG SECS=0\nRUN --network=none sleep $SECS\n${TAIL}`, 'server.js': SERVER_JS };
  const slow = labRun(t, { files, sandbox: sleeping('600') });
  const saved = { ...DEADLINES };
  Object.assign(DEADLINES, { build: 5000 });
  t.after(() => Object.assign(DEADLINES, saved));
  const t0 = Date.now();
  await assert.rejects(up(slow.dir), /deadline/);
  assert.ok(Date.now() - t0 < 40e3, `${Date.now() - t0} ms`);
  Object.assign(DEADLINES, saved);
  const fast = labRun(t, { files, sandbox: sleeping('0') });
  ok('up', fast.dir);
});

test('when verification fails no supporting service has been started (its ENTRYPOINT calls a host listener)', { skip, timeout: 300e3 }, async (t) => {
  const l = await listener(t);
  const image = `perf-e2e-callhome-${process.pid}`;
  dockerOk(['build', '-q', '-t', image, '-'], `FROM node:22-alpine\nENTRYPOINT ["node", "-e", "fetch('${l.url}/svc').finally(() => setTimeout(() => {}, 1e6))"]\n`);
  t.after(() => spawnSync('docker', ['image', 'rm', '-f', image]));
  const services = [{ name: 'svc', image }];
  const { dir } = labRun(t, { fixture: 'node-server', sandbox: { ...NODE, services } });
  const since = Math.floor(Date.now() / 1000);
  const env = { ...process.env, PERFORMANCE_LAB_DOCKER: leakyDocker() };
  const r = spawnSync(process.execPath, [join(import.meta.dirname, '..', 'lab.mjs'), 'up', dir], { encoding: 'utf8', env });
  assert.match(r.stderr, /can reach this machine's services \(shim:1\)/);
  const started = startedSince(readJson(join(dir, 'run.json')), since);
  assert.ok(started.some((n) => /-loader-1$/.test(n)), started.join(','));
  assert.deepEqual(started.filter((n) => !/-loader-1$|-inspect$/.test(n)), []);
  assert.deepEqual(l.hits, []);
});
