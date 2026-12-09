import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';
import { writeInside } from './lab.mjs';
import { readTrial, updateTrial } from './trial-store.mjs';
import { open, tdir } from './trial-paths.mjs';
import { compare, side, trialTarget } from './trial-numbers.mjs';
import { compareResponses } from './trial-responses.mjs';
import { addWorktree, commitAll, diffOf } from './worktree.mjs';
import { openSource } from './remeasure.mjs';
import { runClaude, EDIT_ARGS } from './claude.mjs';
import { baseline, measured } from './revision-base.mjs';
import { append, opened, out, save, spawned } from './revision-job.mjs';

const EDIT_MIN = 20;

function baseCommit(job) {
  const base = readTrial(job.runDir, job.at.n).revs.find((r) => `v${r.rev}` === job.rev.from);
  if (base?.status !== 'done') throw new Error(`base ${job.rev.from} did not finish`);
  return base.commit;
}

// From the profiled commit, or from the named revision's commit.
export async function branch(job) {
  job.start = job.rev.from === 'baseline' ? job.run.git?.head : baseCommit(job);
  job.wt = await addWorktree(job.runDir, { name: `${job.at.n}-v${job.at.k}`, branch: job.rev.branch, start: job.start });
  save(job, { start: job.start, worktree: job.wt });
}

export async function edit(job) {
  const input = readFileSync(join(tdir(job.runDir, job.at.n), `brief-v${job.at.k}.md`), 'utf8');
  const r = await runClaude(EDIT_ARGS, { cwd: join(job.wt, job.run.git.rel), input, deadline: EDIT_MIN * 60e3, signal: job.signal,
    onLine: (l) => l && append(job, l), onSpawn: (pid) => spawned(job, pid) });
  r.err.trim().split('\n').filter(Boolean).forEach((l) => out(job, l));
  if (r.aborted) throw new Error('the edit was cancelled');
  if (r.timedOut) throw new Error(`the edit passed its ${EDIT_MIN} min deadline and was stopped`);
  if (r.code !== 0) throw new Error(`the worker exited with code ${r.code}`);
  const st = await git(['status', '--porcelain'], job.wt);
  if (st.code !== 0) throw new Error(`git status failed: ${st.err.trim()}`);
  if (!st.out.trim()) throw new Error('the worker changed no file');
}

const sourceOpts = (job) => ({ scale: job.trial.scale, signal: job.signal, onSpawn: (pid) => spawned(job, pid),
  onRun: (id) => opened(job, id), log: (text) => out(job, text) });

// The baseline first (once per run and scale), then the revision's own sandbox.
export async function sandbox(job) {
  job.base = await job.ctx.once(`${job.run.id}:${job.trial.scale}`, () => baseline(job, sourceOpts(job)));
  if (!job.trial.target) job.trial = updateTrial(job.runDir, job.at.n, { target: trialTarget(job.proposal, job.base.runs) });
  job.child = await openSource(job.runDir, job.wt, sourceOpts(job));
}

export async function measure(job) {
  job.runs = await measured(job.child);
}

export async function record(job) {
  const { commit, files } = await commitAll(job.wt, `perf: ${job.trial.slug} v${job.at.k}`);
  if (!commit) throw new Error('the worker changed no file');
  writeInside(open(job.runDir).dir, `applied/${job.at.n}/v${job.at.k}.diff`, await diffOf(job.wt, job.start));
  const t = job.trial.target;
  save(job, { commit, diff: { files }, runs: job.runs, measure: compare(side(job.base.runs, t), side(job.runs, t)),
    responses: compareResponses(job.base.responses ?? undefined, job.base.mask, job.child.responses ?? undefined) });
}
