import { writeInside } from './paths.mjs';
import { appEnv } from './env.mjs';
import { pythonLaunch } from './launch.mjs';

const PG_COMMAND = ['postgres', '-c', 'shared_preload_libraries=pg_stat_statements'];
// TCP, not the socket: the image's init-time server listens on the socket only.
const PG_HEALTH = { test: ['CMD', 'pg_isready', '-h', '127.0.0.1'], interval: '2s', timeout: '5s', retries: 60 };
const GATEWAY = { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' };

export const escapeCompose = (value) => String(value).replaceAll('$', () => '$$');

function escapeAll(v) {
  if (typeof v === 'string') return escapeCompose(v);
  if (Array.isArray(v)) return v.map(escapeAll);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escapeAll(x)]));
}

function entrypoint(sandbox) {
  if (sandbox.runtime !== 'python') return sandbox.command;
  const p = pythonLaunch(sandbox);
  const target = p.module ? ['--module', p.module] : ['--script', p.script];
  return [sandbox.runtimeBin ?? 'python', '/perf-lib/perf_run.py', ...target, '--', ...p.args];
}

function service(s, sandbox, labels) {
  const def = { image: s.image, environment: s.env ?? {}, networks: ['lab'], labels };
  const pg = s.name === sandbox.postgres?.service || /(^|\/)postgres([:@]|$)/.test(s.image);
  return pg ? { ...def, command: PG_COMMAND, healthcheck: PG_HEALTH } : def;
}

function network(ctx, labels) {
  const lab = { internal: true, enable_ipv6: false, labels };
  if (ctx.engineMajor >= 28) return { ...lab, driver_opts: GATEWAY };
  if (!ctx.allowHostReach) throw new Error(`Docker Engine ${ctx.engineMajor} cannot cut the sandbox off from this machine (needs 28+); upgrade Docker, or pass --allow-host-reach`);
  return lab;
}

// run: run.json fields + dir. ctx.image.env: the image's inherited Config.Env.
export function buildCompose(sandbox, run, ctx) {
  const labels = { 'performance-lab.project': run.projectHash, 'performance-lab.run': run.id, 'performance-lab.dir': run.dir };
  const names = sandbox.services.map((s) => s.name);
  if (names.some((n) => n === 'app' || n === 'loader')) throw new Error('service names app and loader are reserved');
  const env = appEnv(sandbox, ctx.image.env, ['app', 'loader', ...names]);
  const volumes = sandbox.volumes ?? [];
  const app = { image: ctx.image.name, entrypoint: entrypoint(sandbox), command: [], environment: env.env, networks: ['lab'],
    labels, volumes: volumes.map((v) => ({ type: 'volume', source: v.name, target: v.path })) };
  const loader = { image: 'node:22-alpine', command: ['sleep', 'infinity'], networks: ['lab'], labels };
  return escapeAll({
    name: `perf-${run.projectHash}-${run.id}`,
    services: { ...Object.fromEntries(sandbox.services.map((s) => [s.name, service(s, sandbox, labels)])), app, loader },
    networks: { lab: network(ctx, labels) },
    volumes: Object.fromEntries(volumes.map((v) => [v.name, { labels }])),
    'x-performance-lab': { blockedEnv: env.blocked, strippedNodeOptions: env.stripped },
  });
}

export function writeCompose(runDir, compose) {
  writeInside(runDir, 'compose.json', compose);
  writeInside(runDir, 'empty.env', '');
}
