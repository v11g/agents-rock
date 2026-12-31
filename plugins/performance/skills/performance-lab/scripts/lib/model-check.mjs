export const SCHEMA = 'performance-lab/report@2';
const KEYS = ['schema', 'run', 'answer', 'issues', 'areas', 'trials'];
const STATES = ['ok', 'attention', 'n+1', 'growth', 'regression', 'inconclusive', 'unavailable', 'not run'];

// Dotted paths of the numbers JSON would silently turn into null.
function notFinite(value, path) {
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [path];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => notFinite(v, path ? `${path}.${k}` : k));
}

// The problems of a report model; empty when it is sound.
export function validateModel(m) {
  const out = m.schema === SCHEMA ? [] : [`schema: expected ${SCHEMA}`];
  out.push(...KEYS.filter((k) => m[k] === undefined).map((k) => `missing: ${k}`));
  out.push(...(m.areas ?? []).filter((a) => !STATES.includes(a.state)).map((a) => `area ${a.id}: unknown state ${a.state}`));
  out.push(...notFinite(m, '').map((p) => `${p}: not a finite number`));
  return out;
}
