import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
  'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY'];

export const DEADLINES = { build: 15 * 60e3, grace: 30e3, bootstrap: 10 * 60e3, inspect: 60e3, probe: 190e3, seed: 30 * 60e3,
  script: 30 * 60e3, exit: 10e3 };

export const reducedEnv = () => Object.fromEntries(KEEP.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

const ambient = new AsyncLocalStorage();
// Every docker() call inside work (all of up, seed, profile) gets opts {signal, onSpawn} without threading them through.
export const withDocker = (opts, work) => ambient.run(opts, work);

// No shell, reduced env. PERFORMANCE_LAB_DOCKER points at a fake CLI in tests.
// opts.deadline (ms) or opts.signal aborting: SIGINT, SIGKILL after DEADLINES.grace; resolves only once the CLI has exited,
// with timedOut (the deadline) or aborted (the signal) set.
// opts.onSpawn(pid): right after spawn. Once aborted, no new CLI starts.
export function docker(args, opts = {}) {
  const o = { ...ambient.getStore(), ...opts };
  if (o.signal?.aborted) return Promise.resolve({ code: null, out: '', err: 'aborted', timedOut: false, aborted: true });
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PERFORMANCE_LAB_DOCKER || 'docker', args, { cwd: o.cwd, env: reducedEnv() });
    if (child.pid) o.onSpawn?.(child.pid);
    const s = { out: '', err: '', timedOut: false, aborted: false };
    child.stdout.on('data', (d) => { s.out += d; });
    child.stderr.on('data', (d) => { s.err += d; });
    const stop = () => cancel(child, s, 'aborted');
    const timer = o.deadline && setTimeout(() => cancel(child, s, 'timedOut'), o.deadline);
    o.signal?.addEventListener('abort', stop, { once: true });
    child.on('error', reject);
    child.on('close', (code) => {
      o.signal?.removeEventListener('abort', stop);
      resolve(finish(code, s, timer));
    });
  });
}

function finish(code, s, timer) {
  clearTimeout(timer);
  clearTimeout(s.kill);
  return { code, out: s.out, err: s.err, timedOut: s.timedOut, aborted: s.aborted };
}

// SIGINT first: BuildKit cancels the solve when its client cancels.
function cancel(child, s, why) {
  if (s.timedOut || s.aborted) return;
  s[why] = true;
  child.kill('SIGINT');
  s.kill = setTimeout(() => child.kill('SIGKILL'), DEADLINES.grace);
}

// The last 30 lines of a command's output, for error messages.
export const tail = (r) => `${r.out}${r.err}`.trim().split('\n').slice(-30).join('\n');

export function compose(runDir, args, opts = {}) {
  const { name } = JSON.parse(readFileSync(join(runDir, 'compose.json'), 'utf8'));
  const { override, ...rest } = opts;
  const files = ['-f', 'compose.json', ...(override ? ['-f', override] : [])];
  return docker(['compose', ...files, '-p', name, '--env-file', 'empty.env', ...args], { ...rest, cwd: runDir });
}

export async function imageInfo(ref) {
  const r = await docker(['image', 'inspect', ref]);
  if (r.code !== 0) throw new Error(`cannot inspect image ${ref}: ${r.err.trim()}`);
  return JSON.parse(r.out)[0];
}

// A disposable container for helper scripts: never the image ENTRYPOINT, never a preload, never a network.
// ctx: {run, dir, image, runtimeBin, name}; name lets a deadline docker kill it.
export const inspectionArgs = (ctx, argv) => ['run', '--rm', '--name', ctx.name, '--network', 'none', '--entrypoint', ctx.runtimeBin,
  '-e', 'NODE_OPTIONS=', '-e', 'PERF_CTL=1', '--label', `performance-lab.project=${ctx.run.projectHash}`,
  '--label', `performance-lab.run=${ctx.run.id}`, '--label', `performance-lab.dir=${ctx.dir}`, ctx.image, ...argv];
