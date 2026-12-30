import { failed } from './refs.mjs';
import { median } from './trial-side.mjs';

export { side, compare } from './trial-side.mjs';

const evidenceRefs = (p) => (p.evidence ?? []).map((e) => e.ref);

// The scale of the ceiling ref, else of the first ref that names a scale, else 1; capped to what the run profiled.
export function trialScale(p, scalesDone) {
  const ref = p.ceiling?.ref ?? evidenceRefs(p).find((r) => /^(fn|query|route|endpoint|res|io):\d+:/.test(r));
  const want = ref ? Number(ref.split(':')[1]) : 1;
  return Math.max(Math.min(...scalesDone), ...scalesDone.filter((s) => s <= want));
}

// The endpoint a proposal names (first endpoint/ladder ref), if any.
export const namedTarget = (p) => evidenceRefs(p).map((r) => /^(?:(?:route|endpoint):\d+:|ladder:)(.+)$/.exec(r)?.[1]).find(Boolean);

// The named endpoint; else the slowest endpoint by median p95; no endpoints at all: the script.
// runs: [{endpoints}], e.g. the repeated windows or a findings file.
export function trialTarget(p, runs) {
  const named = namedTarget(p);
  if (named) return named;
  const all = Object.entries(runs[0]?.endpoints ?? {});
  if (!all.length) return 'script';
  const live = all.filter(([, e]) => !failed(e));
  const p95 = (name) => median(runs.map((r) => r.endpoints?.[name]?.p95).filter(Number.isFinite));
  return (live.length ? live : all).map(([name]) => name).sort((a, b) => p95(b) - p95(a))[0];
}

// revs: revision records whose measure is compare()'s result. The lowest revMs among clean, faster ones.
export function best(revs) {
  const ok = (r) => r.status === 'done' && r.measure && !r.measure.invalid && !r.measure.noise
    && r.measure.changePct < 0 && ['same', 'unchecked'].includes(r.responses?.status);
  const pick = revs.filter(ok).sort((a, b) => a.measure.revMs - b.measure.revMs)[0];
  return pick ? pick.rev : null;
}

export function speedLine(target, cmp) {
  if (cmp.invalid) return `${target}: not compared (${cmp.invalid})`;
  if (cmp.noise) return 'no change beyond noise';
  const pct = Math.abs(cmp.changePct).toFixed(0);
  const label = target === 'script' ? 'script time' : `p95 ${target}`;
  return `${label}: ${Math.round(cmp.baseMs)} → ${Math.round(cmp.revMs)} ms (${cmp.changePct < 0 ? '−' : '+'}${pct}%)`;
}

// Trials whose revisions changed a file the proposal names. trials: readTrial results.
export function conflicts(trials, p) {
  const files = new Set((p.where ?? []).map((w) => w.file));
  const hit = (t) => t.revs.some((r) => (r.diff?.files ?? []).some((f) => files.has(f)));
  return trials.filter(hit).map((t) => t.trial.n);
}
