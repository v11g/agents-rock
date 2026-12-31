// The clean timing phase: unprofiled windows, each on a fresh app, with the container's resources around the workload.
import { join } from 'node:path';
import { openRun, checkScale, writeInside } from './lab.mjs';
import { compose } from './docker.mjs';
import { must, startApp } from './sandbox.mjs';
import { guard } from './teardown.mjs';
import { pg, runLoad } from './measure.mjs';
import { PG_QUERY, PG_RESET, parsePg, queryShares } from './pgstats.mjs';
import { scriptWindow } from './script-run.mjs';
import { checkRuns } from './repeats.mjs';
import { readCgroup, resources, checkLimits } from './cgroup.mjs';
import { summarize, noiseFrom } from './timing-summary.mjs';
import { median } from './stats/bootstrap.mjs';

async function serverWindow(dir, { sandbox, workload }, override) {
  writeInside(dir, 'loader-workload.json', workload);
  await must(compose(dir, ['cp', join(dir, 'loader-workload.json'), 'loader:/workload.json']), 'copying the workload');
  const t0 = Date.now();
  await startApp(dir, sandbox, { flags: ['--force-recreate'], override });
  const startupMs = Date.now() - t0;
  await pg(dir, sandbox, PG_RESET);
  const first = await readCgroup(dir, sandbox);
  const second = await readCgroup(dir, sandbox);
  const { endpoints, pooled } = await runLoad(dir, workload);
  const stats = await pg(dir, sandbox, PG_QUERY);
  const after = await readCgroup(dir, sandbox);
  const queries = stats === null ? [] : queryShares(parsePg(stats), Object.values(endpoints));
  return { startupMs, routes: endpoints, pooled, queries,
    resources: resources({ first, second, after }, pooled.ok, workload.seconds) };
}

export async function timedWindow(dir, scenario, { override } = {}) {
  if (scenario.sandbox.kind !== 'script') return serverWindow(dir, scenario, override);
  const { extra } = await scriptWindow(dir, scenario, { key: 'timing', mode: 'time', override });
  return { startupMs: null, script: extra.script, resources: null };
}

async function timedWindows(dir, scenario, count) {
  const windows = [];
  for (let i = 0; i < count; i++) windows.push(await timedWindow(dir, scenario));
  return windows;
}

// lab.mjs timing <runDir> --scale N [--windows K]: any failure tears the sandbox down (unless keep).
export async function timing(runDir, scale, opts = {}) {
  const { run, scenario, lab } = openRun(runDir);
  const dir = join(lab, 'runs', run.id);
  checkScale(scale);
  const count = checkRuns(opts.windows ?? 5);
  return guard(dir, opts, async () => {
    const windows = await timedWindows(dir, scenario, count);
    const noise = noiseFrom(windows);
    const startups = windows.map((w) => w.startupMs).filter((ms) => ms !== null);
    writeInside(dir, `timing/${scale}.json`, { scale, windows, noise, startupMs: startups.length ? median(startups) : null,
      summary: summarize(windows), limits: checkLimits(windows.map((w) => w.resources).filter(Boolean), scenario.limits) });
    return { scale, timing: `timing/${scale}.json`, noise };
  });
}
