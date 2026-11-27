import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, insideDir, writeInside } from './lab.mjs';
import { aggregate } from './cpuprofile.mjs';
import { normalizePy } from './pyprofile.mjs';
import { frameContext } from './frames.mjs';
import { rank } from './rank.mjs';

const parse = (dir, f) => {
  try {
    return JSON.parse(readFileSync(join(dir, f), 'utf8'));
  } catch (e) {
    throw new Error(`unreadable profile file ${f}: ${e.message}`, { cause: 'unreadable' });
  }
};
const load = (dir, ext) => (existsSync(dir) ? readdirSync(dir) : []).filter((f) => f.endsWith(ext)).map((f) => parse(dir, f));

// A truncated or garbled profile (e.g. the app died while writing it) is a missing profile, not a failed run.
export function measured(py, perf, ctx) {
  try {
    return { m: (py ? python : node)(perf, ctx) };
  } catch (e) {
    if (e.cause !== 'unreadable') throw e;
    return { m: null, error: e.message };
  }
}

// An empty raw/<key>/ for one window (key: the scale, or <scale>-<i> for repeated windows): never mixes in older files.
export function freshRaw(dir, key) {
  rmSync(insideDir(dir, `raw/${key}`), { recursive: true, force: true });
  writeInside(dir, `raw/${key}/.window`, '');
  return insideDir(dir, `raw/${key}`);
}

const add = (a, r) => ({ ...a, self: a.self + r.self, total: a.total + r.total });

// Python: one samples.json per process, rows summed by function.
function python(perf, ctx) {
  const parts = load(perf, '.samples.json').map((s) => normalizePy(s, { ctx }));
  if (!parts.length) return null;
  const rows = new Map();
  for (const r of parts.flatMap((p) => p.rows)) {
    const key = `${r.file}:${r.line}:${r.name}`;
    const old = rows.get(key);
    rows.set(key, old ? add(old, r) : r);
  }
  const cpuSeconds = parts.reduce((s, p) => s + p.cpuSeconds, 0);
  return { cpuSeconds, timeKind: 'cpu-sampled', unmapped: parts.some((p) => p.unmapped), rows: [...rows.values()] };
}

function node(perf, ctx) {
  const profiles = load(perf, '.cpuprofile');
  if (!profiles.length) return null;
  const maps = Object.assign({}, ...load(perf, '.maps.json'));
  return { ...aggregate(profiles, { ctx, maps }), timeKind: 'cpu' };
}

// w: {scale, raw, endpoints, queries, profileMissing?, extra?}. Writes findings/<scale>.json from raw/<scale>/perf.
export function writeFindings(dir, w) {
  const { scenario } = openRun(dir);
  const py = scenario.sandbox.runtime === 'python';
  const { m, error } = measured(py, join(w.raw, 'perf'), frameContext(scenario));
  const missing = w.profileMissing ?? error ?? (m ? undefined : 'no profile file arrived');
  const ranked = m ? rank(m.rows, m.cpuSeconds) : { shown: [], hidden: 0 };
  const out = { scale: w.scale, cpuSeconds: m?.cpuSeconds ?? 0, timeKind: m?.timeKind ?? (py ? 'cpu-sampled' : 'cpu'),
    functions: ranked.shown, hidden: ranked.hidden, unmapped: m?.unmapped ?? false, endpoints: w.endpoints, queries: w.queries,
    ...(missing && { profileMissing: missing }), ...w.extra };
  writeInside(dir, `findings/${w.scale}.json`, out);
  return { scale: w.scale, findings: `findings/${w.scale}.json`, top: out.functions[0]?.name ?? null, ...(missing && { profileMissing: missing }) };
}
