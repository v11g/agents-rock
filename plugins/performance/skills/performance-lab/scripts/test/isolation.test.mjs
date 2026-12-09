import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { up } from '../lib/sandbox.mjs';
import { hostPorts } from '../lib/host.mjs';
import { cli, readJson } from './helpers.mjs';
import { upRun, at } from './up-helpers.mjs';

const REACH = fileURLToPath(new URL('../reach.mjs', import.meta.url));
const reached = (list) => ['/reach.mjs', 0, JSON.stringify({ reached: list }) + '\n'];
const started = (l) => [/--wait/, /--entrypoint npm app/, /no-deps app$/].map((re) => at(l, re));

test('up stops before bootstrap when a listed host port is reachable even though the disposable listener is not', async () => {
  const { dir, lines, log } = upRun([reached(['host.docker.internal:5432'])]);
  await assert.rejects(up(dir), /can reach this machine's services \(host\.docker\.internal:5432\)/);
  const call = log().find((c) => c.args?.includes('/reach.mjs'));
  const ports = call.args.at(-1).split(',').map(Number);
  assert.ok(ports.length > 1 && ports.every(Number.isInteger), 'disposable listener + listed host ports');
  assert.equal(call.args.at(-3), 'host.docker.internal');
  assert.deepEqual(started(lines()), [-1, -1, -1]);
});

test('up stops when a host UDP listener receives a datagram', async () => {
  const send = "const d = await import('node:dgram'); const s = d.createSocket('udp4');"
    + " await new Promise((r) => s.send('x', Number(args[args.indexOf('/reach.mjs') + 2]), '127.0.0.1', r)); s.close();";
  const { dir, lines } = upRun([['/reach.mjs', 0, '{"reached":[]}\n', send]]);
  await assert.rejects(up(dir), /udp listener/);
  assert.deepEqual(started(lines()), [-1, -1, -1]);
});

test('when verification fails no supporting service has been started', async () => {
  const { dir, lines } = upRun([reached(['172.18.0.1:22'])]);
  await assert.rejects(up(dir), /can reach/);
  const l = lines();
  assert.ok(at(l, /up -d --no-deps loader$/) >= 0);
  assert.deepEqual(l.filter((x) => / up /.test(x) && !x.endsWith('loader')), []);
  assert.ok(at(l, /down -v --remove-orphans$/) > at(l, /reach\.mjs/));
});

test('--allow-host-reach is recorded', async () => {
  const { dir } = upRun([reached(['host.docker.internal:5432'])]);
  await up(dir, { allowHostReach: true });
  const run = readJson(join(dir, 'run.json'));
  assert.deepEqual([run.allowHostReach, run.hostReach, run.isolation], [true, ['host.docker.internal:5432'], 'weakened']);
});

test('an engine older than 28 stops without --allow-host-reach', async () => {
  const { dir, lines } = upRun([['^version', 0, '27.5.1\n']]);
  await assert.rejects(up(dir), /Docker Engine 27 .*needs 28/);
  assert.deepEqual(lines().filter((l) => l.startsWith('build')), []);
});

test('with --allow-host-reach on an older engine the compose file omits the gateway option and isolation is recorded as weakened', async () => {
  const { dir } = upRun([['^version', 0, '27.5.1\n']]);
  await up(dir, { allowHostReach: true });
  const lab = readJson(join(dir, 'compose.json')).networks.lab;
  assert.deepEqual([lab.internal, lab.driver_opts], [true, undefined]);
  assert.equal(readJson(join(dir, 'run.json')).isolation, 'weakened');
});

test('a remote DOCKER_HOST or context (tcp://, ssh://) is refused', async () => {
  const a = upRun([['context inspect', 0, 'ssh://me@box\n']]);
  await assert.rejects(up(a.dir), /ssh:\/\/me@box is not a local socket/);
  process.env.DOCKER_HOST = 'tcp://10.0.0.5:2375';
  try {
    const b = upRun();
    await assert.rejects(up(b.dir), /tcp:\/\/10\.0\.0\.5:2375 is not a local socket/);
    assert.deepEqual(b.lines().filter((l) => /^(build|ps|rm|network|volume|image)\b/.test(l)), []);
    assert.equal(cli('sweep').status, 1);
    assert.deepEqual(b.lines().filter((l) => /^(ps|rm|network|volume|image)\b/.test(l)), []);
  } finally {
    delete process.env.DOCKER_HOST;
  }
});

test('a gateway the engine prints as "invalid IP" (isolated mode) is not probed', async () => {
  const { dir, log } = upRun([['network inspect', 0, 'invalid IP \n']]);
  await up(dir);
  assert.equal(log().find((c) => c.args?.includes('/reach.mjs')).args.at(-3), 'host.docker.internal');
});

test('up stops when host ports cannot be listed', () => {
  assert.throws(() => hostPorts('linux', '/nonexistent-proc'), /cannot list this machine's listening ports/);
  assert.throws(() => hostPorts('sunos'), /cannot list/);
  assert.ok(hostPorts().every(Number.isInteger));
});

test('reach.mjs reports a reachable TCP port and sends a datagram to the UDP listener', { timeout: 10000 }, async () => {
  const tcp = createServer((s) => s.destroy()).listen(0, '127.0.0.1');
  const udp = createSocket('udp4').bind(0, '127.0.0.1');
  await Promise.all([once(tcp, 'listening'), once(udp, 'listening')]);
  const got = once(udp, 'message');
  const r = spawnSync(process.execPath, [REACH, '127.0.0.1', String(udp.address().port), `${tcp.address().port},1`], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout).reached, [`127.0.0.1:${tcp.address().port}`]);
  assert.equal(String((await got)[0]), 'performance-lab');
  tcp.close();
  udp.close();
});
