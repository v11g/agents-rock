import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { readTrial, updateRev } from './trial-store.mjs';
import { open, read, tdir } from './trial-paths.mjs';
import { alive, pidRecord } from './pids.mjs';

const TAIL = 30;
const LOG_MS = 1000;

// One revision job's state; at: {n, k}. ctx: {slot, once, onChange?(runDir), onLog?(runDir, n), signal?}.
export function openJob(ctx, runDir, at) {
  const { trial, revs } = readTrial(runDir, at.n);
  const rev = revs.find((r) => r.rev === at.k);
  if (!rev) throw new Error(`no revision v${at.k} in trial ${at.n}`);
  const { run, dir } = open(runDir);
  const proposal = (read(dir, 'data.json').proposals ?? []).find((p) => p.id === trial.proposal);
  return { ctx, runDir, at, run, trial, rev, proposal, signal: ctx.signal,
    steps: rev.steps.map((s) => ({ ...s })), pids: [], childRuns: [], tail: [] };
}

// Writes v<k>.json; pids whose process has exited are dropped first.
export function save(job, patch) {
  job.pids = job.pids.filter(alive);
  return updateRev(job.runDir, job.at, { pids: job.pids, childRuns: job.childRuns, steps: job.steps, ...patch });
}

// Open trial pages reload the log at most once per LOG_MS per revision, after the lines that came in that time.
function logged(job) {
  if (job.logTimer || !job.ctx.onLog) return;
  job.logTimer = setTimeout(() => {
    job.logTimer = null;
    job.ctx.onLog(job.runDir, job.at.n);
  }, LOG_MS);
  job.logTimer.unref();
}

// One line of v<k>.log; the last lines are kept for a failure.
export function append(job, line, text = line) {
  appendFileSync(join(tdir(job.runDir, job.at.n), `v${job.at.k}.log`), `${line}\n`);
  job.tail = [...job.tail, text].slice(-TAIL);
  logged(job);
}

export const out = (job, text) => append(job, JSON.stringify({ perf: 'out', text }), text);

// Recorded the moment they exist, so a restarted bridge can stop the process and down the child run.
export function spawned(job, pid) {
  job.pids = [...job.pids, pidRecord(pid)];
  save(job, {});
}

export function opened(job, id) {
  job.childRuns = [...job.childRuns, id];
  save(job, {});
}

function setStep(job, i, patch) {
  job.steps[i] = { ...job.steps[i], ...patch };
  save(job, {});
}

// Runs step i: a {"perf":"step"} log line, status and duration in v<k>.json, onChange after it.
export async function step(job, i, fn) {
  job.signal?.throwIfAborted();
  append(job, JSON.stringify({ perf: 'step', n: i, name: job.steps[i].name }));
  const t0 = Date.now();
  setStep(job, i, { status: 'running' });
  try {
    const result = await fn(job);
    setStep(job, i, { status: 'done', ms: Date.now() - t0 });
    return result;
  } catch (e) {
    setStep(job, i, { status: job.signal?.aborted ? 'interrupted' : 'failed', ms: Date.now() - t0 });
    throw e;
  } finally {
    job.ctx.onChange?.(job.runDir);
  }
}

export function finish(job, patch) {
  save(job, { ...patch, endedAt: new Date().toISOString() });
  job.ctx.onChange?.(job.runDir);
}
