import { median } from './stats/bootstrap.mjs';
import { rankRevisions } from './stats/rank.mjs';

const evidenceRefs = (p) => (p.evidence ?? []).map((e) => e.ref);

// The scale of the ceiling ref, else of the first ref that names a scale, else 1; capped to what the run profiled.
export function trialScale(p, scalesDone) {
  const ref = p.ceiling?.ref ?? evidenceRefs(p).find((r) => /^(fn|query|route|endpoint|res|io):\d+:/.test(r));
  const want = ref ? Number(ref.split(':')[1]) : 1;
  return Math.max(Math.min(...scalesDone), ...scalesDone.filter((s) => s <= want));
}

// The endpoint a proposal names (first endpoint/ladder ref), if any.
export const namedTarget = (p) => evidenceRefs(p).map((r) => /^(?:(?:route|endpoint):\d+:|ladder:)(.+)$/.exec(r)?.[1]).find(Boolean);

// The named endpoint; else the slowest route of the timing summary by p95 (failing routes are already out); no routes: the script.
export function trialTarget(p, summary) {
  const named = namedTarget(p);
  if (named) return named;
  const all = Object.entries(summary?.routes ?? {});
  if (!all.length) return 'script';
  return all.sort(([, a], [, b]) => b.p95 - a.p95)[0][0];
}

// A done revision that won on its goal and kept the same answers, as rankRevisions takes it; else null.
function entry(r) {
  const m = r.measure;
  const won = m?.verdict === (m?.goal === 'speed' ? 'faster' : 'lower');
  if (r.status !== 'done' || !won || !['same', 'unchecked'].includes(r.responses?.status)) return null;
  const goal = { ...m.ratio, noise: m.noise };
  return { rev: r.rev, goals: { [m.goal]: goal } };
}

// revs: revision records whose measure is decide()'s. The top-ranked one that won and kept the same answers.
export function best(revs) {
  return rankRevisions(revs.map(entry).filter(Boolean)).find((x) => !x.dropped)?.rev ?? null;
}

// The v1 page fields {baseMs, revMs, changePct, noise} or {invalid} from decide()'s measure, medians of base and candidate.
// shortcut: resource goals read their unit as ms; the pages reading this go in Task 13.
export function legacy(m) {
  if (!m) return m;
  if (m.reason) return { invalid: m.reason, changePct: null };
  const k = m.target === 'script' ? 1000 : 1;
  const [baseMs, revMs] = [m.groups.base, m.groups.candidate].map((g) => median(g) * k);
  return { baseMs, revMs, changePct: ((revMs - baseMs) / baseMs) * 100, noise: m.verdict === 'inconclusive' };
}

export function speedLine(target, m) {
  const cmp = legacy(m);
  if (cmp.invalid) return `${target}: not compared (${cmp.invalid})`;
  if (cmp.noise) return 'no change beyond noise';
  const pct = Math.abs(cmp.changePct).toFixed(0);
  const label = target === 'script' ? 'script time' : `p50 ${target}`;
  return `${label}: ${Math.round(cmp.baseMs)} → ${Math.round(cmp.revMs)} ms (${cmp.changePct < 0 ? '−' : '+'}${pct}%)`;
}

// Trials whose revisions changed a file the proposal names. trials: readTrial results.
export function conflicts(trials, p) {
  const files = new Set((p.where ?? []).map((w) => w.file));
  const hit = (t) => t.revs.some((r) => (r.diff?.files ?? []).some((f) => files.has(f)));
  return trials.filter(hit).map((t) => t.trial.n);
}
