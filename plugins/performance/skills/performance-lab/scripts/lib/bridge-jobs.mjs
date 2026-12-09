import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { briefFor } from './brief.mjs';
import { makeOnce, makeQueue, makeSlot } from './queue.mjs';
import { restoreRevision, revisionJob } from './revision.mjs';
import { newRevision, newTrial, readTrial, updateTrial } from './trial-store.mjs';
import { open, read } from './trial-paths.mjs';
import { interruptChat, requestsOf } from './trial-inbox.mjs';
import { removeWorktree } from './worktree.mjs';

// The lab's revision work: one queue (3 at once), one measuring slot, one single flight.
// hooks: {rebuild(runDir), notify?(runDir), log?(runDir, n)}; jobs: queued and running jobs by run, trial and revision;
// chats: the running chat drain of a trial (chat.mjs), by run and trial.
export function makeJobs(hooks) {
  const work = { queue: makeQueue({ limit: 3 }), jobs: new Map(), chats: new Map(), hooks };
  work.ctx = { slot: makeSlot(), once: makeOnce(), onChange: (runDir) => changed(work, runDir),
    onLog: (runDir, n) => hooks.log?.(runDir, n) };
  return work;
}

// Pages are rebuilt from the data, then open pages get `update`. A failed rebuild is logged; the data stays.
export async function changed(work, runDir) {
  try {
    await work.hooks.rebuild(runDir);
    work.hooks.notify?.(runDir);
  } catch (e) {
    console.error(`rebuild ${runDir}: ${e.message}`);
  }
}

export function proposalOf(runDir, id) {
  const { dir } = open(runDir);
  const data = existsSync(join(dir, 'data.json')) ? read(dir, 'data.json') : {};
  return (data.proposals ?? []).find((p) => p.id === id);
}

// at: {n, k}. A revision already queued or running is not queued twice.
export function enqueue(work, runDir, at) {
  const key = `${runDir}#${at.n}#${at.k}`;
  if (work.jobs.has(key)) return work.jobs.get(key);
  const job = revisionJob(work.ctx, runDir, at);
  work.jobs.set(key, job);
  work.queue.push(job).catch(() => {}).finally(() => work.jobs.delete(key));
  return job;
}

// Try: a new trial and its v1 from the proposal's brief, queued.
export function startTrial(work, runDir, proposalId) {
  if (!open(runDir).run.git) throw new Error('the project is not a git repository with a commit');
  const trial = newTrial(runDir, proposalId);
  newRevision(runDir, trial.n, { from: 'baseline', brief: briefFor(proposalOf(runDir, proposalId), trial) });
  enqueue(work, runDir, { n: trial.n, k: 1 });
  changed(work, runDir);
  return trial.n;
}

// requests.json entries become revisions once (by request id) and are queued. Nothing on a closed trial.
export function consume(work, runDir, n) {
  const { trial } = readTrial(runDir, n);
  if (trial.closed) return [];
  const proposal = proposalOf(runDir, trial.proposal);
  const revs = requestsOf(runDir, n).map((q) => newRevision(runDir, n,
    { from: q.from, brief: briefFor(proposal, trial, q.brief), request: q.id }));
  revs.filter((r) => r.status === 'queued').forEach((r) => enqueue(work, runDir, { n, k: r.rev }));
  return revs;
}

async function removeTrees(runDir, n) {
  const { lab } = open(runDir);
  for (const { rev } of readTrial(runDir, n).revs) {
    const path = join(lab, 'wt', `${n}-v${rev}`);
    if (existsSync(path)) await removeWorktree(path);
  }
}

// Closed first, so nothing new starts; waiting jobs leave the queue, running ones are cancelled (Task 6 cleanup) and
// awaited (and so is a chat turn), what is left queued is marked interrupted, and the trial's worktrees go. Its branches stay.
export async function closeTrial(work, runDir, n) {
  updateTrial(runDir, n, { closed: true, closedAt: new Date().toISOString() });
  const mine = [...work.jobs.values()].filter((j) => j.runDir === runDir && j.at.n === n);
  mine.forEach((j) => work.queue.drop(j));
  await Promise.allSettled([...mine.map((j) => j.cancel()), work.chats.get(`${runDir}#${n}`)?.cancel()]);
  await interruptChat(runDir, n);
  const left = readTrial(runDir, n).revs.filter((r) => r.status === 'queued' || r.status === 'running');
  for (const r of left) await restoreRevision(runDir, { n, k: r.rev }).catch((e) => console.error(`close: ${e.message}`));
  await removeTrees(runDir, n);
  await changed(work, runDir);
}

// Bridge stop: waiting jobs leave the queue (still queued on disk, for the next bridge); running ones are cancelled.
export async function stopAll(work) {
  work.queue.waiting().forEach((j) => work.queue.drop(j));
  await Promise.allSettled([...work.queue.running(), ...work.chats.values()].map((j) => j.cancel()));
}
