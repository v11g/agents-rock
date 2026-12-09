import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { newRun } from '../lib/lab.mjs';
import { setup, fakeDocker, readJson } from './helpers.mjs';

export const HOST_ARCH = { x64: 'amd64', arm64: 'arm64' }[process.arch] ?? process.arch;
export const ID_BASE = 'sha256:' + 'a'.repeat(64);
export const ID_APP = 'sha256:' + 'b'.repeat(64);
export const imageJson = (arch = HOST_ARCH, id = ID_BASE) => JSON.stringify([{ Id: id, Architecture: arch,
  Config: { User: 'node', WorkingDir: '/app', Env: [] } }]);
export const BASE = [
  ['context inspect', 0, 'unix:///var/run/docker.sock\n'],
  ['^version', 0, '29.7.2\n'],
  ['image inspect \\S+-app$', 0, imageJson(HOST_ARCH, ID_APP)],
  ['image inspect', 0, imageJson()],
  ['list-files', 0, '["dist/server.js","server.js"]\n'],
  ['/reach.mjs', 0, '{"reached":[]}\n'],
];
export const SANDBOX = { runtime: 'node', kind: 'server', command: ['node', 'server.js'], env: {}, port: 3000,
  readyPath: '/health', services: [{ name: 'db', image: 'postgres:16' }], bootstrap: ['npm', 'run', 'migrate'],
  postgres: { service: 'db', db: 'shop', user: 'app', password: 'pw' } };

// A configured run whose docker is fake: responses first, then BASE.
export function upRun(responses = [], sandbox = SANDBOX) {
  const { root, project, lab } = setup();
  writeFileSync(join(project, 'server.js'), 'require("http").createServer().listen(3000);\n');
  const { dir } = newRun(lab, { project });
  const scenario = readJson(join(dir, 'scenario.json'));
  writeFileSync(join(dir, 'scenario.json'), JSON.stringify({ ...scenario, sandbox }));
  mkdirSync(join(root, 'fake'));
  const log = fakeDocker(join(root, 'fake'), [...responses, ...BASE]);
  const lines = () => log().filter((c) => c.args).map((c) => c.args.join(' '));
  return { dir, root, project, log, lines, run: readJson(join(dir, 'run.json')) };
}

// Failure cleanup prints app logs to stderr; captured here so tests can read them and the output stays clean.
export const stderr = mock.method(process.stderr, 'write', () => true);
export const printed = () => stderr.mock.calls.map((c) => String(c.arguments[0])).join('');

export const at = (lines, re) => lines.findIndex((l) => re.test(l));
