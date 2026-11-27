import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, checkScale, writeInside } from './lab.mjs';
import { PENDING, addStep, pendingSteps } from './seed-steps.mjs';

export { seedSteps } from './seed-steps.mjs';
import { DEADLINES, compose, docker } from './docker.mjs';
import { must } from './sandbox.mjs';
import { guard } from './teardown.mjs';

const since = (t0) => (Date.now() - t0) / 1000;

function opened(runDir) {
  const { run, scenario, lab } = openRun(runDir);
  return { run, scenario, dir: join(lab, 'runs', run.id) };
}

// lab.mjs seed <runDir> -- <argv>: the project's seed command in a one-off app container, never profiled.
export async function seed(runDir, argv, opts = {}) {
  if (!argv.length) throw new Error('seed needs a command after --');
  const { run, dir } = opened(runDir);
  const name = `perf-${run.projectHash}-${run.id}-seed`;
  return guard(dir, opts, async () => {
    const t0 = Date.now();
    const r = await compose(dir, ['run', '--rm', '-T', '--no-deps', '--name', name, '--entrypoint', argv[0],
      '-e', 'NODE_OPTIONS=', '-e', 'PERF_CTL=1', 'app', ...argv.slice(1)], { deadline: DEADLINES.seed });
    if (r.timedOut) await docker(['kill', name]);
    await must(r, 'seed');
    addStep(dir, { kind: 'cmd', argv });
    return { seconds: since(t0) };
  });
}

const str = (v) => typeof v === 'string' && v !== '';

function readSeed(file) {
  const s = JSON.parse(readFileSync(file, 'utf8'));
  const ok = Array.isArray(s?.requests) && s.requests.length > 0 && Number.isInteger(s.repeat) && s.repeat > 0
    && s.requests.every((q) => str(q?.method) && str(q.path) && q.path.startsWith('/'));
  if (!ok) throw new Error('seed file must be {requests: [{method, path, body?}], repeat: <positive integer>}');
  return s;
}

// lab.mjs seed-api <runDir> <seed.json>: requests sent one by one from loader; the first non-2xx stops it.
export async function seedApi(runDir, file, opts = {}) {
  const spec = readSeed(file);
  const { scenario, dir } = opened(runDir);
  if (scenario.sandbox?.kind !== 'server') throw new Error('seed-api needs a server sandbox');
  return guard(dir, opts, async () => {
    const t0 = Date.now();
    writeInside(dir, 'loader-seed.json', { ...spec, target: `http://app:${scenario.sandbox.port}` });
    await must(compose(dir, ['cp', join(dir, 'loader-seed.json'), 'loader:/loader-seed.json']), 'copying the seed');
    const r = await compose(dir, ['exec', '-T', 'loader', 'node', '/workload.mjs', '--seed', '/loader-seed.json'], { deadline: DEADLINES.seed });
    await must(r, 'seed-api');
    const file = `seeds/${existsSync(join(dir, 'seeds')) ? readdirSync(join(dir, 'seeds')).length : 0}.json`;
    writeInside(dir, file, spec);
    addStep(dir, { kind: 'api', file });
    return { ...JSON.parse(r.out), seconds: since(t0) };
  });
}

const count = (v) => Number.isFinite(v) && v >= 0;

// lab.mjs seed-record: what the agent seeded for one scale, or why it skipped it.
export function seedRecord(runDir, o) {
  const { dir } = opened(runDir);
  const scale = checkScale(o.scale);
  const skip = o.skip !== undefined;
  if (!skip && !(count(o.items) && count(o.seconds))) throw new Error('seed-record needs --items and --seconds, or --skip "<reason>"');
  const rec = { scale, items: o.items ?? null, seedSeconds: o.seconds ?? null, ...(skip ? { skipped: o.skip } : { steps: pendingSteps(dir) }) };
  writeInside(dir, `scales/${scale}.json`, rec);
  if (!skip) writeInside(dir, PENDING, []);
  return rec;
}
