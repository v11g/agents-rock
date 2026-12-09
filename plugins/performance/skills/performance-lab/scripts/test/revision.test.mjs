import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newRevision, readTrial, STEPS } from '../lib/trial-store.mjs';
import { tdir } from '../lib/trial-paths.mjs';
import { readJson, tmp } from './helpers.mjs';
import { nth } from './measure-helpers.mjs';
import { EDIT, jobs, logOf, rev, trial, trialRun } from './revision-helpers.mjs';

// Each sandbox's response check answers with its own counter: A and B differ only at $.at, so that path is masked.
function maskedRun() {
  const body = "process.stdout.write(JSON.stringify({ responses: [{ name: 'list', status: 200, body: { id: 1, at: n } }] }))";
  return trialRun([['--check /workload\\.json$', 0, '', nth(join(tmp(), 'checks'), body)]]);
}

const one = (async () => {
  const r = maskedRun();
  const { go, ctx } = jobs(r.dir);
  const n = trial(r.dir, 'p1', EDIT);
  await go(n, 1);
  return { ...r, n, ctx };
})();

test('revision runs five steps and records them', async () => {
  const { dir, n, ctx } = await one;
  const v = rev(dir, n, 1);
  assert.equal(v.status, 'done', v.error);
  assert.deepEqual(v.steps.map((s) => s.status), STEPS.map(() => 'done'));
  assert.ok(v.steps.every((s) => Number.isFinite(s.ms)));
  assert.match(v.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(v.diff.files, ['server.js']);
  assert.match(readFileSync(join(tdir(dir, n), 'v1.diff'), 'utf8'), /^\+\/\/ perf trial$/m);
  assert.deepEqual([v.measure.noise, v.measure.changePct, v.measure.baseMs, v.measure.revMs], [true, 0, 9, 9]);
  assert.equal(v.responses.status, 'same', JSON.stringify(v.responses));
  assert.deepEqual([v.pids, v.childRuns.length], [[], 3]);
  assert.equal(v.runs?.length, 3, 'the windows are kept for the trial page CPU panel');
  const log = logOf(dir, n, 1);
  assert.deepEqual(log.filter((l) => l.perf === 'step').map((l) => [l.n, l.name]), STEPS.map((s, i) => [i, s]));
  assert.ok(log.some((l) => l.type === 'assistant'), 'edit stream lines are kept raw');
  assert.ok(log.some((l) => l.perf === 'out' && /sandbox/.test(l.text)), 'step output lines');
  assert.ok(ctx.changes >= 5, 'onChange after every step');
  assert.equal(readTrial(dir, n).trial.target, 'list');
});

test('the baseline uses two sandboxes and stores the mask', async () => {
  const { dir, n, lines } = await one;
  const l = lines();
  assert.equal(l.filter((x) => /--check \/workload\.json$/.test(x)).length, 3, 'A, B and the revision');
  assert.equal(l.filter((x) => /\/workload\.mjs \/workload\.json$/.test(x)).length, 6, 'windows: 3 for A, none for B, 3 for the revision');
  const base = readJson(join(dir, 'applied', 'baseline-1.json'));
  assert.deepEqual(base.mask, { paths: [{ request: 'list', path: '$.at' }], requests: [], stable: true });
  assert.deepEqual([base.childRuns.length, base.runs.length, base.responses[0].body], [2, 3, { id: 1, at: 1 }]);
  assert.deepEqual([base.commit, base.scale, base.stable, base.status], [readJson(join(dir, 'run.json')).git.head, 1, true, 'done']);
  assert.deepEqual(base.childRuns, rev(dir, n, 1).childRuns.slice(0, 2));
  const b = base.childRuns[1];
  assert.equal(typeof readJson(join(dir, '..', b, 'run.json')).endedAt, 'string', 'B is down');
});

// Started by the first test that needs it: trialRun switches the lab home, so fixtures must not overlap.
let started;
const two = () => (started ??= (async () => {
  const r = trialRun();
  const { go, q } = jobs(r.dir);
  const n = trial(r.dir, 'p1', EDIT);
  newRevision(r.dir, n, { from: 'v1', brief: 'Again.\nEDIT: server.js\n' });
  const done = [go(n, 1), go(n, 2)];
  const early = [q.running().length, q.waiting().length, rev(r.dir, n, 2).status];
  await Promise.all(done);
  return { ...r, n, early };
})());

test('v2 from v1 starts at v1\'s commit', async () => {
  const { dir, n, sh } = await two();
  const [v1, v2] = [rev(dir, n, 1), rev(dir, n, 2)];
  assert.deepEqual([v1.status, v2.status], ['done', 'done'], v2.error);
  assert.equal(v2.start, v1.commit);
  assert.equal(sh('rev-parse', `${v2.branch}^`), v1.commit);
  assert.equal(readFileSync(join(v2.worktree, 'server.js'), 'utf8').split('// perf trial').length, 3);
  assert.ok(existsSync(join(dir, 'applied', String(n), 'v2.diff')));
});

test('v2 from a running v1 waits for it', async () => {
  const { dir, n, early } = await two();
  assert.deepEqual(early, [1, 1, 'queued'], 'v2 holds no job slot while v1 runs');
  assert.ok(rev(dir, n, 2).startedAt >= rev(dir, n, 1).endedAt);
});
