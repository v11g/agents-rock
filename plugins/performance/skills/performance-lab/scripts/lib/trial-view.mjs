import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './paths.mjs';
import { resolveRef } from './refs.mjs';
import { cpuInsight, cpuSide } from './trial-cpu.mjs';

// applied/baseline-<scale>.json once it is measured; null before.
export function baselineOf(dir, scale) {
  const file = join(dir, 'applied', `baseline-${scale}.json`);
  const b = existsSync(file) ? readJson(file) : null;
  return b?.status === 'done' ? b : null;
}

// The proposal's ceiling function {file, name, share}, or null.
export const ceilingFn = (p, findings) => (p.ceiling ? resolveRef(p.ceiling.ref, { findings }).item ?? null : null);

// t: {proposal, findings, base}. The ceiling function's CPU share before (baseline) and after (rev), in percent.
export function cpuOf(t, rev) {
  const fn = ceilingFn(t.proposal, t.findings);
  const before = (t.base && cpuSide(t.base.runs, fn)?.medianPct) ?? null;
  const after = (rev.runs && cpuSide(rev.runs, fn)?.medianPct) ?? null;
  return { fn, before, after, insight: cpuInsight(before, after, t.proposal) };
}

// The step a running revision is on: {i, name}.
export function stepOf(rev) {
  const i = Math.max(0, rev.steps.findIndex((s) => s.status !== 'done'));
  return { i, name: rev.steps[i]?.name ?? '' };
}

// One line for the report: running step, closed, kept, queued, or the last revision's status.
export function trialState(trial, revs) {
  const now = revs.find((r) => r.status === 'running');
  if (now) return `running v${now.rev} · step ${stepOf(now).i + 1} of 5`;
  if (trial.closed) return 'closed';
  if (trial.kept) return `kept v${trial.kept}`;
  return revs.at(-1)?.status ?? 'starting';
}
