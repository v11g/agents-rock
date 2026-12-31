import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runRounds } from '../lib/rounds.mjs';
import { buildRefImage } from '../lib/ref-image.mjs';
import { record } from '../lib/lab.mjs';
import { readJson } from './helpers.mjs';
import { SANDBOX } from './up-helpers.mjs';
import { measureRun } from './measure-helpers.mjs';

const SNAP = JSON.stringify({ memoryCurrent: 400, memoryPeak: 900, cpuUsec: 1000, ioRead: 0, ioWrite: 0 });
const LIST = { count: 10, ok: 10, failed: 0, failRate: 0, rps: 2, p50: 5, p95: 9, p99: 9 };
const LOAD = JSON.stringify({ seconds: 5, endpoints: { list: LIST }, pooled: LIST });
const SERVER = [['cgroup-read', 0, SNAP], ['/workload\\.mjs /workload\\.json', 0, LOAD]];

const ups = (lines) => lines().filter((l) => /up -d --no-deps --force-recreate app$/.test(l));

test('rounds alternate the images inside one sandbox: base and control on the reference one', async () => {
  const { dir, lines } = measureRun(SERVER);
  const seen = [];
  const out = await runRounds({ dir, opts: { log: (l) => seen.push(l) } }, { rounds: 7, seed: 3 });
  assert.deepEqual([out.length, out.filter((x) => x.round === 0).length, seen.length], [24, 3, 24]);
  assert.deepEqual(out.map((x) => x.w.routes.list.p50), Array(24).fill(5));
  for (const role of ['base', 'candidate', 'control']) assert.equal(out.filter((x) => x.role === role).length, 8);
  assert.deepEqual(ups(lines).map((l) => l.includes('-f compose-ref.json ')), out.map((x) => x.role !== 'candidate'));
});

test('an extension continues the numbering without a warm-up', async () => {
  const { dir } = measureRun(SERVER);
  const out = await runRounds({ dir, opts: {} }, { rounds: 2, seed: 3, from: 8 });
  assert.deepEqual(out.map((x) => x.round), [8, 8, 8, 9, 9, 9]);
});

test('cancelled rounds stop with an error', async () => {
  const { dir } = measureRun(SERVER);
  const child = { dir, opts: { signal: AbortSignal.abort() } };
  await assert.rejects(runRounds(child, { rounds: 1, seed: 1 }), /cancelled/);
});

test('the reference image is staged from the base code and named in compose-ref.json', async () => {
  const { dir, root, lines, run } = measureRun();
  const ref = join(root, 'wt');
  mkdirSync(join(ref, 'api'), { recursive: true });
  writeFileSync(join(ref, 'api', 'server.js'), 'base\n');
  record(dir, { git: { rel: 'api' } });
  const tag = await buildRefImage({ dir, opts: {} }, ref);
  assert.equal(tag, `perf-${run.projectHash}-${run.id}-ref-app`);
  assert.ok(existsSync(join(dir, 'src-ref', 'server.js')));
  assert.deepEqual(readJson(join(dir, 'compose-ref.json')).services, { app: { image: tag } });
  assert.ok(lines().some((l) => l.startsWith(`build -t perf-${run.projectHash}-${run.id}-ref-base `) && l.endsWith(' src-ref')));
});

const refOf = async (dir, root) => {
  const ref = join(root, 'wt');
  mkdirSync(ref, { recursive: true });
  writeFileSync(join(ref, 'server.js'), 'base\n');
  return ref;
};

test('the reference image is built with the same network rule as the candidate', async () => {
  const { dir, root, lines } = measureRun([], { ...SANDBOX, dockerfile: 'Dockerfile' });
  const ref = await refOf(dir, root);
  writeFileSync(join(ref, 'Dockerfile'), 'FROM node:22\n');
  record(dir, { allowBuildNetwork: true, build: { dockerfile: 'Dockerfile' } });
  await buildRefImage({ dir, opts: {} }, ref);
  const built = lines().find((l) => l.includes(' -f src-ref/Dockerfile '));
  assert.ok(built && !built.includes('--network=none'), built);
  const rec = readJson(join(dir, 'run.json'));
  assert.deepEqual([rec.build, rec.refBuild.dockerfile, rec.refBuild.network], [{ dockerfile: 'Dockerfile' }, 'Dockerfile', 'allowed']);
});

test('a second reference build keeps no deleted files and leaves the candidate build record', async () => {
  const { dir, root } = measureRun();
  const ref = await refOf(dir, root);
  writeFileSync(join(ref, 'old.js'), 'old\n');
  await buildRefImage({ dir, opts: {} }, ref);
  rmSync(join(ref, 'old.js'));
  await buildRefImage({ dir, opts: {} }, ref);
  assert.ok(existsSync(join(dir, 'src-ref', 'server.js')));
  assert.ok(!existsSync(join(dir, 'src-ref', 'old.js')));
  const rec = readJson(join(dir, 'run.json'));
  assert.deepEqual([rec.build, rec.refBuild.dockerfile], [undefined, 'generic']);
});
