import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { profile } from '../lib/measure.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { readJson } from './helpers.mjs';
import { at } from './up-helpers.mjs';
import { measureRun, writePerf, NODE_PERF, SCRIPT, HANG } from './measure-helpers.mjs';

const CP = ['cp perf-\\S+-script:/perf', 0, '', writePerf(NODE_PERF)];

test('script kind runs to completion without probe or workload', async () => {
  const { dir, lines, run } = measureRun([CP], SCRIPT);
  await profile(dir, 1);
  const l = lines();
  const name = `perf-${run.projectHash}-${run.id}-script`;
  assert.ok(at(l, new RegExp(`run -T --no-deps --name ${name} -e PERF_WINDOW=all app$`)) >= 0);
  assert.deepEqual([at(l, /probe\.mjs/), at(l, /workload/), at(l, /perf-ctl/), at(l, /up -d/)], [-1, -1, -1, -1]);
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.deepEqual([f.script.exitCode, f.endpoints, f.queries, f.functions[0].name], [0, {}, [], 'main']);
  assert.ok(f.script.seconds >= 0);
});

test('script artifacts are copied before the container is removed, also after a failing exit', async () => {
  const { dir, lines } = measureRun([['run -T --no-deps', 2, ''], CP], SCRIPT);
  await profile(dir, 1);
  const l = lines();
  const cp = at(l, /^cp perf-\S+-script:\/perf \S+\/raw\/1$/);
  assert.ok(cp >= 0 && cp < at(l, /^rm -f perf-\S+-script$/));
  const f = readJson(join(dir, 'findings', '1.json'));
  assert.deepEqual([f.script.exitCode, f.functions.length], [2, 3]);
});

test('a script that never exits is stopped at its deadline and cleaned up', async () => {
  const { dir, lines } = measureRun([['run -T --no-deps', 0, '', HANG], CP], SCRIPT);
  const saved = { ...DEADLINES };
  Object.assign(DEADLINES, { script: 300, grace: 5000 });
  try {
    await assert.rejects(profile(dir, 1), /script passed its deadline/);
  } finally {
    Object.assign(DEADLINES, saved);
  }
  const l = lines();
  const order = [/^kill perf-\S+-script$/, /^cp perf-\S+-script:\/perf/, /^rm -f perf-\S+-script$/, /down -v --remove-orphans$/];
  const idx = order.map((re) => at(l, re));
  assert.ok(idx.every((i, n) => i >= 0 && (n === 0 || i > idx[n - 1])), idx.join(','));
});
