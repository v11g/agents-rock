import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, insideDir } from './lab.mjs';
import { readJson } from './paths.mjs';

export const numbered = (dir, re) => (existsSync(dir) ? readdirSync(dir) : []).map((f) => re.exec(f)?.[1]).filter(Boolean).map(Number);
export const next = (nums) => Math.max(0, ...nums) + 1;
export const read = (dir, rel) => readJson(insideDir(dir, rel));

export function open(runDir) {
  const { run, lab } = openRun(runDir);
  return { run, lab, dir: join(lab, 'runs', run.id) };
}

export function tdir(runDir, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error(`invalid trial number: ${n}`);
  return join(open(runDir).dir, 'applied', String(n));
}
