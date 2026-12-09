import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';
import { open } from './trial-paths.mjs';
import { addWorktree } from './worktree.mjs';
import { closeChild, measureChild, openSource } from './remeasure.mjs';
import { responseMask } from './trial-responses.mjs';

// The run's detached worktree at the profiled commit; kept across bridge restarts.
export async function baseWorktree(runDir) {
  const { run, lab } = open(runDir);
  const name = `${run.id}-baseline`;
  const path = join(lab, 'wt', name);
  return existsSync(path) ? path : addWorktree(runDir, { name, start: run.git?.head });
}

export async function measured(child) {
  try {
    return await measureChild(child, { runs: 3 });
  } finally {
    await closeChild(child);
  }
}

// A baseline an earlier bridge finished: status 'done' is written last, so a half-written one is measured again.
function stored(runDir, scale) {
  const file = join(open(runDir).dir, 'applied', `baseline-${scale}.json`);
  const old = existsSync(file) ? readJson(file) : null;
  return old?.status === 'done' ? old : null;
}

// Sandbox A: response check and 3 windows; sandbox B: check only. The mask is what differs between A and B.
// opts: openSource options of the job that measures it. Kept in applied/baseline-<scale>.json, reused after a restart.
export async function baseline(job, opts) {
  const old = stored(job.runDir, opts.scale);
  if (old) return old;
  const wt = await job.ctx.once(`${job.run.id}:wt`, () => baseWorktree(job.runDir));
  opts.log('baseline sandbox A: responses and windows');
  const a = await openSource(job.runDir, wt, opts);
  const runs = await measured(a);
  opts.log('baseline sandbox B: responses only');
  const b = await openSource(job.runDir, wt, opts);
  await closeChild(b);
  const mask = a.responses && responseMask(a.responses, b.responses);
  const base = { commit: job.run.git.head, scale: opts.scale, runs, responses: a.responses, mask, stable: mask?.stable ?? null,
    childRuns: [a.id, b.id], status: 'done' };
  writeInside(open(job.runDir).dir, `applied/baseline-${opts.scale}.json`, base);
  return base;
}
