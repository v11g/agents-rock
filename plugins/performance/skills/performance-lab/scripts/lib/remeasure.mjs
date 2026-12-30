import { cpSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { checkScale, insideDir, newRun, openRun, record, writeInside } from './lab.mjs';
import { compose, withDocker } from './docker.mjs';
import { must, startApp, up } from './sandbox.mjs';
import { seed, seedApi, seedSteps } from './seed-record.mjs';
import { down } from './teardown.mjs';
import { stopPid } from './pids.mjs';

// closeChild owns teardown: no step downs the child on its own.
const KEEP = { keep: true };
const dockerOpts = (o) => ({ signal: o.signal, onSpawn: o.onSpawn });

// A child run in the parent's lab for the source tree, with the parent's scenario, seeds and seed records.
function newChild(parentRunDir, sourceDir, opts) {
  const { run, lab } = openRun(parentRunDir);
  const { id, dir } = newRun(lab, { project: join(sourceDir, run.git?.rel ?? ''), from: run.id });
  opts.onRun?.(id);
  record(dir, { trialOf: run.id });
  for (const f of ['seeds', 'scales']) {
    if (existsSync(join(lab, 'runs', run.id, f))) cpSync(join(lab, 'runs', run.id, f), join(dir, f), { recursive: true });
  }
  return { id, dir, scale: opts.scale, opts, responses: null, allowBuildNetwork: run.allowBuildNetwork };
}

async function replay(child) {
  const steps = seedSteps(child.dir, child.scale);
  for (const [i, s] of steps.entries()) {
    child.opts.log?.(`seed step ${i + 1} of ${steps.length}`);
    if (s.kind === 'cmd') await seed(child.dir, s.argv, KEEP);
    else await seedApi(child.dir, insideDir(child.dir, s.file), KEEP);
  }
}

// Every workload request once, in order, right after seeding and before any window. Script runs: null (not compared).
async function check(child) {
  const { scenario } = openRun(child.dir);
  if (scenario.sandbox.kind !== 'server') return null;
  child.opts.log?.('checking responses');
  writeInside(child.dir, 'loader-workload.json', scenario.workload);
  await must(compose(child.dir, ['cp', join(child.dir, 'loader-workload.json'), 'loader:/workload.json']), 'copying the workload');
  const deadline = (scenario.workload.requests.length * 30 + 60) * 1000;
  const r = compose(child.dir, ['exec', '-T', 'loader', 'node', '/workload.mjs', '--check', '/workload.json'], { deadline });
  return JSON.parse((await must(r, 'the response check')).out).responses;
}

// opts: {scale, signal?, onSpawn?(pid), onRun?(runId), log?(line)}. Any failure downs the child, then throws.
export async function openSource(parentRunDir, sourceDir, opts) {
  checkScale(opts.scale);
  const child = newChild(parentRunDir, sourceDir, opts);
  // The parent's network rule, so the candidate and the reference image build alike.
  const upOpts = { ...KEEP, allowBuildNetwork: child.allowBuildNetwork };
  try {
    await withDocker(dockerOpts(opts), async () => {
      opts.log?.('starting the sandbox');
      await up(child.dir, upOpts);
      await replay(child);
      child.responses = await check(child);
    });
    return child;
  } catch (e) {
    await closeChild(child);
    throw e;
  }
}

// The response check again, after recreating the app from the override's image (compose-ref.json: the reference).
export function checkResponses(child, override) {
  return withDocker(dockerOpts(child.opts), async () => {
    if (override) await startApp(child.dir, openRun(child.dir).scenario.sandbox, { flags: ['--force-recreate'], override });
    return check(child);
  });
}

// Outside any signal, also an ambient one: an aborted child must still go down.
export function closeChild(child) {
  child.opts.log?.('tearing down');
  return withDocker({}, () => down(child.dir));
}

// After a bridge restart: stop the docker CLIs it recorded (only while still the same processes), then down the child.
// A process that would not exit is reported after the child is down.
export async function restore(childDir, pids) {
  const stops = await Promise.allSettled(pids.map(stopPid));
  const out = await withDocker({}, () => down(childDir));
  const stuck = stops.find((s) => s.status === 'rejected');
  if (stuck) throw stuck.reason;
  return out;
}
