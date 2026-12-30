import { join } from 'node:path';
import { readTrial, updateRev } from './trial-store.mjs';
import { open } from './trial-paths.mjs';
import { readJson } from './paths.mjs';
import { stopPid } from './pids.mjs';
import { closeChild, restore } from './remeasure.mjs';
import { finish, openJob, save, step } from './revision-job.mjs';
import { branch, edit, measure, record, sandbox } from './revision-steps.mjs';

const SETTLED = ['done', 'failed', 'interrupted'];

// fn in the measuring slot; a job cancelled while it waits for the slot leaves at once, one already in it finishes its cleanup.
function held(job, fn) {
  return new Promise((resolve, reject) => {
    let started = false;
    const leave = () => !started && reject(new Error('cancelled while waiting to measure'));
    job.signal?.addEventListener('abort', leave, { once: true });
    job.ctx.slot.hold(() => {
      if (job.signal?.aborted) return null;
      started = true;
      return fn();
    }).then(resolve, reject).finally(() => job.signal?.removeEventListener('abort', leave));
  });
}

// The child sandbox goes down once the measure step ends, also on failure.
async function inSlot(job) {
  try {
    await step(job, 2, sandbox);
    await step(job, 3, measure);
  } finally {
    if (job.child) await closeChild(job.child);
  }
}

// branch → edit → (slot: sandbox, measure) → record. at: {n, k}. Never throws for a step: the revision ends failed or interrupted.
export async function runRevision(ctx, runDir, at) {
  let job;
  try {
    job = openJob(ctx, runDir, at);
    save(job, { status: 'running', startedAt: new Date().toISOString() });
    await step(job, 0, branch);
    await step(job, 1, edit);
    await held(job, () => inSlot(job));
    await step(job, 4, record);
    finish(job, { status: 'done' });
  } catch (e) {
    if (!job) return updateRev(runDir, at, { status: 'failed', error: e.message, endedAt: new Date().toISOString() });
    if (!job.signal?.aborted) return finish(job, { status: 'failed', error: e.message, tail: job.tail });
    await restoreRevision(runDir, at);
    ctx.onChange?.(runDir);
  }
}

// Ready when it starts from the baseline or its base revision has ended (done, failed or interrupted).
function baseSettled(runDir, { n, k }) {
  const { revs } = readTrial(runDir, n);
  const from = revs.find((r) => r.rev === k)?.from;
  return from === 'baseline' || SETTLED.includes(revs.find((r) => `v${r.rev}` === from)?.status);
}

// A queue job (queue.mjs) for one revision; cancel() aborts it and resolves once its cleanup is done.
export function revisionJob(ctx, runDir, at) {
  const ac = new AbortController();
  const job = { at, runDir, ready: () => baseSettled(runDir, at), run: () => runRevision({ ...ctx, signal: ac.signal }, runDir, at) };
  job.cancel = () => {
    ac.abort();
    return job.done?.catch(() => {});
  };
  return job;
}

// The cleanup shared by cancel, stop, close and a restarted bridge: stop the recorded live pids (start time must match),
// down the child runs that have not ended, mark the revision interrupted. A process that would not exit is thrown after.
export async function restoreRevision(runDir, at) {
  const rev = readTrial(runDir, at.n).revs.find((r) => r.rev === at.k);
  const stops = await Promise.allSettled((rev.pids ?? []).map(stopPid));
  const dirs = (rev.childRuns ?? []).map((id) => join(open(runDir).lab, 'runs', id));
  for (const dir of dirs.filter((d) => !readJson(join(d, 'run.json')).endedAt)) await restore(dir, []);
  const steps = rev.steps.map((s) => (s.status === 'running' ? { ...s, status: 'interrupted' } : s));
  updateRev(runDir, at, { status: 'interrupted', pids: [], steps, endedAt: new Date().toISOString() });
  const stuck = stops.find((s) => s.status === 'rejected');
  if (stuck) throw stuck.reason;
}
