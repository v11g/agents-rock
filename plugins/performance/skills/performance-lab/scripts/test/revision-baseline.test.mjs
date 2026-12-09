import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { EDIT, jobs, rev, trial, trialRun } from './revision-helpers.mjs';

const checks = (lines) => lines().filter((x) => /--check \/workload\.json$/.test(x)).length;

test('baseline is measured once for two trials', async () => {
  const { dir, lines } = trialRun();
  const { go } = jobs(dir);
  const [a, b] = [trial(dir, 'p1', EDIT), trial(dir, 'p3', EDIT)];
  await Promise.all([go(a, 1), go(b, 1)]);
  assert.deepEqual([rev(dir, a, 1).status, rev(dir, b, 1).status], ['done', 'done']);
  assert.equal(checks(lines), 4, 'A and B once, then one per revision');
  assert.equal(rev(dir, a, 1).childRuns.length + rev(dir, b, 1).childRuns.length, 4);
});

test('a restarted bridge reuses the stored baseline', async () => {
  const { dir, lines } = trialRun();
  const [a, b] = [trial(dir, 'p1', EDIT), trial(dir, 'p3', EDIT)];
  await jobs(dir).go(a, 1);
  const before = checks(lines);
  await jobs(dir).go(b, 1); // a fresh queue, slot and single flight, as after a restart
  assert.equal(rev(dir, b, 1).status, 'done', rev(dir, b, 1).error);
  assert.equal(checks(lines) - before, 1, 'only the revision checks its responses');
  assert.equal(rev(dir, b, 1).childRuns.length, 1, 'no baseline sandbox');
});

test('two trials at different scales get their own baselines', async () => {
  const { dir, lines } = trialRun();
  const { go } = jobs(dir);
  const [a, b] = [trial(dir, 'p1', EDIT), trial(dir, 'p2', EDIT)];
  await Promise.all([go(a, 1), go(b, 1)]);
  assert.deepEqual([rev(dir, a, 1).status, rev(dir, b, 1).status], ['done', 'done'], rev(dir, b, 1).error);
  assert.equal(checks(lines), 6);
  assert.ok(existsSync(join(dir, 'applied', 'baseline-1.json')) && existsSync(join(dir, 'applied', 'baseline-10.json')));
});
