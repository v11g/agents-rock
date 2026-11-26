import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { cli, readJson, setup } from './helpers.mjs';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
// Opt-in: CI runners have Docker too, and these take minutes. Run with PERF_E2E=1 npm test.
export const hasDocker = process.env.PERF_E2E === '1' && spawnSync('docker', ['version']).status === 0;

// Runs lab.mjs and expects success; returns its JSON output.
export function ok(...args) {
  const r = cli(...args);
  assert.equal(r.status, 0, `lab.mjs ${args[0]} failed:\n${r.err}`);
  return JSON.parse(r.out);
}

// A configured run of a fixture (or of files given inline); down and tmp removal run after the test, also on failure.
export function labRun(t, { fixture, files = {}, sandbox, workload = null, scope }) {
  const { root, project } = setup();
  if (fixture) cpSync(join(FIXTURES, fixture), project, { recursive: true });
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(project, f)), { recursive: true });
    writeFileSync(join(project, f), text);
  }
  const { runDir } = ok('init', project, ...(scope ? ['--scope', scope] : []));
  writeFileSync(join(runDir, 'sandbox.json'), JSON.stringify(sandbox));
  writeFileSync(join(runDir, 'workload.json'), JSON.stringify(workload ?? { target: 'http://app', seconds: 1, clients: 1,
    requests: [{ name: 'x', method: 'GET', path: '/', weight: 1 }] }));
  ok('config', runDir);
  t.after(() => {
    cli('down', runDir);
    rmSync(root, { recursive: true, force: true });
  });
  return { dir: runDir, project };
}

export const findings = (dir, scale) => readJson(join(dir, 'findings', `${scale}.json`));
// Ranked by total share, callers come first; the slow function is the one with the most CPU of its own.
export const topSelf = (f) => [...f.functions].sort((a, b) => b.selfShare - a.selfShare)[0]?.name;

// docker compose against the run's project, for checks from inside the sandbox.
export function inSandbox(dir, args) {
  const { name } = readJson(join(dir, 'compose.json'));
  const r = spawnSync('docker', ['compose', '-f', 'compose.json', '-p', name, '--env-file', 'empty.env', ...args], { cwd: dir, encoding: 'utf8' });
  return r.stdout.trim();
}

// An HTTP listener on every host address: requests it counts came from a build or a container.
export async function listener(t) {
  const hits = [];
  const server = createServer((q, s) => { hits.push(q.url); s.end(); }).listen(0, '0.0.0.0');
  await new Promise((r) => server.once('listening', r));
  t.after(() => server.close());
  const ip = Object.values(networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal)?.address ?? '172.17.0.1';
  return { hits, url: `http://${ip}:${server.address().port}` };
}

export const NODE = { runtime: 'node', kind: 'server', command: ['node', 'server.js'], env: {}, port: 3000, readyPath: '/health',
  services: [], dockerfile: 'Dockerfile' };
export const SERVER_JS = readFileSync(join(FIXTURES, 'node-server', 'server.js'), 'utf8');
