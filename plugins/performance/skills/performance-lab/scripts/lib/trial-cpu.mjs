import { median } from './trial-side.mjs';

// The ceiling function's CPU share per window, matched by file + name (edits move lines). null when it cannot be compared.
export function cpuSide(runs, fn) {
  if (!fn || !runs.length || runs.some((r) => !r.cpu)) return null;
  return { medianPct: median(runs.map((r) => r.cpu[`${fn.file}:${fn.name}`] ?? 0)) };
}

const pts = (x) => Math.round(x * 10) / 10;

// p: the proposal (ceiling, expectedPct).
export function cpuInsight(basePct, revPct, p) {
  if (!p.ceiling) return 'no ceiling (Python profiles are sampled, or a database-only change)';
  if (basePct == null || revPct == null) return 'CPU not compared: a profile was missing';
  const saved = basePct - revPct;
  const [lo, hi] = p.expectedPct;
  if (saved > hi) return `beat its expected range (−${pts(saved)} vs −${lo}–${hi} points)`;
  return saved < lo ? 'fell short of its expected range' : 'landed in its expected range';
}
