import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { newRun, writeInside } from '../lib/lab.mjs';
import { newTrial, newRevision, readTrial, listTrials, updateRev, updateTrial } from '../lib/trial-store.mjs';
import { setup } from './helpers.mjs';

const DATA = { proposals: [
  { id: 'p1', title: 'Cache the item list!', where: [{ file: 'src/a.js' }], evidence: [{ ref: 'endpoint:10:list' }], ceiling: null },
  { id: 'p2', title: 'Index it', where: [], evidence: [{ ref: 'fn:1:src/a.js:3' }], ceiling: null },
] };
const FIND = (p95) => ({ endpoints: { list: { p95, ok: 9, failed: 0, count: 9, failRate: 0 }, slow: { p95: 99, ok: 9, failed: 0, count: 9, failRate: 0 } } });

const SCRIPT = { endpoints: {}, script: { seconds: 2, exitCode: 0 } };
const ONE = { proposals: [{ id: 'p2', title: 'x', evidence: [{ ref: 'fn:1:a.js:3' }] }] };

function run(project, lab) {
  const { dir } = newRun(lab, { project });
  writeInside(dir, 'data.json', DATA);
  writeInside(dir, 'findings/1.json', FIND(5));
  writeInside(dir, 'findings/10.json', FIND(50));
  return dir;
}

test('trial numbers count up across runs of the lab', () => {
  const { project, lab } = setup();
  const [a, b] = [run(project, lab), run(project, lab)];
  const t1 = newTrial(a, 'p1');
  assert.equal(newTrial(a, 'p2').n, 2);
  const t3 = newTrial(b, 'p1');
  assert.deepEqual([t1.n, t3.n], [1, 3]);
  assert.deepEqual([t1.slug, t1.scale, t1.target], ['cache-the-item-list', 10, 'list']);
  assert.deepEqual(listTrials(a).map((t) => t.trial.n), [1, 2]);
});

test('target stays null until the baseline picks it; a script run targets script', () => {
  const { project, lab } = setup();
  const dir = run(project, lab);
  const t = newTrial(dir, 'p2');
  assert.equal(t.target, null);
  assert.equal(updateTrial(dir, t.n, { target: 'slow' }).target, 'slow');
  assert.equal(readTrial(dir, t.n).trial.target, 'slow');
  assert.throws(() => updateTrial(dir, 99, {}), /no trial/);
  writeInside(dir, 'findings/1.json', SCRIPT);
  assert.equal(newTrial(dir, 'p1').scale, 10);
  const other = run(project, lab);
  writeInside(other, 'findings/1.json', SCRIPT);
  writeInside(other, 'data.json', ONE);
  assert.equal(newTrial(other, 'p2').target, 'script');
});

test('a run without findings is refused clearly', () => {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  writeInside(dir, 'data.json', DATA);
  assert.throws(() => newTrial(dir, 'p1'), /no findings/);
});

test('an unknown or repeated proposal is refused', () => {
  const { project, lab } = setup();
  const dir = run(project, lab);
  assert.throws(() => newTrial(dir, 'nope'), /unknown proposal/);
  newTrial(dir, 'p1');
  assert.throws(() => newTrial(dir, 'p1'), /already tried/);
});

test('a request id makes one revision only', () => {
  const { project, lab } = setup();
  const dir = run(project, lab);
  const { n, slug } = newTrial(dir, 'p1');
  const r1 = newRevision(dir, n, { from: 'baseline', brief: 'do it', request: 'q1' });
  assert.deepEqual(newRevision(dir, n, { from: 'baseline', brief: 'again', request: 'q1' }), r1);
  assert.equal(readTrial(dir, n).revs.length, 1);
  const r2 = newRevision(dir, n, { from: 'baseline', brief: 'other' });
  assert.deepEqual([r1.rev, r2.rev, r1.branch], [1, 2, `perf/${n}-${slug}-v1`]);
  assert.deepEqual(r1.steps.map((s) => s.name), ['branch', 'edit', 'sandbox', 'measure', 'record']);
  assert.ok(existsSync(join(dir, 'applied', String(n), 'brief-v2.md')));
});

test('revision from an unknown base is refused; v<k> bases on its branch', () => {
  const { project, lab } = setup();
  const dir = run(project, lab);
  const { n } = newTrial(dir, 'p1');
  assert.throws(() => newRevision(dir, n, { from: 'v9', brief: 'x' }), /unknown base/);
  const r1 = newRevision(dir, n, { from: 'baseline', brief: 'x' });
  assert.equal(newRevision(dir, n, { from: 'v1', brief: 'y' }).base, r1.branch);
});

test('updateRev merges a patch and readTrial returns it with an empty chat', () => {
  const { project, lab } = setup();
  const dir = run(project, lab);
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: 'x' });
  updateRev(dir, { n, k: 1 }, { status: 'running', pids: [{ pid: 4, start: 'x' }] });
  const t = readTrial(dir, n);
  assert.deepEqual([t.revs[0].status, t.revs[0].pids, t.revs[0].from], ['running', [{ pid: 4, start: 'x' }], 'baseline']);
  assert.deepEqual(t.chat, { session: null, messages: [] });
  assert.throws(() => updateRev(dir, { n, k: 7 }, {}), /no revision/);
  assert.throws(() => readTrial(dir, 0), /invalid trial/);
});
