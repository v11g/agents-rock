import { resolveRef } from './refs.mjs';

// The proposal's ceiling function {file, name, share}, or null.
export const ceilingFn = (p, findings) => (p.ceiling ? resolveRef(p.ceiling.ref, { findings }).item ?? null : null);

function cpuInsight(cpu, p) {
  if (!p.ceiling) return 'no ceiling (Python profiles are sampled, or a database-only change)';
  if (!cpu || cpu.reason) return `CPU not compared${cpu?.reason ? `: ${cpu.reason}` : ''}`;
  if (cpu.verdict === 'inconclusive') return 'CPU per request: no change beyond noise';
  return `CPU per request ${cpu.verdict} by ${Math.abs(cpu.pct[1]).toFixed(0)}%`;
}

// t: {proposal, findings}. The ceiling function and a line on the revision's CPU per request (measure.cpu).
export function cpuOf(t, rev) {
  return { fn: ceilingFn(t.proposal, t.findings), insight: cpuInsight(rev.measure?.cpu, t.proposal) };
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
