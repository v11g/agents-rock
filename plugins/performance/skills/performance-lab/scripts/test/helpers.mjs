import { existsSync, mkdtempSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { labDir } from '../lib/lab.mjs';

const LAB = join(dirname(fileURLToPath(import.meta.url)), '..', 'lab.mjs');

export const tmp = () => realpathSync(mkdtempSync(join(tmpdir(), 'perf-')));
export const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

export function setup(name = 'proj') {
  const root = tmp();
  const project = join(root, name);
  mkdirSync(project);
  process.env.PERFORMANCE_LAB_HOME = join(root, 'home');
  return { root, project, lab: labDir(project) };
}

export function cli(...args) {
  const r = spawnSync(process.execPath, [LAB, ...args], { encoding: 'utf8', env: process.env });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

// Fake docker CLI (the PERFORMANCE_LAB_DOCKER seam): logs argv, cwd and env; answers [regex, code, stdout, hook?] by joined argv.
// hook: async JS body run with (args, note) before answering; note(obj) appends obj to the log.
export function fakeDocker(dir, responses = []) {
  const script = join(dir, 'fake-docker.mjs');
  const log = join(dir, 'docker.log');
  writeFileSync(script, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, cwd: process.cwd(), env: process.env }) + '\\n');
const hit = ${JSON.stringify(responses)}.find(([re]) => new RegExp(re).test(args.join(' '))) ?? [];
const note = (o) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(o) + '\\n');
if (hit[3]) await new (Object.getPrototypeOf(async () => {}).constructor)('args', 'note', hit[3])(args, note);
process.stdout.write(hit[2] ?? '');
process.exit(hit[1] ?? 0);
`, { mode: 0o755 });
  process.env.PERFORMANCE_LAB_DOCKER = script;
  return () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
}
