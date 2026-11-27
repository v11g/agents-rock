import { failed } from './refs.mjs';

export function median(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function windowOf(run, target) {
  if (target === 'script') {
    const s = run.script;
    if (!s || !Number.isFinite(s.seconds)) return { why: 'a window has no script timer' };
    return s.exitCode === 0 ? { ms: s.seconds * 1000, count: 1, failed: 0 } : { why: `the script exited with code ${s.exitCode}` };
  }
  const e = run.endpoints?.[target];
  if (!e) return { why: `${target} is missing from a window` };
  if (failed(e)) return { why: `${target} failed in a window` };
  if (!(e.ok > 0) || !Number.isFinite(e.p95)) return { why: `${target} had no successful request in a window` };
  return { ms: e.p95, count: e.count, failed: e.failed };
}

// {medianMs, spreadMs, errorRate}, or {invalid: why}.
export function side(runs, target) {
  const ws = runs.map((r) => windowOf(r, target));
  const bad = ws.find((w) => w.why);
  if (bad || !ws.length) return { invalid: bad?.why ?? 'no windows' };
  const ms = ws.map((w) => w.ms);
  const count = ws.reduce((a, w) => a + w.count, 0);
  const errors = ws.reduce((a, w) => a + w.failed, 0);
  return { medianMs: median(ms), spreadMs: Math.max(...ms) - Math.min(...ms), errorRate: count ? errors / count : 0 };
}

function invalidWhy(base, rev) {
  if (base.invalid) return `baseline: ${base.invalid}`;
  if (rev.invalid) return `revision: ${rev.invalid}`;
  if (base.medianMs === 0) return 'baseline took 0 ms';
  if (rev.errorRate - base.errorRate > 0.01) return 'more errors than the baseline';
  return null;
}

export function compare(base, rev) {
  const invalid = invalidWhy(base, rev);
  if (invalid) return { changePct: null, noise: false, invalid };
  const diff = rev.medianMs - base.medianMs;
  const noise = Math.abs(diff) <= Math.max(base.spreadMs, rev.spreadMs);
  return { changePct: (diff / base.medianMs) * 100, noise, baseMs: base.medianMs, revMs: rev.medianMs };
}
