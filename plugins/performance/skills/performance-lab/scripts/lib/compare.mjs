import { failed } from './refs.mjs';

const NOISE_PCT = 5;
// A failing endpoint is hidden elsewhere in the report, so its times are not compared either.
const usable = (e) => e && Number.isFinite(e.p95) && e.p95 > 0 && !failed(e);

function row(endpoint, was, now) {
  const base = { endpoint, p95Before: was.p95 };
  if (failed(now)) return { ...base, p95After: null, changePct: null, noise: false, failing: true };
  const changePct = ((now.p95 - was.p95) / was.p95) * 100;
  return { ...base, p95After: now.p95, changePct, noise: Math.abs(changePct) < NOISE_PCT };
}

// before, after: {<scale>: findings}. Scale 1 of each; the 5% noise threshold is fixed, not measured (one run per scale).
// A route that worked before and fails now is a row too, marked failing.
export function compareRuns(before, after) {
  const was = before[1]?.endpoints ?? {};
  const now = after[1]?.endpoints ?? {};
  return Object.keys(now).filter((n) => usable(was[n]) && (usable(now[n]) || failed(now[n])))
    .map((n) => row(n, was[n], now[n]));
}
