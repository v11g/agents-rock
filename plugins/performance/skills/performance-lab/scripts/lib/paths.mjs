import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';

export const labRoot = () => process.env.PERFORMANCE_LAB_HOME || join(homedir(), '.performance-lab');

export const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
export const within = (base, p) => p === base || p.startsWith(base + sep);

// Canonical path that may not exist yet: realpath of the deepest existing part + the rest.
export function canon(p) {
  let head = resolve(p);
  const tail = [];
  while (!lstatSync(head, { throwIfNoEntry: false })) {
    tail.unshift(basename(head));
    head = dirname(head);
  }
  return join(realpathSync(head), ...tail);
}

export function insideDir(base, rel) {
  const target = resolve(base, rel);
  if (!within(resolve(base), target)) throw new Error(`path escapes ${base}: outside the allowed folder`);
  return target;
}

export function writeInside(base, rel, data) {
  const target = insideDir(base, rel);
  if (!within(canon(base), canon(target))) throw new Error(`${rel} resolves outside ${base}`);
  mkdirSync(dirname(target), { recursive: true });
  const raw = typeof data === 'string' || data instanceof Uint8Array;
  // Write then rename: the bridge and trial readers poll these files while jobs write them.
  const part = `${target}.${process.pid}.part`;
  writeFileSync(part, raw ? data : JSON.stringify(data, null, 2) + '\n');
  renameSync(part, target);
}

export function checkRunId(id) {
  if (!/^\d{8}-\d{6}(-\d+)?$/.test(id)) throw new Error(`invalid runId: ${id}`);
  return id;
}

export function checkScale(scale) {
  if (![1, 10, 100].includes(scale)) throw new Error(`invalid scale: ${scale}`);
  return scale;
}
