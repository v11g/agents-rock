import { openRun } from './lab.mjs';
import { DEADLINES, compose, docker } from './docker.mjs';
import { freshRaw, writeFindings } from './findings.mjs';

// Scripts profile from start to exit (PERF_WINDOW=all). The container is kept until /perf is copied out,
// whatever the exit; past the deadline it is killed first, then the run fails.
export async function scriptWindow(dir, scenario, scale) {
  const { run } = openRun(dir);
  const name = `perf-${run.projectHash}-${run.id}-script`;
  const raw = freshRaw(dir, scale);
  const t0 = Date.now();
  let r;
  try {
    r = await compose(dir, ['run', '-T', '--no-deps', '--name', name, '-e', 'PERF_WINDOW=all', 'app'], { deadline: DEADLINES.script });
    if (r.timedOut) await docker(['kill', name]);
  } finally {
    await docker(['cp', `${name}:/perf`, raw]);
    await docker(['rm', '-f', name]);
  }
  if (r.timedOut) throw new Error(`the script passed its deadline (${DEADLINES.script / 60e3} min) and was stopped`);
  const script = { exitCode: r.code, seconds: (Date.now() - t0) / 1000 };
  return writeFindings(dir, { scale, raw, endpoints: {}, queries: [], extra: { script } });
}
