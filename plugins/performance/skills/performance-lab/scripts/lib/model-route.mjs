// Pure: what a route: or ladder: ref says, from its p95 across the scales run.
export const fmt = (n) => (n < 10 ? Math.round(n * 10) / 10 : Math.round(n)).toLocaleString('en-US');
export const ms = (n) => `${fmt(n)} ms`;
export const figureOf = (label, value, area) => ({ label, value, area });

// A route's p95 at the smallest and largest scale run; times is null without both.
function growth(name, timing) {
  const scales = Object.keys(timing);
  const [lo, hi] = [scales[0], scales.at(-1)];
  const [a, b] = [lo, hi].map((s) => timing[s]?.summary.routes[name]?.p95);
  const times = scales.length > 1 && a > 0 && Number.isFinite(b) ? b / a : null;
  return { a, b, lo, hi, times, data: hi / lo };
}

function routeMath({ a, b, lo, hi, times, data }) {
  if (!Number.isFinite(b)) return [];
  if (times === null) return [`slowest 1 in 20: ${ms(b)} at ${fmt(Number(hi))}× data`];
  if (times < 1.05) return [`slowest 1 in 20: ${ms(a)} at ${fmt(Number(lo))}× data, ${ms(b)} at ${fmt(Number(hi))}× data`];
  return [`${ms(b)} ÷ ${ms(a)} = ${fmt(times)}× slower for ${fmt(data)}× the data`];
}

function routeWhat({ b, times }) {
  if (!Number.isFinite(b)) return 'How long they wait could not be measured.';
  const grows = times >= 2 ? ', and the wait grows with the data' : '';
  return `The slowest 1 in 20 requests take ${ms(b)} at the largest data size${grows}.`;
}

const slowOrSteep = ({ b, times, data }) => (b >= 1000 && 'slow') || (times > data && 'steep') || null;

export function route(r, { timing }) {
  const g = growth(r.name, timing);
  // A route: ref shows its own scale; a ladder: ref the largest one.
  const scale = r.scale ?? g.hi;
  const p95 = timing[scale]?.summary.routes[r.name]?.p95;
  const figure = Number.isFinite(p95) ? figureOf(`${r.name}, slowest 1 in 20 at ${scale}× data`, ms(p95), 'latency') : null;
  return { who: `anyone who opens ${r.name}`, what: routeWhat(g), math: routeMath(g), figure, fired: slowOrSteep(g), unjudged: g.times === null };
}
