import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from '../lib/lab.mjs';
import { up } from '../lib/sandbox.mjs';
import { seed, seedApi, seedSteps } from '../lib/seed-record.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { cli, readJson } from './helpers.mjs';
import { at, upRun } from './up-helpers.mjs';
import { measureRun, HANG } from './measure-helpers.mjs';

const SEED = { requests: [{ method: 'POST', path: '/items', body: { name: 'a' } }], repeat: 3 };
const SEED_EXEC = /exec -T loader node \/workload\.mjs --seed \/loader-seed\.json$/;

async function withDeadline(patch, work) {
  const saved = { ...DEADLINES };
  Object.assign(DEADLINES, patch, { grace: 5000 });
  try {
    await work();
  } finally {
    Object.assign(DEADLINES, saved);
  }
}

test('seed-record writes items, seconds and skip reasons', () => {
  const { dir } = measureRun();
  assert.equal(cli('seed-record', dir, '--scale', '10', '--items', '500', '--seconds', '42.5').status, 0);
  assert.deepEqual(readJson(join(dir, 'scales', '10.json')), { scale: 10, items: 500, seedSeconds: 42.5, steps: [] });
  assert.equal(cli('seed-record', dir, '--scale', '100', '--skip', 'seeding 10x took 3 min').status, 0);
  assert.deepEqual(readJson(join(dir, 'scales', '100.json')), { scale: 100, items: null, seedSeconds: null, skipped: 'seeding 10x took 3 min' });
  assert.match(cli('seed-record', dir, '--scale', '5', '--items', '1', '--seconds', '1').err, /invalid scale/);
  assert.match(cli('seed-record', dir, '--scale', '1').err, /--items and --seconds, or --skip/);
});

test('seed runs the seed argv with its own entrypoint and no profiler', () => {
  const { dir, lines, run } = measureRun();
  const r = cli('seed', dir, '--', 'node', 'scripts/seed.js', '--count', '100');
  assert.equal(r.status, 0, r.err);
  assert.equal(typeof JSON.parse(r.out).seconds, 'number');
  const l = lines();
  const name = `perf-${run.projectHash}-${run.id}-seed`;
  const argv = `run --rm -T --no-deps --name ${name} --entrypoint node -e NODE_OPTIONS= -e PERF_CTL=1 app scripts/seed.js --count 100`;
  assert.ok(l.some((x) => x.endsWith(argv)), l.join('\n'));
  assert.deepEqual([at(l, /perf-ctl|perf_ctl/), at(l, /up -d/)], [-1, -1]);
});

test('seed-api stops at the first failing request', async () => {
  const { dir, lines, root } = measureRun([['--seed', 1, '{"created":1,"failed":1}\nseed stopped at POST /items -> 500\n']]);
  writeFileSync(join(root, 'seed.json'), JSON.stringify(SEED));
  await assert.rejects(seedApi(dir, join(root, 'seed.json')), /seed-api failed[^]*POST \/items -> 500/);
  assert.ok(at(lines(), /down -v --remove-orphans$/) > at(lines(), SEED_EXEC));
});

test('a seed request with hanging headers or body is aborted and the run is cleaned up', () => {
  const { dir, lines, root } = measureRun([['--seed', 1, '{"created":0,"failed":1}\nseed stopped at POST /items -> aborted after 30 s\n']]);
  writeFileSync(join(root, 'seed.json'), JSON.stringify(SEED));
  const r = cli('seed-api', dir, join(root, 'seed.json'));
  assert.equal(r.status, 1);
  assert.match(r.err, /aborted after 30 s/);
  assert.ok(at(lines(), /down -v --remove-orphans$/) >= 0);
});

test('seed-api works right after up, before any profile', async () => {
  const { dir, lines, root } = upRun([['--seed', 0, '{"created":3,"failed":0}\n']]);
  await up(dir);
  writeFileSync(join(root, 'seed.json'), JSON.stringify(SEED));
  const out = await seedApi(dir, join(root, 'seed.json'));
  assert.deepEqual([out.created, out.failed, typeof out.seconds], [3, 0, 'number']);
  assert.deepEqual(readJson(join(dir, 'loader-seed.json')), { ...SEED, target: 'http://app:3000' });
  const l = lines();
  assert.ok(at(l, /cp \S+\/loader-seed\.json loader:\/loader-seed\.json$/) < at(l, SEED_EXEC));
  assert.equal(at(l, /perf-ctl/), -1);
  writeFileSync(join(root, 'bad.json'), JSON.stringify({ requests: [{ method: 'POST' }], repeat: 1 }));
  await assert.rejects(seedApi(dir, join(root, 'bad.json')), /seed file/);
});

test('a seed that never exits is stopped at its deadline and cleaned up', async () => {
  const { dir, lines } = measureRun([['--name \\S+-seed', 0, '', HANG]]);
  await withDeadline({ seed: 300 }, () => assert.rejects(seed(dir, ['node', 'seed.js']), /seed passed its deadline/));
  const l = lines();
  assert.ok(at(l, /^kill perf-\S+-seed$/) >= 0 && at(l, /^kill/) < at(l, /down -v --remove-orphans$/));
});

test('a bootstrap that never exits is stopped at its deadline and cleaned up', async () => {
  const { dir, lines } = upRun([['--name \\S+-bootstrap', 0, '', HANG]]);
  await withDeadline({ bootstrap: 300 }, () => assert.rejects(up(dir), /bootstrap passed its deadline/));
  const l = lines();
  assert.ok(at(l, /^kill perf-\S+-bootstrap$/) >= 0 && at(l, /^kill/) < at(l, /down -v --remove-orphans$/));
  assert.equal(at(l, /up -d --no-deps app$/), -1);
});

const pending = (dir) => readJson(join(dir, 'seeds-pending.json'));

test('seed records its argv only on success', async () => {
  const bad = measureRun([['--name \\S+-seed', 1, 'boom']]);
  await assert.rejects(seed(bad.dir, ['node', 'bad.js']), /seed failed/);
  assert.equal(existsSync(join(bad.dir, 'seeds-pending.json')), false);
  const ok = measureRun();
  await seed(ok.dir, ['node', 'seed.js', '--count', '5']);
  assert.deepEqual(pending(ok.dir), [{ kind: 'cmd', argv: ['node', 'seed.js', '--count', '5'] }]);
});

test('seed-api copies the seed file into the run', async () => {
  const { dir, root } = measureRun([['--seed', 0, '{"created":1,"failed":0}\n']]);
  writeFileSync(join(root, 'seed.json'), JSON.stringify(SEED));
  await seedApi(dir, join(root, 'seed.json'));
  assert.deepEqual(pending(dir), [{ kind: 'api', file: 'seeds/0.json' }]);
  assert.deepEqual(readJson(join(dir, 'seeds', '0.json')), SEED);
});

test('seed-record moves pending steps into the scale', async () => {
  const { dir } = measureRun();
  await seed(dir, ['node', 'a.js']);
  assert.equal(cli('seed-record', dir, '--scale', '1', '--items', '1', '--seconds', '1').status, 0);
  assert.deepEqual(readJson(join(dir, 'scales', '1.json')).steps, [{ kind: 'cmd', argv: ['node', 'a.js'] }]);
  assert.deepEqual(pending(dir), []);
  cli('seed-record', dir, '--scale', '10', '--skip', 'too slow');
  assert.equal(readJson(join(dir, 'scales', '10.json')).steps, undefined);
});

test('seedSteps returns scales 1 and 10 for scale 10', () => {
  const { dir } = measureRun();
  const put = (n, steps) => writeInside(dir, `scales/${n}.json`, { scale: n, steps });
  put(1, [{ kind: 'cmd', argv: ['a'] }]);
  put(10, [{ kind: 'cmd', argv: ['b'] }]);
  put(100, [{ kind: 'cmd', argv: ['c'] }]);
  assert.deepEqual(seedSteps(dir, 10).map((s) => s.argv[0]), ['a', 'b']);
  assert.deepEqual(seedSteps(dir, 1).map((s) => s.argv[0]), ['a']);
});
