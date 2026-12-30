// The app container's cgroup v2 readings: three snapshots per window become per-window resource figures.
import { compose } from './docker.mjs';
import { runtimeBin } from './measure.mjs';

const COUNTERS = ['memoryCurrent', 'memoryPeak', 'cpuUsec', 'ioRead', 'ioWrite'];
const unread = () => Object.fromEntries(COUNTERS.map((k) => [k, null]));

export async function readCgroup(dir, sandbox) {
  const node = sandbox.runtime !== 'python';
  const env = node ? ['-e', 'PERF_CTL=1', '-e', 'NODE_OPTIONS='] : ['-e', 'PERF_CTL=1'];
  const file = node ? '/perf-lib/cgroup-read.cjs' : '/perf-lib/cgroup_read.py';
  const r = await compose(dir, ['exec', '-T', ...env, 'app', runtimeBin(sandbox), file]);
  if (r.code !== 0) return unread();
  try {
    return JSON.parse(r.out);
  } catch {
    return unread();
  }
}

// The two before-reads differ by the reader's own cost, which the after-read also paid once.
function delta({ first, second, after }, key) {
  if ([first, second, after].some((s) => s[key] === null)) return null;
  return Math.max(0, after[key] - second[key] - (second[key] - first[key]));
}

const per = (total, n) => (total === null || !n ? null : total / n);

export function resources(snaps, okRequests, seconds) {
  const cpuUsec = delta(snaps, 'cpuUsec');
  const cpuMs = per(cpuUsec, 1000);
  const readBytes = delta(snaps, 'ioRead');
  const writeBytes = delta(snaps, 'ioWrite');
  const { memoryPeak, memoryCurrent } = snaps.after;
  const missing = { memory: [memoryPeak, memoryCurrent], cpu: [cpuMs], io: [readBytes, writeBytes] };
  return { memoryPeak, memoryCurrent, cpuMs, cores: per(cpuMs, seconds * 1000), cpuMsPerRequest: per(cpuMs, okRequests),
    readBytes, writeBytes, readPerRequest: per(readBytes, okRequests), writePerRequest: per(writeBytes, okRequests),
    unavailable: Object.keys(missing).filter((k) => missing[k].includes(null)) };
}

const LIMITS = { memory: ['maxMemory', 'memoryPeak'], cpu: ['maxCpu', 'cores'], read: ['maxRead', 'readPerRequest'],
  write: ['maxWrite', 'writePerRequest'] };
export const CPU_FLOOR_MS = 50;

// A limit is reached at equality. A window that cannot be judged never passes.
function verdict(windows, [limit, field], limits) {
  const seen = windows.map((w) => w[field]).filter((v) => v !== null);
  const worst = seen.length ? Math.max(...seen) : null;
  const max = limits[limit];
  if (max === undefined) return { state: 'none', worst };
  const unread = !windows.length || seen.length < windows.length;
  if (field === 'cores' && !unread && windows.some((w) => w.cpuMs < CPU_FLOOR_MS)) return { state: 'inconclusive', worst };
  if (worst !== null && worst >= max) return { state: 'exceeded', worst };
  return { state: unread ? 'unavailable' : 'pass', worst };
}

export const checkLimits = (windows, limits = {}) =>
  Object.fromEntries(Object.entries(LIMITS).map(([k, spec]) => [k, verdict(windows, spec, limits)]));
