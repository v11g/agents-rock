// Runs alone inside the loader container: no imports from lib/. percentile is a copy of lib/stats.mjs.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function percentile(sorted, p) {
  if (!sorted.length) return null;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

export const LIMITS = { requestMs: 30000, bodyBytes: 64 * 1024 };

// A JSON body goes out as application/json unless the request names its own content-type.
function init(q) {
  const json = q.body != null && typeof q.body !== 'string';
  const typed = Object.keys(q.headers ?? {}).some((k) => k.toLowerCase() === 'content-type');
  const headers = json && !typed ? { 'content-type': 'application/json', ...q.headers } : q.headers;
  return { method: q.method, headers, body: json ? JSON.stringify(q.body) : q.body, redirect: 'manual' };
}

async function fire(target, q, deadline) {
  const signal = AbortSignal.any([deadline, AbortSignal.timeout(LIMITS.requestMs)]);
  const t0 = performance.now();
  try {
    const res = await fetch(target + q.path, { ...init(q), signal });
    await res.arrayBuffer();
    const ok = (res.status >= 200 && res.status < 300) || (q.expect ?? []).includes(res.status);
    return { kind: ok ? 'ok' : 'failed', ms: performance.now() - t0 };
  } catch {
    return { kind: deadline.aborted ? 'cancelled' : 'failed', ms: 0 };
  }
}

async function worker(cfg, stats, deadline) {
  const total = cfg.requests.reduce((n, q) => n + q.weight, 0);
  while (!deadline.aborted) {
    let x = Math.random() * total;
    const q = cfg.requests.find((r) => (x -= r.weight) < 0) ?? cfg.requests.at(-1);
    const r = await fire(cfg.target, q, deadline);
    if (r.kind === 'ok') stats[q.name].lat.push(r.ms);
    else stats[q.name][r.kind]++;
  }
}

function summarize(s, seconds) {
  const lat = s.lat.sort((a, b) => a - b);
  const count = lat.length + s.failed;
  return {
    count, ok: lat.length, failed: s.failed, cancelled: s.cancelled,
    failRate: count ? s.failed / count : 0, rps: count / seconds,
    p50: percentile(lat, 50), p95: percentile(lat, 95), p99: percentile(lat, 99),
    latencySumMs: lat.reduce((a, b) => a + b, 0),
  };
}

export async function runWorkload(cfg) {
  const stats = Object.fromEntries(cfg.requests.map((q) => [q.name, { lat: [], failed: 0, cancelled: 0 }]));
  const deadline = AbortSignal.timeout(cfg.seconds * 1000);
  await Promise.all(Array.from({ length: cfg.clients }, () => worker(cfg, stats, deadline)));
  const endpoints = Object.fromEntries(Object.entries(stats).map(([n, s]) => [n, summarize(s, cfg.seconds)]));
  const all = Object.values(stats).reduce((t, s) => ({
    lat: t.lat.concat(s.lat), failed: t.failed + s.failed, cancelled: t.cancelled + s.cancelled,
  }), { lat: [], failed: 0, cancelled: 0 });
  const pooled = summarize(all, cfg.seconds);
  return { seconds: cfg.seconds, endpoints, pooled };
}

// One request sent once: its status and body, or (status) why it got none. The cap covers headers and body.
async function once(target, q) {
  try {
    const res = await fetch(target + q.path, { ...init(q), signal: AbortSignal.timeout(LIMITS.requestMs) });
    return { status: res.status, type: res.headers.get('content-type') ?? '', body: Buffer.from(await res.arrayBuffer()) };
  } catch (e) {
    return { status: e.name === 'TimeoutError' ? `aborted after ${LIMITS.requestMs / 1000} s` : e.cause?.code ?? e.message, body: null };
  }
}

// Parsed JSON when the content type says JSON, else text; a large body as its hash.
function bodyOf(r) {
  if (!r.body) return null;
  if (r.body.length > LIMITS.bodyBytes) return { sha256: createHash('sha256').update(r.body).digest('hex'), bytes: r.body.length };
  const text = r.body.toString('utf8');
  try {
    return /json/i.test(r.type) ? JSON.parse(text) : text;
  } catch {
    return text;
  }
}

// --check: every request once, in order, one client: what the app answers (compared between baseline and revisions).
export async function runCheck(cfg) {
  const responses = [];
  for (const q of cfg.requests) {
    const r = await once(cfg.target, q);
    responses.push({ name: q.name, status: r.status, body: bodyOf(r) });
  }
  return { responses };
}

// --seed: sequential, repeat times; created counts 2xx only and the first other outcome stops the seed.
export async function runSeed(cfg) {
  let created = 0;
  for (const q of Array.from({ length: cfg.repeat }, () => cfg.requests).flat()) {
    const { status } = await once(cfg.target, q);
    if (!(status >= 200 && status < 300)) return { created, failed: 1, stopped: `${q.method} ${q.path} -> ${status}` };
    created++;
  }
  return { created, failed: 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = { '--seed': runSeed, '--check': runCheck }[process.argv[2]];
  const cfg = JSON.parse(readFileSync(process.argv[mode ? 3 : 2], 'utf8'));
  const out = await (mode ?? runWorkload)(cfg);
  console.log(JSON.stringify(out));
  if (out.stopped) console.error(`seed stopped at ${out.stopped}`);
  if (out.stopped) process.exitCode = 1;
}
