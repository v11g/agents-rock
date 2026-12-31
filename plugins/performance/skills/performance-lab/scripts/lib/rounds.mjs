// Timed windows in interleaved rounds inside one child sandbox; each window recreates the app from its role's image.
import { openRun } from './lab.mjs';
import { withDocker } from './docker.mjs';
import { timedWindow } from './timing.mjs';
import { schedule } from './stats/schedule.mjs';
import { REF_OVERRIDE } from './ref-image.mjs';

async function timed(dir, scenario, x) {
  const override = x.role === 'candidate' ? undefined : REF_OVERRIDE;
  const w = await timedWindow(dir, scenario, { override });
  return { ...x, w };
}

async function measure(child, scenario, windows) {
  const out = [];
  for (const x of windows) {
    child.opts.log?.(`window ${out.length + 1} of ${windows.length}`);
    out.push(await timed(child.dir, scenario, x));
  }
  return out;
}

// `rounds` counted rounds starting at `from`; from 0 means a warm-up round 0 first, then rounds 1..rounds.
export function runRounds(child, { rounds, seed, from = 0 }) {
  const { scenario } = openRun(child.dir);
  const { roles, windows } = schedule(from ? from + rounds - 1 : rounds, seed);
  const todo = windows.filter((x) => x.round >= from).map(({ round, letter }) => ({ round, letter, role: roles[letter] }));
  const { signal, onSpawn } = child.opts;
  return withDocker({ signal, onSpawn }, () => measure(child, scenario, todo));
}
