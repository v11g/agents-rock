// Pure: what K clean windows say together.
import { median } from './stats/bootstrap.mjs';

const SUMMED = ['count', 'ok', 'failed'];
const MEDIANED = ['failRate', 'p50', 'p95', 'p99', 'rps'];
// A route failing this often in any window is not a timing of the route.
const BROKEN = 0.5;

const finite = (xs) => xs.filter(Number.isFinite);
const medianOf = (xs) => (finite(xs).length ? median(finite(xs)) : null);

const merge = (rows) => Object.fromEntries([
  ...SUMMED.map((k) => [k, rows.reduce((s, r) => s + r[k], 0)]),
  ...MEDIANED.map((k) => [k, medianOf(rows.map((r) => r[k]))]),
]);

export function summarize(windows) {
  const names = [...new Set(windows.flatMap((w) => Object.keys(w.routes ?? {})))];
  const rows = (name) => windows.map((w) => w.routes?.[name]).filter(Boolean);
  const excluded = names.filter((n) => rows(n).some((r) => r.failRate >= BROKEN));
  const routes = Object.fromEntries(names.filter((n) => !excluded.includes(n)).map((n) => [n, merge(rows(n))]));
  const pooled = windows.map((w) => w.pooled).filter(Boolean);
  return { routes, pooled: pooled.length ? merge(pooled) : null, excluded };
}

// Per route the p50 range over its median; the median of those. Under two windows there is no spread to see.
export function noiseFrom(windows) {
  if (windows.length < 2) return null;
  const spreads = Object.keys(summarize(windows).routes).map((name) => {
    const p50 = finite(windows.map((w) => w.routes[name]?.p50));
    return p50.length < 2 ? null : (Math.max(...p50) - Math.min(...p50)) / median(p50);
  });
  return medianOf(spreads);
}
