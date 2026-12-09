import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { newRevision } from '../lib/trial-store.mjs';
import { revisionJob } from '../lib/revision.mjs';
import { startTime } from '../lib/pids.mjs';
import { until } from './remeasure-helpers.mjs';
import { jobs, rev, trial, trialRun } from './revision-helpers.mjs';

test('a failing edit fails the revision and frees the slot', async () => {
  const { dir, lines } = trialRun();
  const { go, q, ctx } = jobs(dir);
  const n = trial(dir, 'p1', 'please FAIL');
  newRevision(dir, n, { from: 'v1', brief: 'more' });
  await Promise.all([go(n, 1), go(n, 2)]);
  const [v1, v2] = [rev(dir, n, 1), rev(dir, n, 2)];
  assert.deepEqual([v1.status, v1.steps.map((s) => s.status)], ['failed', ['done', 'failed', 'pending', 'pending', 'pending']]);
  assert.match(v1.error, /exited with code 1/);
  assert.ok(v1.tail.some((l) => /boom/.test(l)), 'the last output lines are kept');
  assert.deepEqual([v2.status, v2.error, v2.steps[0].status], ['failed', 'base v1 did not finish', 'failed']);
  assert.deepEqual([q.running().length, q.waiting().length], [0, 0]);
  assert.equal(await ctx.slot.hold(async () => 'free'), 'free');
  assert.deepEqual(lines(), [], 'no sandbox was opened');
});

test('a revision whose job cannot open ends failed and its dependant is not stuck', async () => {
  const { dir } = trialRun();
  const { go } = jobs(dir);
  const n = trial(dir, 'p1', 'x');
  newRevision(dir, n, { from: 'v1', brief: 'y' });
  rmSync(join(dir, 'data.json'));
  await Promise.all([go(n, 1), go(n, 2)]);
  assert.deepEqual([rev(dir, n, 1).status, rev(dir, n, 2).status], ['failed', 'failed']);
  assert.match(rev(dir, n, 1).error, /data\.json|ENOENT/);
});

test('an edit that changes nothing fails', async () => {
  const { dir } = trialRun();
  const { go } = jobs(dir);
  const n = trial(dir, 'p1', 'Look, but do not touch.');
  await go(n, 1);
  assert.deepEqual([rev(dir, n, 1).status, rev(dir, n, 1).error], ['failed', 'the worker changed no file']);
});

test('cancel during the edit stops the worker, waits for it and marks the revision interrupted', async () => {
  const { dir } = trialRun();
  const { ctx, q } = jobs(dir);
  const n = trial(dir, 'p1', 'HANG');
  const job = revisionJob(ctx, dir, { n, k: 1 });
  const done = q.push(job);
  await until(() => rev(dir, n, 1).pids?.length);
  const [{ pid }] = rev(dir, n, 1).pids;
  await job.cancel();
  await done;
  const v = rev(dir, n, 1);
  assert.deepEqual([v.status, v.steps[1].status, v.pids, startTime(pid)], ['interrupted', 'interrupted', [], null]);
});
