// A failing endpoint (failRate >= 0.5) is left out of refs, comparisons and the report's tables.
export const failed = (e) => e.failRate >= 0.5;
const PATTERNS = [
  ['fn', /^fn:(\d+):(.+):(\d+)$/], ['query', /^query:(\d+):(\d+)$/],
  ['endpoint', /^endpoint:(\d+):(.+)$/], ['ladder', /^ladder:(.+)$/],
];
const FIND = {
  fn: (f, [s, file, line]) => [f[s]?.functions.find((x) => x.file === file && x.line === Number(line))],
  query: (f, [s, i]) => [f[s]?.queries[Number(i)]],
  endpoint: (f, [s, name]) => [f[s]?.endpoints[name]],
  ladder: (f, [name]) => Object.values(f).map((x) => x.endpoints[name]),
};

function found([kind, ...parts], findings, ref) {
  const hits = FIND[kind](findings, parts).filter(Boolean);
  if (!hits.length) return { error: `unresolved ref ${ref}` };
  if (hits.some(failed)) return { error: `${ref}: endpoint failed in the sandbox` };
  const ladder = kind === 'ladder';
  return { kind, ref, item: hits[0], scale: ladder ? undefined : Number(parts[0]), name: parts.at(ladder ? 0 : -1) };
}

// ref grammar: fn:<scale>:<file>:<line> | query:<scale>:<index> | endpoint:<scale>:<name> | ladder:<endpoint>.
// Resolves to {kind, ref, item, scale, name}, or {error}. A failing endpoint (failRate >= 0.5) never resolves.
export function resolveRef(ref, findings) {
  for (const [kind, re] of PATTERNS) {
    const m = re.exec(ref);
    if (m) return found([kind, ...m.slice(1)], findings, ref);
  }
  return { error: `unresolved ref ${ref}` };
}
