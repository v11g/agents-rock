import { request } from 'node:http';
import { spawn } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveBridge } from '../lib/bridge-serve.mjs';
import { trialRun } from './revision-helpers.mjs';

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), '..', 'bridge.mjs');

// Right Host, Origin and token unless a test overrides them; a null header is left out.
function options(b, o) {
  const sep = o.path.includes('?') ? '&' : '?';
  const token = o.token === undefined ? b.token : o.token;
  const given = Object.entries(o.headers ?? {}).filter(([, v]) => v !== undefined);
  const headers = { host: `127.0.0.1:${b.port}`, origin: `http://127.0.0.1:${b.port}`, 'content-type': 'application/json',
    ...Object.fromEntries(given) };
  return { host: '127.0.0.1', port: b.port, method: o.method ?? 'GET', path: o.path + (token === null ? '' : `${sep}t=${token}`),
    headers: Object.fromEntries(Object.entries(headers).filter(([, v]) => v !== null)) };
}

// An event stream resolves at its headers, with res to close; anything else with its whole body.
function collect(res, resolve) {
  const out = { status: res.statusCode, headers: res.headers, body: '' };
  if (/event-stream/.test(res.headers['content-type'] ?? '')) return resolve({ ...out, res });
  res.on('data', (d) => (out.body += d));
  res.on('end', () => resolve(out));
}

// One request to an in-process bridge.
export function call(b, o) {
  return new Promise((resolve, reject) => {
    const req = request(options(b, o), (res) => collect(res, resolve));
    req.on('error', reject);
    req.end(o.body === undefined ? undefined : JSON.stringify(o.body));
  });
}

const opened = [];
// For afterEach: a failed test must not leave its bridge listening.
export const closeAll = () => Promise.all(opened.splice(0).map((b) => b.shutdown()));

// A profiled trial run (fake docker and claude) and its lab's bridge in this process; rebuilds and deliveries are recorded.
export async function served(opts = {}) {
  const r = trialRun(opts.responses);
  const lab = dirname(dirname(r.dir));
  const seen = { rebuilt: [], delivered: [] };
  const b = await serveBridge(lab, { rebuild: (d) => seen.rebuilt.push(d), deliver: (...a) => seen.delivered.push(a), ...opts });
  opened.push(b);
  return { ...r, lab, b, seen, id: basename(r.dir) };
}

// bridge.mjs as the agent runs it; resolves {status, out, err}.
export function cli(args, env = {}) {
  const opts = { env: { ...process.env, ...env } };
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [BRIDGE, ...args], opts);
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (status) => resolve({ status, out, err }));
  });
}
