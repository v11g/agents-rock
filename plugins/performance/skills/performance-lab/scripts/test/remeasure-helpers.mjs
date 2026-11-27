import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from '../lib/lab.mjs';
import { measureRun } from './measure-helpers.mjs';

export const RESPONSES = [{ name: 'list', status: 200, body: [{ id: 1 }] }];
export const CHECK = ['--check /workload\\.json$', 0, JSON.stringify({ responses: RESPONSES })];
const SEEDED = ['--seed /loader-seed\\.json$', 0, '{"created":2,"failed":0}'];

// A profiled parent run with two recorded seed steps at 1x, and a source tree to re-measure: responses first.
export function parentRun(responses = []) {
  const r = measureRun([...responses, CHECK, SEEDED]);
  writeInside(r.dir, 'seeds/0.json', { requests: [{ method: 'POST', path: '/items' }], repeat: 2 });
  writeInside(r.dir, 'scales/1.json', { scale: 1, items: 2, seedSeconds: 1,
    steps: [{ kind: 'cmd', argv: ['node', 'seed.js', '5'] }, { kind: 'api', file: 'seeds/0.json' }] });
  const source = join(r.root, 'revision');
  mkdirSync(source);
  writeFileSync(join(source, 'server.js'), 'require("http").createServer().listen(3000);\n');
  return { ...r, source };
}

export const childDir = (parentDir, id) => join(parentDir, '..', id);
export const until = async (ok) => {
  for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
};
