import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { git } from './git.mjs';
import { openRun, writeInside } from './lab.mjs';
import { readTrial, updateTrial } from './trial-store.mjs';
import { open, read, tdir } from './trial-paths.mjs';
import { trialTarget } from './trial-numbers.mjs';
import { compareResponses, responseMask } from './trial-responses.mjs';
import { addWorktree, commitAll, diffOf } from './worktree.mjs';
import { checkResponses, openSource } from './remeasure.mjs';
import { runClaude, EDIT_ARGS } from './claude.mjs';
import { baseWorktree } from './revision-base.mjs';
import { buildRefImage, REF_OVERRIDE } from './ref-image.mjs';
import { runRounds } from './rounds.mjs';
import { decide, goalOf, metricOf } from './trial-engine.mjs';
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

// One side fell back to the generic image (e.g. its Dockerfile failed offline).
function sameImages(dir) {
  const { build, refBuild } = openRun(dir).run;
  if (build?.dockerfile !== refBuild?.dockerfile) {
    throw new Error('the base and this try built different images — the result would compare the images, not your change');
  }
}

const READS = ['GET', 'HEAD', 'OPTIONS'];
const UNSAFE = { status: 'unchecked', diffs: [], reason: 'the workload changes data, so answers cannot be compared in one sandbox' };

// The candidate's sandbox (its answers checked), the reference image beside it, then the reference answers twice for the mask.
// The child is downed by runRevision once the measure step ends, also on failure.
export async function sandbox(job) {
  job.goal = goalOf(job.proposal);
  const summary = () => read(open(job.runDir).dir, `timing/${job.trial.scale}.json`).summary;
  if (!job.trial.target) job.trial = updateTrial(job.runDir, job.at.n, { target: trialTarget(job.proposal, summary()) });
  job.child = await openSource(job.runDir, job.wt, sourceOpts(job));
  await buildRefImage(job.child, await job.ctx.once(`${job.run.id}:wt`, () => baseWorktree(job.runDir)));
  sameImages(job.child.dir);
  // Earlier checks' writes stay in the data the reference answers from, so a writing workload cannot be compared here.
  const requests = openRun(job.child.dir).scenario.workload?.requests ?? [];
  if (requests.some((r) => !READS.includes(String(r.method).toUpperCase()))) {
    job.responses = UNSAFE;
    return;
  }
  const ref = [await checkResponses(job.child, REF_OVERRIDE), await checkResponses(job.child, REF_OVERRIDE)];
  job.responses = compareResponses(ref[0] ?? undefined, ref[0] && responseMask(...ref), job.child.responses ?? undefined);
}

// Seven rounds; one extension to 21 when the result is close to the bar, never more.
export async function measure(job) {
  const { goal, child } = job;
  const opts = { goal, target: job.trial.target, seed: job.at.n * 100 + job.at.k, cpu: Boolean(job.proposal.ceiling) };
  job.windows = [];
  if (goal !== 'speed' && openRun(child.dir).scenario.sandbox.kind === 'script') {
    job.measure = { goal, target: opts.target, verdict: 'inconclusive', reason: 'memory and I/O are measured for server apps only' };
    return;
  }
  job.windows = await runRounds(child, { rounds: 7, seed: opts.seed });
  job.measure = decide(job.windows, opts);
  if (!job.measure.extend) return;
  job.windows.push(...await runRounds(child, { rounds: 14, seed: opts.seed, from: 8 }));
  job.measure = decide(job.windows, opts);
}

// The counted windows, compact, for the rounds chart.
const compact = (windows, target) => windows.filter((x) => x.round > 0).map(({ round, role, w }) => ({ round, role,
  p50: metricOf('speed', target)(w), memoryPeak: w.resources?.memoryPeak ?? null, cpuMsPerRequest: w.resources?.cpuMsPerRequest ?? null,
  io: metricOf('io')(w) }));

export async function record(job) {
  const { commit, files } = await commitAll(job.wt, `perf: ${job.trial.slug} v${job.at.k}`);
  if (!commit) throw new Error('the worker changed no file');
  writeInside(open(job.runDir).dir, `applied/${job.at.n}/v${job.at.k}.diff`, await diffOf(job.wt, job.start));
  save(job, { commit, diff: { files }, measure: job.measure, responses: job.responses, rounds: compact(job.windows, job.trial.target) });
}
