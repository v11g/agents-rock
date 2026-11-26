import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { up } from '../lib/sandbox.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { cli, readJson } from './helpers.mjs';
import { upRun, at, imageJson, SANDBOX, ID_APP, ID_BASE } from './up-helpers.mjs';

test('up starts services before the app and probes from loader', async () => {
  const { dir, lines } = upRun();
  await up(dir);
  const l = lines();
  const order = [/up -d --no-deps loader$/, /up -d --wait db$/, /up -d --no-deps app$/,
    /exec -T loader node \/probe\.mjs http:\/\/app:3000\/health 180$/].map((re) => at(l, re));
  assert.ok(order.every((i, n) => i >= 0 && (n === 0 || i > order[n - 1])), order.join(','));
  assert.ok(l.filter((x) => x.startsWith('compose')).every((x) => x.includes('-f compose.json -p perf-')));
});

test('up runs bootstrap before starting the app', async () => {
  const { dir, lines, run } = upRun();
  await up(dir);
  const l = lines();
  const boot = at(l, new RegExp(`run --rm --no-deps --name perf-${run.projectHash}-${run.id}-bootstrap --entrypoint npm app run migrate$`));
  assert.ok(boot > at(l, /up -d --wait db$/));
  assert.ok(boot < at(l, /up -d --no-deps app$/));
});

test('extension is created in the app database after bootstrap', async () => {
  const { dir, lines } = upRun();
  await up(dir);
  const l = lines();
  const ext = at(l, /exec -T db psql -U app -d shop -c CREATE EXTENSION IF NOT EXISTS pg_stat_statements$/);
  assert.ok(ext > at(l, /--entrypoint npm app/));
  assert.ok(ext < at(l, /up -d --no-deps app$/));
});

test('probe and workload are copied into loader before the first probe', async () => {
  const { dir, lines } = upRun();
  await up(dir);
  const l = lines();
  const probe = at(l, /\/probe\.mjs http/);
  for (const f of ['probe.mjs', 'workload.mjs']) {
    const cp = at(l, new RegExp(`cp \\S+/scripts/${f} loader:/${f}$`));
    assert.ok(cp >= 0 && cp < probe, f);
  }
});

test('up records project files, image files and the image root from an inspection container', async () => {
  const { dir, log, run } = upRun();
  await up(dir);
  const scenario = readJson(join(dir, 'scenario.json'));
  assert.deepEqual([scenario.projectFiles, scenario.imageRoot, scenario.imageFiles], [['server.js'], '/app', ['dist/server.js', 'server.js']]);
  const call = log().find((c) => c.args?.includes('/perf-lib/list-files.cjs'));
  assert.deepEqual(call.args.slice(-3), [`perf-${run.projectHash}-${run.id}-app`, '/perf-lib/list-files.cjs', '/app']);
  assert.ok(call.args.join(' ').includes(`--network none --entrypoint node`));
  assert.ok(call.args.includes(`performance-lab.dir=${dir}`));
});

test('the lab network is created with the isolated gateway mode', async () => {
  const { dir } = upRun();
  await up(dir);
  const lab = readJson(join(dir, 'compose.json')).networks.lab;
  assert.equal(lab.internal, true);
  assert.equal(lab.driver_opts['com.docker.network.bridge.gateway_mode_ipv4'], 'isolated');
  assert.deepEqual([readJson(join(dir, 'run.json')).isolation, readJson(join(dir, 'run.json')).emulated], ['enforced', undefined]);
});

test('an image of another architecture is recorded as emulated', async () => {
  const { dir } = upRun([['image inspect', 0, imageJson('riscv64')]]);
  await up(dir);
  assert.equal(readJson(join(dir, 'run.json')).emulated, 'riscv64');
});

test('up fails with app logs when the app never answers', () => {
  const { dir, lines } = upRun([['node /probe\\.mjs', 1, ''], [' logs ', 0, 'Error: listen EADDRINUSE :::3000\n']]);
  const r = cli('up', dir);
  assert.equal(r.status, 1);
  assert.match(r.err, /never answered at http:\/\/app:3000\/health/);
  assert.match(r.err, /EADDRINUSE/);
  const l = lines();
  assert.ok(at(l, /logs --no-color --tail 30 app$/) >= 0);
  assert.ok(at(l, /down -v --remove-orphans$/) >= 0);
  assert.ok(l.includes(`image rm ${ID_APP} ${ID_BASE}`));
  assert.ok(readJson(join(dir, 'run.json')).endedAt);
});

test('a failed app build still removes the base image', async () => {
  const { dir, lines } = upRun([['-f perf\\.Dockerfile', 1, 'boom\n']]);
  await assert.rejects(up(dir), /perf image failed/);
  assert.deepEqual(lines().filter((l) => l.startsWith('image rm')), [`image rm ${ID_BASE}`]);
});

// The fake build ignores nothing: on SIGINT it notes its exit 200 ms later, like a CLI finishing its cancel.
const HANG = "await new Promise(() => { process.on('SIGINT', () => setTimeout(() => { note({ exited: true }); process.exit(130); }, 200)); setTimeout(() => {}, 60000); })";

test('a build past its deadline is cancelled, no fallback starts before the CLI exits, earlier images are removed', async () => {
  const { dir, log } = upRun([['-f perf\\.Dockerfile', 0, '', HANG]]);
  const saved = { ...DEADLINES };
  Object.assign(DEADLINES, { build: 300, grace: 5000 });
  try {
    await assert.rejects(up(dir), /deadline/);
  } finally {
    Object.assign(DEADLINES, saved);
  }
  const entries = log().map((c) => (c.exited ? 'EXITED' : c.args.join(' ')));
  const exited = entries.indexOf('EXITED');
  assert.ok(exited > at(entries, /-f perf\.Dockerfile/));
  assert.deepEqual(entries.slice(exited + 1).filter((e) => /^build/.test(e)), []);
  assert.ok(entries.slice(exited).includes(`image rm ${ID_BASE}`));
});

test('a script run skips the app and its probe', async () => {
  const { dir, lines } = upRun([], { ...SANDBOX, kind: 'script', services: [], bootstrap: undefined, postgres: undefined });
  await up(dir);
  const l = lines();
  assert.deepEqual([at(l, /no-deps app$/), at(l, /probe\.mjs http/), at(l, /--wait/)], [-1, -1, -1]);
  assert.ok(readFileSync(join(dir, 'compose.json'), 'utf8').includes('loader'));
});

test('up refuses a run that already ended and starts nothing', async () => {
  const { dir, lines, run } = upRun();
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ ...run, endedAt: '2026-11-25T00:00:00.000Z' }));
  await assert.rejects(up(dir), new RegExp(`already ended; start again with lab\\.mjs init "${run.project}" --from ${run.id}`));
  assert.deepEqual(lines(), []);
});
