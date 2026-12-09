import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';

export const PENDING = 'seeds-pending.json';
export const pendingSteps = (dir) => (existsSync(join(dir, PENDING)) ? readJson(join(dir, PENDING)) : []);
export const addStep = (dir, step) => writeInside(dir, PENDING, [...pendingSteps(dir), step]);

// The recorded seed steps of every scale up to and including scale, in order: what a trial replays.
export function seedSteps(runDir, scale) {
  const { run, lab } = openRun(runDir);
  const dir = join(lab, 'runs', run.id);
  return [1, 10, 100].filter((n) => n <= scale && existsSync(join(dir, `scales/${n}.json`)))
    .flatMap((n) => readJson(join(dir, `scales/${n}.json`)).steps ?? []);
}
