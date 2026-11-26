import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const KEEP = ['PATH', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG',
  'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY'];

export const DEADLINES = { build: 15 * 60e3, grace: 30e3, bootstrap: 10 * 60e3, inspect: 60e3, probe: 190e3, seed: 30 * 60e3,
  script: 30 * 60e3 };

const reducedEnv = () => Object.fromEntries(KEEP.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

// No shell, reduced env. PERFORMANCE_LAB_DOCKER points at a fake CLI in tests.
// opts.deadline (ms): then SIGINT, SIGKILL after DEADLINES.grace; resolves only once the CLI has exited.
export function docker(args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PERFORMANCE_LAB_DOCKER || 'docker', args, { cwd: opts.cwd, env: reducedEnv() });
    const s = { out: '', err: '', timedOut: false };
    child.stdout.on('data', (d) => { s.out += d; });
    child.stderr.on('data', (d) => { s.err += d; });
    const timer = opts.deadline && setTimeout(() => cancel(child, s), opts.deadline);
    child.on('error', reject);
    child.on('close', (code) => resolve(finish(code, s, timer)));
  });
}

function finish(code, s, timer) {
  clearTimeout(timer);
  clearTimeout(s.kill);
  return { code, out: s.out, err: s.err, timedOut: s.timedOut };
}

// SIGINT first: BuildKit cancels the solve when its client cancels.
function cancel(child, s) {
  s.timedOut = true;
  child.kill('SIGINT');
  s.kill = setTimeout(() => child.kill('SIGKILL'), DEADLINES.grace);
}

// The last 30 lines of a command's output, for error messages.
export const tail = (r) => `${r.out}${r.err}`.trim().split('\n').slice(-30).join('\n');

export function compose(runDir, args, opts = {}) {
  const { name } = JSON.parse(readFileSync(join(runDir, 'compose.json'), 'utf8'));
  return docker(['compose', '-f', 'compose.json', '-p', name, '--env-file', 'empty.env', ...args], { ...opts, cwd: runDir });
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
