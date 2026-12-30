import { median } from './stats/bootstrap.mjs';

// A failing endpoint (failRate >= 0.5) is left out of refs, comparisons and the report's tables.
export const failed = (e) => e.failRate >= 0.5;
const PATTERNS = [
  ['fn', /^fn:(\d+):(.+):(\d+)$/], ['query', /^query:(\d+):(\d+)$/],
  ['route', /^(?:route|endpoint):(\d+):(.+)$/], ['ladder', /^ladder:(.+)$/],
  ['res', /^res:(\d+):(memory|cpu)$/], ['io', /^io:(\d+):(read|write)$/],
];
const FIELD = { memory: 'memoryPeak', cpu: 'cpuMsPerRequest', read: 'readPerRequest', write: 'writePerRequest' };
const FIND = {
  fn: ({ findings }, [s, file, line]) => [findings[s]?.functions.find((x) => x.file === file && x.line === Number(line))],
  query: ({ findings }, [s, i]) => [findings[s]?.queries[Number(i)]],
  route: ({ timing }, [s, name]) => [timing[s]?.summary.routes[name]],
  ladder: ({ timing }, [name]) => Object.values(timing).map((t) => t.summary.routes[name]),
};
const unresolved = (ref) => ({ error: `unresolved ref ${ref}` });

// A route left out of any scale it is asked about is no evidence.
function excluded({ timing }, [kind, ...parts]) {
  if (kind !== 'route' && kind !== 'ladder') return false;
  const scales = kind === 'ladder' ? Object.values(timing) : [timing[parts[0]]];
  return scales.some((t) => t?.summary.excluded.includes(parts.at(-1)));
}

// The median of the windows' readings of one resource.
function reading([kind, scale, what], { timing }, ref) {
  const windows = timing[scale]?.windows;
  if (!windows) return unresolved(ref);
  const seen = windows.map((w) => w.resources?.[FIELD[what]]).filter(Number.isFinite);
  if (!seen.length) return { error: `${ref}: not measured (unavailable)` };
  return { kind, ref, item: median(seen), scale: Number(scale), name: what };
}

function found(match, ev, ref) {
  const [kind, ...parts] = match;
  if (kind === 'res' || kind === 'io') return reading(match, ev, ref);
  if (excluded(ev, match)) return { error: `${ref}: route failed in the sandbox` };
  const hits = FIND[kind](ev, parts).filter(Boolean);
  if (!hits.length) return unresolved(ref);
  const ladder = kind === 'ladder';
  return { kind, ref, item: hits[0], scale: ladder ? undefined : Number(parts[0]), name: parts.at(ladder ? 0 : -1) };
}

// ref grammar: fn:<scale>:<file>:<line> | query:<scale>:<index> | route:<scale>:<name> (alias endpoint:) |
// ladder:<route> | res:<scale>:<memory|cpu> | io:<scale>:<read|write>.
// ev: {findings, timing}, each by scale. Resolves to {kind, ref, item, scale, name}, or {error}.
export function resolveRef(ref, { findings = {}, timing = {} }) {
  for (const [kind, re] of PATTERNS) {
    const m = re.exec(ref);
    if (m) return found([kind, ...m.slice(1)], { findings, timing }, ref);
  }
  return unresolved(ref);
}
