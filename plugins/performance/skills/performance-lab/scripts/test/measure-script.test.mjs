import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { profile } from '../lib/measure.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { readJson, tmp } from './helpers.mjs';
import { at } from './up-helpers.mjs';
import { measureRun, writePerf, nth, NODE_PERF, SCRIPT, HANG } from './measure-helpers.mjs';

const CP = ['cp perf-\\S+-script:/perf', 0, '', writePerf({ ...NODE_PERF, 'script-time.json': '{"seconds":0.5}' })];
const SLOW = 'await new Promise((r) => setTimeout(r, 300));';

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

test('script seconds come from the in-container timer, not container start, copy or removal', async () => {
  const cp = SLOW + writePerf({ ...NODE_PERF, 'script-time.json': '{"seconds":0.05}' });
  const { dir } = measureRun([['run -T --no-deps', 0, '', SLOW], ['cp perf-\\S+-script:/perf', 0, '', cp], ['^rm -f', 0, '', SLOW]], SCRIPT);
  await profile(dir, 1);
  assert.equal(readJson(join(dir, 'findings', '1.json')).script.seconds, 0.05);
});

test('a missing script-time file makes the window invalid', async () => {
  const { dir } = measureRun([['cp perf-\\S+-script:/perf', 0, '', writePerf(NODE_PERF)]], SCRIPT);
  await profile(dir, 1);
  assert.deepEqual(readJson(join(dir, 'findings', '1.json')).script, { exitCode: 0, seconds: null });
});

const PY_PERF = { '7.samples.json': JSON.stringify({ intervalMs: 10, ticks: 9, busyObservations: 4,
  frames: [{ file: '/app/src/a.js', line: 3, name: 'main', self: 4, total: 4 }] }) };

for (const [kind, sandbox, perf] of [['node', SCRIPT, NODE_PERF], ['python', { ...SCRIPT, runtime: 'python' }, PY_PERF]]) {
  test(`a script run keeps seconds and exit code of every window (${kind})`, async () => {
    const run = nth(join(tmp(), 'n'), 'if (n === 2) process.exit(3);');
    const cp = nth(join(tmp(), 'n'), writePerf(perf) + `
      const fs = await import('node:fs'); fs.writeFileSync(args.at(-1) + '/perf/script-time.json', JSON.stringify({ seconds: n / 10 }));`);
    const { dir } = measureRun([['run -T --no-deps', 0, '', run], ['cp perf-\\S+-script:/perf', 0, '', cp]], sandbox);
    const out = await profile(dir, 1, { runs: 3 });
    assert.deepEqual(out.runs.map((r) => r.script), [{ exitCode: 0, seconds: 0.1 }, { exitCode: 3, seconds: 0.2 }, { exitCode: 0, seconds: 0.3 }]);
    assert.deepEqual(out.runs.map((r) => r.endpoints), [{}, {}, {}]);
    assert.deepEqual(out.runs.map((r) => 'cpu' in r), kind === 'node' ? [true, true, true] : [false, false, false]);
  });
}
