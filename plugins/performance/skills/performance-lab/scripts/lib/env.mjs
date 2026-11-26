const SECRET = /(KEY|TOKEN|SECRET|PASSWORD)$/i;
const STRIP = /^--(inspect|debug|cpu-prof|heap-prof|prof|perf-)/;
const PERF_AGENT = '--require /perf-lib/perf-agent.cjs';

function urlHost(value) {
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  try {
    return new URL(value).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
}

// shortcut: one URL per value; comma-separated host lists are judged by the first host only.
export function safeEnv(env, serviceNames, credentials = []) {
  const out = {};
  const blocked = [];
  for (const [key, raw] of Object.entries(env)) {
    const value = String(raw);
    const host = urlHost(value);
    const keep = host === null ? !SECRET.test(key) || credentials.includes(value) : serviceNames.includes(host);
    out[key] = keep ? value : host === null ? 'perf-lab-dummy' : 'http://blocked.invalid';
    if (!keep) blocked.push(key);
  }
  return { env: out, blocked };
}

// shortcut: NODE_OPTIONS is split on whitespace (no quoted values) and flags must use the = form.
function stripNodeOptions(value = '') {
  const tokens = value.split(/\s+/).filter(Boolean);
  const stripped = tokens.filter((t) => STRIP.test(t));
  return { value: [...tokens.filter((t) => !STRIP.test(t)), PERF_AGENT].join(' '), stripped };
}

const credentialsOf = (sandbox) => [...sandbox.services.flatMap((s) => Object.values(s.env ?? {})),
  sandbox.postgres?.password].filter((v) => v !== undefined).map(String);

// The app's environment: sandbox.env (made safe) over runtime defaults, plus explicit overrides
// for every flagged key the image inherits. Unflagged inherited keys stay with the image.
export function appEnv(sandbox, imageEnv, serviceNames) {
  const inherited = Object.fromEntries((imageEnv ?? []).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
  const defaults = sandbox.runtime === 'node' ? { NODE_ENV: 'production' } : { DEBUG: 'False' };
  const own = safeEnv({ ...defaults, ...sandbox.env }, serviceNames, credentialsOf(sandbox));
  const inh = safeEnv(inherited, serviceNames);
  const overrides = inh.blocked.filter((k) => !(k in own.env));
  const env = { ...Object.fromEntries(overrides.map((k) => [k, inh.env[k]])), ...own.env };
  if (sandbox.runtime === 'python') return { env, blocked: [...own.blocked, ...overrides], stripped: [] };
  const node = stripNodeOptions(sandbox.env.NODE_OPTIONS ?? inherited.NODE_OPTIONS);
  return { env: { ...env, NODE_OPTIONS: node.value }, blocked: [...own.blocked, ...overrides], stripped: node.stripped };
}
