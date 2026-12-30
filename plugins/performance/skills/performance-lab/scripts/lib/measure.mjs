import { join } from 'node:path';
import { openRun, checkScale, writeInside } from './lab.mjs';
import { compose, docker } from './docker.mjs';
import { must, startApp } from './sandbox.mjs';
import { guard } from './teardown.mjs';
import { PG_QUERY, PG_RESET, parsePg, queryShares } from './pgstats.mjs';
import { freshRaw, writeFindings } from './findings.mjs';
import { scriptWindow } from './script-run.mjs';
import { checkRuns, repeat } from './repeats.mjs';

export const runtimeBin = (sandbox) => sandbox.runtimeBin ?? (sandbox.runtime === 'python' ? 'python' : 'node');

// Profiler control runs beside the app with PERF_CTL=1, so it is never profiled itself.
function ctl(dir, sandbox, cmd) {
  const node = sandbox.runtime !== 'python';
  const env = node ? ['-e', 'PERF_CTL=1', '-e', 'NODE_OPTIONS='] : ['-e', 'PERF_CTL=1'];
  const file = node ? '/perf-lib/perf-ctl.cjs' : '/perf-lib/perf_ctl.py';
  return must(compose(dir, ['exec', '-T', ...env, 'app', runtimeBin(sandbox), file, cmd]), `profiler ${cmd}`);
}

export async function pg(dir, sandbox, sql) {
  const p = sandbox.postgres;
  if (!p) return null;
  return (await must(compose(dir, ['exec', '-T', p.service, 'psql', '-U', p.user, '-d', p.db, '-At', '-c', sql]), 'query stats')).out;
}

async function appState(dir) {
  const out = (await must(compose(dir, ['ps', '-a', '--format', 'json', 'app']), 'reading the app state')).out.trim();
  // Compose prints one JSON object per line (older versions: one array).
  const list = out.startsWith('[') ? JSON.parse(out) : out.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const app = list.find((c) => c.Service === 'app');
  if (!app) throw new Error('the app container is gone');
  return app;
}

// An app that exited mid-window does not fail the run: keep what /perf holds and say the profile is missing.
async function closeWindow(dir, sandbox, raw) {
  const app = await appState(dir);
  if (app.State === 'running') {
    await ctl(dir, sandbox, 'stop');
    await must(compose(dir, ['cp', 'app:/perf', raw]), 'copying the profiles');
    return {};
  }
  await docker(['cp', `${app.ID}:/perf`, raw]);
  const logs = await compose(dir, ['logs', '--no-color', '--tail', '30', 'app']);
  writeInside(raw, 'app.log', logs.out + logs.err);
  return { profileMissing: `app exited (code ${app.ExitCode}) during the window` };
}

export async function runLoad(dir, workload) {
  const load = compose(dir, ['exec', '-T', 'loader', 'node', '/workload.mjs', '/workload.json'], { deadline: (workload.seconds + 60) * 1000 });
  return JSON.parse((await must(load, 'the workload')).out);
}

// The window: profiler start, workload, query stats read at once (before stop adds its own work).
async function window(dir, { sandbox, workload }) {
  writeInside(dir, 'loader-workload.json', workload);
  await must(compose(dir, ['cp', join(dir, 'loader-workload.json'), 'loader:/workload.json']), 'copying the workload');
  await pg(dir, sandbox, PG_RESET);
  await ctl(dir, sandbox, 'start');
  const { endpoints } = await runLoad(dir, workload);
  const stats = await pg(dir, sandbox, PG_QUERY);
  return { endpoints, queries: stats === null ? [] : queryShares(parsePg(stats), Object.values(endpoints)) };
}

async function serverWindow(dir, scenario, { scale, key }) {
  await startApp(dir, scenario.sandbox, { flags: ['--force-recreate'] });
  const measured = await window(dir, scenario);
  const raw = freshRaw(dir, key);
  const closed = await closeWindow(dir, scenario.sandbox, raw);
  await startApp(dir, scenario.sandbox);
  return { scale, raw, ...measured, ...closed };
}

// lab.mjs profile <runDir> --scale N [--runs K]: K measurement windows (K > 1 also writes repeats/<scale>/<i>.json);
// any failure tears the sandbox down (unless keep).
export async function profile(runDir, scale, opts = {}) {
  const { run, scenario, lab } = openRun(runDir);
  const dir = join(lab, 'runs', run.id);
  checkScale(scale);
  const runs = checkRuns(opts.runs ?? 1);
  const work = scenario.sandbox.kind === 'script' ? scriptWindow : serverWindow;
  const open = (key) => work(dir, scenario, { scale, key });
  return guard(dir, opts, async () => (runs === 1 ? writeFindings(dir, await open(scale)) : repeat(dir, open, { scale, runs })));
}
