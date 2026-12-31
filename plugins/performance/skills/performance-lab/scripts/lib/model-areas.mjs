// Pure: the checked run as one card per measurement area. Script rules decide every state.
import { TEXT } from './model-text.mjs';
import { figure, speed, memory, io } from './model-resources.mjs';

// Objects keyed by scale iterate in ascending scale order.
const DIMENSION = { leaks: 'leak' };
const GROWTH = 2;

// Each route's p95 at the largest scale over its p95 at the smallest; unread when either is missing.
function growth(timing) {
  const scales = Object.keys(timing);
  if (scales.length < 2) return { ratios: [], unread: true };
  const [lo, hi] = [scales[0], scales.at(-1)];
  const names = [...new Set(scales.flatMap((s) => Object.keys(timing[s].summary.routes)))];
  const all = names.map((name) => {
    const [a, b] = [lo, hi].map((s) => timing[s].summary.routes[name]?.p95);
    return { name, a, b, lo, hi, times: a > 0 && Number.isFinite(b) ? b / a : null };
  });
  const ratios = all.filter((r) => r.times !== null).sort((x, y) => y.times - x.times);
  return { ratios, unread: !ratios.length || ratios.length < all.length };
}

function slowText(r) {
  const times = r.times < 10 ? Math.round(r.times * 10) / 10 : Math.round(r.times);
  return `${r.name} is ${times}× slower at ${r.hi / r.lo}× the data`;
}

function latency({ timing }) {
  const all = Object.values(timing);
  const excluded = [...new Set(all.flatMap((t) => t.summary.excluded))];
  const { ratios: [worst], unread } = growth(timing);
  const slow = worst?.times >= GROWTH ? slowText(worst) : null;
  const state = excluded.length || slow ? 'attention' : unread ? 'unavailable' : 'ok';
  const left = excluded.length ? `${excluded.join(', ')} left out: too many requests failed` : null;
  const headline = [left, slow].filter(Boolean).join('; ')
    || (state === 'ok' ? 'No route gets much slower as data grows' : 'Growth with data could not be measured');
  const figures = worst ? [figure(`${worst.name}, slowest 1 in 20 at ${worst.lo}×`, worst.a, 'ms'),
    figure(`${worst.name}, slowest 1 in 20 at ${worst.hi}×`, worst.b, 'ms')] : [];
  if (left) figures.push(figure('Routes left out for failures', excluded.length, ''));
  return { state, headline, figures, means: left ? 'excluded' : state,
    // Pooled p95 includes excluded routes' requests, so an exclusion leaves no line.
    spark: left ? [] : all.map((t) => t.summary.pooled?.p95).filter(Number.isFinite) };
}

const DB_HEADLINE = {
  'n+1': (calls) => `Same query ${calls} times per request`,
  attention: (calls, share) => `One query takes ${share} % of request time`,
  ok: () => 'No query stands out',
  unavailable: () => 'Query counts could not be read',
  'not run': () => 'Not checked: no Postgres',
};

const most = (queries, key) => {
  const seen = queries.map((q) => q[key]).filter(Number.isFinite);
  return seen.length ? Math.max(...seen) : null;
};

function database({ findings, scenario }) {
  const scales = Object.values(findings);
  const queries = scales.flatMap((f) => f.queries);
  const [calls, share] = [most(queries, 'callsPerRequest'), most(queries, 'share')];
  const unread = !scales.length || (queries.length > 0 && (calls === null || share === null));
  let state = unread ? 'unavailable' : 'ok';
  if (share >= 0.2) state = 'attention';
  if (calls >= 3) state = 'n+1';
  if (!scenario.sandbox?.postgres) state = 'not run';
  const round = (x) => Math.round(x * 10) / 10;
  // A script run records no queries: nothing was counted, whatever the list says.
  const script = scenario.sandbox?.kind === 'script' && state !== 'not run';
  if (script) state = 'unavailable';
  const headline = DB_HEADLINE[state](round(calls), Math.round(share * 100));
  if (script) return { state, headline, spark: [], figures: [], means: 'script' };
  if (state === 'not run') return { state, headline, spark: [], figures: [] };
  return { state, headline, spark: scales.map((f) => most(f.queries, 'callsPerRequest')).filter((v) => v !== null).map(round),
    figures: [figure('Most runs of one query per request', calls === null ? null : round(calls), ''),
      figure('Largest share of request time', share === null ? null : Math.round(share * 100), '%')] };
}

const later = () => ({ state: 'not run', headline: 'Not checked', spark: [], figures: [] });
// What got worse since the earlier run, in words; '' when nothing did. Failing rows have no changePct.
function worse(rows, from) {
  const fails = rows.filter((r) => r.failing).length;
  const slower = rows.filter((r) => !r.noise && r.changePct > 0).length;
  const said = fails ? [fails > 1 ? `${fails} routes now fail` : '1 route now fails'] : [];
  if (!slower) return fails ? `${said[0]}, unlike in run ${from}` : '';
  said.push(fails ? `${slower} got slower` : `${slower} route${slower > 1 ? 's' : ''} got slower`);
  return `${said.join(', ')} than in run ${from}`;
}

// compare: model.compare; its rows mark changes within compareRuns' noise threshold.
function history({ compare }) {
  if (!compare) return later();
  const { from, rows } = compare;
  const bad = worse(rows, from);
  let [state, headline] = bad ? ['attention', bad] : ['ok', `Compared with run ${from}`];
  if (!rows.length) [state, headline] = ['inconclusive', `Nothing could be compared with run ${from}`];
  return { state, headline, spark: [], figures: [] };
}
const RULES = { speed, latency, memory, leaks: later, io, database, size: later, history };

// ctx: {findings, timing, scenario, data} of checked(), and compare (model.compare). Returns Area[].
export function areas(ctx) {
  return Object.entries(RULES).map(([id, rule]) => {
    const { means, ...card } = rule(ctx);
    const text = TEXT[id];
    const issues = (ctx.data.proposals ?? []).filter((p) => p.dimension === (DIMENSION[id] ?? id)).map((p) => p.id);
    return { id, name: text.name, ...card, means: text.means[means ?? card.state],
      method: text.method, issues };
  });
}
