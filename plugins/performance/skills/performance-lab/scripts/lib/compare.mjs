import { failed } from './refs.mjs';

const NOISE_PCT = 5;
// A failing endpoint is hidden elsewhere in the report, so it is not compared either.
const usable = (e) => e && Number.isFinite(e.p95) && e.p95 > 0 && !failed(e);

// before, after: {<scale>: findings}. Scale 1 of each; the 5% noise threshold is fixed, not measured (one run per scale).
export function compareRuns(before, after) {
  const was = before[1]?.endpoints ?? {};
  const now = after[1]?.endpoints ?? {};
  return Object.keys(now).filter((n) => usable(was[n]) && usable(now[n])).map((endpoint) => {
    const changePct = ((now[endpoint].p95 - was[endpoint].p95) / was[endpoint].p95) * 100;
    return { endpoint, p95Before: was[endpoint].p95, p95After: now[endpoint].p95, changePct, noise: Math.abs(changePct) < NOISE_PCT };
  });
}
