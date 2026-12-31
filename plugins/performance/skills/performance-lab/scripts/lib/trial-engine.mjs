// Turns the windows of interleaved rounds into one verdict with the statistics engine.
import { CPU_FLOOR_MS } from './cgroup.mjs';
import { failed } from './refs.mjs';
import { bootstrapRatio, median, noiseOf, ratio as divide } from './stats/bootstrap.mjs';
import { resourceVerdict, shouldExtend, verdictOf } from './stats/verdict.mjs';

const ROLES = ['base', 'candidate', 'control'];
const GOALS = { speed: 'speed', latency: 'speed', database: 'speed', memory: 'memory', io: 'io' };

export function goalOf(proposal) {
  const goal = GOALS[proposal.dimension];
  if (!goal) throw new Error('trials for leak and size proposals come in a later version');
  return goal;
}

function latency(w, target) {
  if (target === 'script') return w.script?.exitCode === 0 ? w.script.seconds : null;
  const route = w.routes?.[target];
  return route && route.ok !== 0 && !failed(route) ? route.p50 ?? null : null;
}

const READ = {
  memory: (r) => r.memoryPeak,
  io: (r) => (r.readPerRequest == null || r.writePerRequest == null ? null : r.readPerRequest + r.writePerRequest),
  cpu: (r) => (r.cpuMs < CPU_FLOOR_MS ? null : r.cpuMsPerRequest),
};

export function metricOf(goal, target) {
  if (goal === 'speed') return (w) => latency(w, target);
  return (w) => (w.resources ? READ[goal](w.resources) ?? null : null);
}

const unusable = (groups, point, reason) => ({ groups, ratio: { point: Number.isFinite(point) ? point : null }, noise: null, reason });

function compare(counted, metric, seed) {
  const groups = Object.fromEntries(ROLES.map((role) =>
    [role, counted.filter((x) => x.role === role).map((x) => metric(x.w)).filter((v) => v !== null)]));
  if (ROLES.some((role) => groups[role].length < 3)) {
    return unusable(groups, divide(median(groups.base), median(groups.candidate)), 'fewer than 3 usable runs');
  }
  const ratio = bootstrapRatio(groups.base, groups.candidate, { seed });
  const noise = noiseOf(groups.base, groups.control, seed);
  if (![ratio.point, ratio.low, ratio.high, noise].every(Number.isFinite)) return unusable(groups, ratio.point, 'a reading was 0');
  return { groups, ratio, noise };
}

// A resource can only pass when speed could be judged on the same windows.
function judge(cmp, goal, speed) {
  const reason = cmp.reason ?? (goal === 'speed' ? undefined : speed.reason);
  if (reason) return { verdict: 'inconclusive', reason };
  if (goal === 'speed') return { verdict: verdictOf(cmp.ratio, cmp.noise) };
  return resourceVerdict(cmp.ratio, cmp.noise, speed.ratio);
}

function cpuOf(counted, seed, speed) {
  const cmp = compare(counted, metricOf('cpu'), seed);
  const { low, point, high } = cmp.ratio;
  const pct = cmp.reason ? null : [low, point, high].map((ratio) => (1 - 1 / ratio) * 100);
  return { ratio: cmp.ratio, ...judge(cmp, 'cpu', speed), pct };
}

// windows: runRounds output; round 0 (the warm-up) is not counted.
export function decide(windows, { goal, target, seed, cpu }) {
  const counted = windows.filter((x) => x.round > 0);
  const runs = new Set(counted.map((x) => x.round)).size;
  const main = compare(counted, metricOf(goal, target), seed);
  const speed = goal === 'speed' ? main : compare(counted, metricOf('speed', target), seed);
  const extend = !main.reason && shouldExtend({ ci: main.ratio, noise: main.noise, goal, runs });
  const measure = { goal, target, runs, ...main, ...judge(main, goal, speed), extend };
  if (goal !== 'speed') measure.speed = { ratio: speed.ratio, ...judge(speed, 'speed') };
  if (cpu) measure.cpu = cpuOf(counted, seed, speed);
  return measure;
}
