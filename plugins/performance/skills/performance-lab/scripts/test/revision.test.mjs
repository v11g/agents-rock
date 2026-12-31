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
  assert.deepEqual([v.status, v.steps.map((s) => s.status)], ['done', STEPS.map(() => 'done')], v.error);
  assert.ok(v.steps.every((s) => Number.isFinite(s.ms)));
  assert.match(v.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(v.diff.files, ['server.js']);
  assert.match(readFileSync(join(tdir(dir, n), 'v1.diff'), 'utf8'), /^\+\/\/ perf trial$/m);
  assert.deepEqual([v.measure.goal, v.measure.target, v.measure.verdict], ['speed', 'list', 'inconclusive']);
  assert.deepEqual(['base', 'candidate', 'control'].map((g) => v.measure.groups[g].length), [7, 7, 7]);
  assert.equal(v.rounds.length, 21, 'counted rounds only');
  assert.deepEqual(v.rounds[0], { round: 1, role: v.rounds[0].role, p50: 5, memoryPeak: 900, cpuMsPerRequest: v.rounds[0].cpuMsPerRequest, io: 0 });
  assert.deepEqual([v.responses.status, v.pids, v.childRuns.length], ['same', [], 1], JSON.stringify(v.responses));
  const log = logOf(dir, n, 1);
  assert.deepEqual(log.filter((l) => l.perf === 'step').map((l) => [l.n, l.name]), STEPS.map((s, i) => [i, s]));
  assert.ok(log.some((l) => l.type === 'assistant'), 'edit stream lines are kept raw');
  assert.ok(log.some((l) => l.perf === 'out' && /sandbox/.test(l.text)), 'step output lines');
  assert.ok(ctx.changes >= 5, 'onChange after every step');
  assert.equal(readTrial(dir, n).trial.target, 'list');
});

test('one sandbox checks the candidate, then the reference twice for the mask; no baseline file', async () => {
  const { dir, n, lines } = await one;
  const l = lines();
  assert.equal(l.filter((x) => /--check \/workload\.json$/.test(x)).length, 3, 'the candidate, then the reference twice');
  assert.equal(l.filter((x) => /\/workload\.mjs \/workload\.json$/.test(x)).length, 24, 'a warm-up round and 7 counted rounds of 3');
  assert.ok(l.some((x) => /^build -t perf-\S+-ref-base /.test(x)), 'the reference image is built');
  assert.ok(!existsSync(join(dir, 'applied', 'baseline-1.json')));
  const child = rev(dir, n, 1).childRuns[0];
  assert.equal(typeof readJson(join(dir, '..', child, 'run.json')).endedAt, 'string', 'the sandbox is down');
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
