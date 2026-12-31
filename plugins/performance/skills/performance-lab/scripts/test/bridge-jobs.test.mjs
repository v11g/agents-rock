import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeJobs, closeTrial, consume, enqueue, stopAll } from '../lib/bridge-jobs.mjs';
import { addWorktree } from '../lib/worktree.mjs';
import { restore } from '../lib/bridge-restore.mjs';
import { addMessage, addRequest } from '../lib/trial-inbox.mjs';
import { newRevision, readTrial, updateRev } from '../lib/trial-store.mjs';
import { writeInside } from '../lib/lab.mjs';
import { startTime } from '../lib/pids.mjs';
import { readJson } from './helpers.mjs';
import { HANG } from './measure-helpers.mjs';
import { until } from './remeasure-helpers.mjs';
import { EDIT, rev, trial, trialRun } from './revision-helpers.mjs';

const LIB = new URL('../lib/', import.meta.url).href;
const trees = (lab) => (existsSync(join(lab, 'wt')) ? readdirSync(join(lab, 'wt')).filter((f) => /^\d+-v\d+$/.test(f)) : []);
// v1 is in its edit step and its worker's pid is recorded.
const editing = (dir, n) => rev(dir, n, 1).steps[1].status === 'running' && rev(dir, n, 1).pids?.length > 0;
const MEASURING = ['/workload\\.mjs /workload\\.json$', 0, '', `note({ measuring: true }); ${HANG}`];

test('close during edit, during measuring and with a queued v2 leaves no job, worktree or new revision', { timeout: 60e3 }, async () => {
  const r = trialRun([MEASURING]);
  const work = makeJobs({ rebuild: () => {} });
  const a = trial(r.dir, 'p1', 'HANG');
  newRevision(r.dir, a, { from: 'v1', brief: 'more' });
  const m = trial(r.dir, 'p3', EDIT);
  [[a, 1], [a, 2], [m, 1]].forEach(([n, k]) => enqueue(work, r.dir, { n, k }));
  await until(() => editing(r.dir, a) && r.log().some((c) => c.measuring));
  assert.equal(rev(r.dir, a, 1).steps[1].status, 'running', 'v1 is in its edit');
  addRequest(r.dir, a, { from: 'v1', brief: 'again' });
  await Promise.all([closeTrial(work, r.dir, a), closeTrial(work, r.dir, m)]);
  assert.deepEqual([work.jobs.size, work.queue.running().length, work.queue.waiting().length], [0, 0, 0]);
  assert.deepEqual([consume(work, r.dir, a), work.jobs.size], [[], 0], 'no revision from a request after close');
  assert.throws(() => addRequest(r.dir, a, { from: 'v1', brief: 'x' }), /closed/);
  const status = (n) => readTrial(r.dir, n).revs.map((v) => v.status);
  assert.deepEqual([status(a), status(m)], [['interrupted', 'interrupted'], ['interrupted']]);
  assert.deepEqual(trees(dirname(dirname(r.dir))), []);
  assert.match(r.sh('branch', '--list', 'perf/*'), new RegExp(`perf/${a}-.*-v1[\\s\\S]*perf/${m}-.*-v1`), 'branches stay');
  assert.ok(r.log().some((c) => c.exited), 'the measuring window was stopped');
});

test('close removes the worktrees even when a revision cleanup fails', { timeout: 30e3 }, async () => {
  const r = trialRun();
  const n = trial(r.dir, 'p1', 'x');
  const v1 = rev(r.dir, n, 1);
  await addWorktree(r.dir, { name: `${n}-v1`, branch: v1.branch, start: readJson(join(r.dir, 'run.json')).git.head });
  updateRev(r.dir, { n, k: 1 }, { childRuns: ['20000101-000000'] }); // no such run: its cleanup throws
  await closeTrial(makeJobs({ rebuild: () => {} }), r.dir, n);
  assert.deepEqual(trees(dirname(dirname(r.dir))), []);
  assert.equal(readTrial(r.dir, n).trial.closed, true);
});

test('stop while a revision is running ends it interrupted', { timeout: 30e3 }, async () => {
  const r = trialRun();
  const work = makeJobs({ rebuild: () => {} });
  const n = trial(r.dir, 'p1', 'HANG');
  newRevision(r.dir, n, { from: 'v1', brief: 'more' });
  [1, 2].forEach((k) => enqueue(work, r.dir, { n, k }));
  await until(() => editing(r.dir, n));
  const [{ pid }] = rev(r.dir, n, 1).pids;
  await stopAll(work);
  await until(() => work.jobs.size === 0);
  assert.deepEqual([rev(r.dir, n, 1).status, rev(r.dir, n, 2).status, startTime(pid), work.jobs.size], ['interrupted', 'queued', null, 0]);
});

// A bridge that runs v1 of trial n and is SIGKILLed during the build, as a crash would.
const BRIDGE = `import { runRevision } from '${LIB}revision.mjs';
import { makeOnce, makeSlot } from '${LIB}queue.mjs';
const [dir, n] = process.argv.slice(2);
await runRevision({ slot: makeSlot(), once: makeOnce() }, dir, { n: Number(n), k: 1 });`;

async function crashed(r, n) {
  writeFileSync(join(r.root, 'crash.mjs'), BRIDGE);
  const p = spawn(process.execPath, [join(r.root, 'crash.mjs'), r.dir, String(n)], { stdio: 'ignore' });
  await until(() => r.log().some((c) => c.building));
  p.kill('SIGKILL');
  await new Promise((done) => p.once('exit', done));
}

test('restart marks running revisions interrupted, kills their pids, downs their child run and requeues queued ones', { timeout: 60e3 }, async () => {
  const slow = 'note({ building: true }); await new Promise((r) => setTimeout(r, 3000));';
  const r = trialRun([['^build ', 0, '', slow]]);
  const n = trial(r.dir, 'p1', EDIT);
  newRevision(r.dir, n, { from: 'v1', brief: 'more' });
  await crashed(r, n);
  const before = rev(r.dir, n, 1);
  const q = addRequest(r.dir, n, { from: 'v1', brief: 'again' });
  const msg = addMessage(r.dir, n, 'hi');
  writeInside(r.dir, `applied/${n}/chat.json`, { session: null, messages: [{ ...msg, status: 'sent' }] });
  const work = makeJobs({ rebuild: () => {} });
  await restore(dirname(dirname(r.dir)), work);
  assert.deepEqual([rev(r.dir, n, 1).status, rev(r.dir, n, 3)?.request], ['interrupted', q.id]);
  await until(() => rev(r.dir, n, 2).endedAt && rev(r.dir, n, 3).endedAt);
  const ran = [2, 3].map((k) => rev(r.dir, n, k).error);
  assert.deepEqual(ran, ['base v1 did not finish', 'base v1 did not finish'], 'v2 requeued and the request became v3; both ran');
  assert.ok(before.pids.every((p) => startTime(p.pid) === null), 'recorded processes stopped');
  assert.equal(typeof readJson(join(r.dir, '..', before.childRuns[0], 'run.json')).endedAt, 'string');
  assert.equal(readTrial(r.dir, n).chat.messages[0].status, 'interrupted');
});

test('restart starts no work on a run made by 0.1, but still ends its running chat turn', async () => {
  const r = trialRun();
  const n = trial(r.dir, 'p1', EDIT);
  addRequest(r.dir, n, { from: 'v1', brief: 'again' });
  const sent = { ...addMessage(r.dir, n, 'hi'), status: 'sent' };
  writeInside(r.dir, `applied/${n}/chat.json`, { session: null, messages: [sent, { ...sent, id: 'm2', status: 'queued' }] });
  const { labVersion, ...old } = readJson(join(r.dir, 'run.json'));
  writeInside(r.dir, 'run.json', old);
  const work = makeJobs({ rebuild: () => {} });
  assert.deepEqual(await restore(dirname(dirname(r.dir)), work), [], 'no chat to deliver');
  const { revs, chat } = readTrial(r.dir, n);
  assert.deepEqual([work.jobs.size, revs.map((v) => v.status)], [0, ['queued']]);
  assert.deepEqual(chat.messages.map((m) => m.status), ['interrupted', 'queued']);
});
