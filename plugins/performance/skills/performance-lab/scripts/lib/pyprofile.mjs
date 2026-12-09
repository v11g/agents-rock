import { classify } from './frames.mjs';

// samples: one perf_run.py samples.json (counts); opts: {ctx (frameContext)}. Counts become seconds: one busy
// observation stands for one interval of CPU, so cpuSeconds (the share denominator) holds busy time only.
export function normalizePy(samples, opts) {
  const sec = samples.intervalMs / 1000;
  const rows = new Map();
  for (const f of samples.frames) {
    const c = classify(f.file, opts.ctx);
    if (!c.keep) continue;
    const key = `${c.file}:${f.line}:${f.name}`;
    if (!rows.has(key)) rows.set(key, { file: c.file, line: f.line, name: f.name, built: c.built, self: 0, total: 0 });
    rows.get(key).self += f.self * sec;
    rows.get(key).total += f.total * sec;
  }
  const list = [...rows.values()];
  return { cpuSeconds: samples.busyObservations * sec, timeKind: 'cpu-sampled', unmapped: list.some((r) => r.built), rows: list };
}
