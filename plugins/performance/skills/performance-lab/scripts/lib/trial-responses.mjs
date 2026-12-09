const kind = (v) => (Array.isArray(v) ? 'array' : v !== null && typeof v === 'object' ? 'object' : 'scalar');
const covers = (m, path) => m === path || path.startsWith(m + '.') || path.startsWith(m + '[');

const one = (ctx, [a, b], differs) => {
  ctx.out.leaves++;
  if (differs) ctx.out.diffs.push({ request: ctx.request, path: ctx.path, base: a, rev: b });
};

// [path, base, rev, keyMissingOnOneSide] per child of two same-kind containers (union of keys).
function children(a, b, path) {
  if (Array.isArray(a)) return a.map((x, i) => [`${path}[${i}]`, x, b[i], false]);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.map((k) => [`${path}.${k}`, a[k], b[k], !(k in a && k in b)]);
}

// Walks the union of both bodies' paths; a missing key, a type change or a different array length is a difference at that path.
// ctx: {request, path, out: {diffs, leaves}}.
function walk(a, b, ctx) {
  const k = kind(a);
  const same = k === kind(b) && (k !== 'array' || a.length === b.length);
  if (!same || k === 'scalar') return one(ctx, [a, b], !same || a !== b);
  for (const [path, x, y, gone] of children(a, b, ctx.path)) gone ? one({ ...ctx, path }, [x, y], true) : walk(x, y, { ...ctx, path });
}

// Every difference between two response lists, plus the leaves compared; a status difference is path '$status'.
function diffs(a, b) {
  const out = { diffs: [], leaves: 0 };
  const other = new Map(b.map((r) => [r.name, r]));
  for (const r of a) {
    const o = other.get(r.name);
    if (o?.status === r.status) walk(r.body, o.body, { request: r.name, path: '$', out });
    else one({ request: r.name, path: '$status', out }, [r.status, o?.status], true);
  }
  return out;
}

// What differs between two baseline sandboxes: {paths: [{request, path}], requests: [name], stable}.
// Unstable when more than half of the leaves differ.
export function responseMask(a, b) {
  const { diffs: d, leaves } = diffs(a, b);
  return {
    paths: d.filter((x) => x.path !== '$status').map(({ request, path }) => ({ request, path })),
    requests: d.filter((x) => x.path === '$status').map((x) => x.request),
    stable: d.length * 2 <= leaves,
  };
}

const masked = (mask, d) => mask.requests.includes(d.request) || mask.paths.some((m) => m.request === d.request && covers(m.path, d.path));

// base: baseline A's responses (undefined for script runs). {status: same|different|unchecked, diffs, note?}.
export function compareResponses(base, mask, rev) {
  if (!base) return { status: 'unchecked', diffs: [], note: 'script output is not compared' };
  if (!mask.stable) return { status: 'unchecked', diffs: [], note: 'responses change from run to run; not compared' };
  const left = diffs(base, rev).diffs.filter((d) => !masked(mask, d));
  return { status: left.length ? 'different' : 'same', diffs: left.slice(0, 20) };
}
