import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker } from './docker.mjs';

const LOCAL = /^(unix|npipe):\/\//;
const ARCH = { x64: 'amd64', arm64: 'arm64' };
const LISTS = {
  darwin: ['lsof', ['-nP', '-iTCP', '-sTCP:LISTEN'], /:(\d+) \(LISTEN\)/],
  win32: ['netstat', ['-ano', '-p', 'TCP'], /:(\d+)\s+\S+\s+LISTENING/],
};

// Phase 1 is local-only: the host-port check can only see this machine's listeners.
export async function checkLocalDaemon() {
  const ctx = process.env.DOCKER_HOST ? null : await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
  const host = process.env.DOCKER_HOST || ctx.out.trim();
  if (!LOCAL.test(host)) throw new Error(`Docker endpoint ${host || '(unknown)'} is not a local socket; the performance lab only runs against a local daemon`);
  return host;
}

export async function engineMajor() {
  const r = await docker(['version', '--format', '{{.Server.Version}}']);
  const major = parseInt(r.out, 10);
  if (r.code !== 0 || !Number.isInteger(major)) throw new Error(`cannot read the Docker Engine version: ${r.err.trim()}`);
  return major;
}

// Image Architecture differs from this machine's: the app runs under emulation.
export const emulated = (arch) => Boolean(arch) && arch !== (ARCH[process.arch] ?? process.arch);

function readProc(proc, name) {
  try {
    return readFileSync(join(proc, 'net', name), 'utf8');
  } catch (e) {
    if (name === 'tcp6') return '';
    throw e;
  }
}

function procPorts(proc) {
  const rows = ['tcp', 'tcp6'].map((f) => readProc(proc, f)).join('\n').split('\n').map((l) => l.trim().split(/\s+/));
  return rows.filter((f) => f[3] === '0A').map((f) => parseInt(f[1].split(':')[1], 16));
}

function cmdPorts([cmd, args, re]) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error || (r.status !== 0 && !r.stdout)) throw new Error(`${cmd} failed`);
  return r.stdout.split('\n').map((l) => re.exec(l)?.[1]).filter(Boolean).map(Number);
}

// Listening TCP ports on this machine; failing to list them stops the run.
export function hostPorts(platform = process.platform, proc = '/proc') {
  try {
    const ports = platform === 'linux' ? procPorts(proc) : cmdPorts(LISTS[platform]);
    return [...new Set(ports)].sort((a, b) => a - b);
  } catch (e) {
    throw new Error(`cannot list this machine's listening ports (${e.message}); the sandbox's isolation cannot be verified`);
  }
}
