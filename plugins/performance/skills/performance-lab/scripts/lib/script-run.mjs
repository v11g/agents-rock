import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRun } from './lab.mjs';
import { DEADLINES, compose, docker } from './docker.mjs';
import { freshRaw } from './findings.mjs';

// The runner's own timer (perf-agent.cjs / perf_run.py), so container start, copy and removal never count.
// Missing or garbled: null, and the window's script side is invalid.
function scriptSeconds(raw) {
  try {
    const { seconds } = JSON.parse(readFileSync(join(raw, 'perf', 'script-time.json'), 'utf8'));
    return Number.isFinite(seconds) ? seconds : null;
  } catch {
    return null;
  }
}

// Scripts profile from start to exit (mode 'all'), or only time themselves (mode 'time'). The container is kept until /perf is copied out,
// whatever the exit; past the deadline it is killed first, then the run fails.
export async function scriptWindow(dir, scenario, { scale, key, mode = 'all', override }) {
  const { run } = openRun(dir);
  const name = `perf-${run.projectHash}-${run.id}-script`;
  const raw = freshRaw(dir, key);
  let r;
  try {
    r = await compose(dir, ['run', '-T', '--no-deps', '--name', name, '-e', `PERF_WINDOW=${mode}`, 'app'], { deadline: DEADLINES.script, override });
    if (r.timedOut) await docker(['kill', name]);
  } finally {
    await docker(['cp', `${name}:/perf`, raw]);
    await docker(['rm', '-f', name]);
  }
  if (r.timedOut) throw new Error(`the script passed its deadline (${DEADLINES.script / 60e3} min) and was stopped`);
  const script = { exitCode: r.code, seconds: scriptSeconds(raw) };
  return { scale, raw, endpoints: {}, queries: [], extra: { script } };
}
