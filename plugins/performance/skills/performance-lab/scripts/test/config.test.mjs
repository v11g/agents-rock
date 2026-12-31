import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newRun } from '../lib/lab.mjs';
import { validateSandbox, validateWorkload, applyConfig } from '../lib/config.mjs';
import { setup, readJson, cli } from './helpers.mjs';

const sandbox = { runtime: 'node', kind: 'server', command: ['node', 'a.js'], port: 3000,
  readyPath: '/', env: {}, services: [{ name: 'db', image: 'postgres:16' }] };
const workload = { target: 'http://app:3000', seconds: 10, clients: 2,
  requests: [{ name: 'list', method: 'GET', path: '/items', weight: 1 }] };

function configured() {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  writeFileSync(join(dir, 'sandbox.json'), JSON.stringify(sandbox));
  writeFileSync(join(dir, 'workload.json'), JSON.stringify(workload));
  return dir;
}

test('config stores validated sandbox and workload in scenario.json', () => {
  const dir = configured();
  applyConfig(dir);
  const scenario = readJson(join(dir, 'scenario.json'));
  assert.deepEqual(scenario.sandbox, sandbox);
  assert.deepEqual(scenario.workload, workload);
  assert.deepEqual(scenario.scales, [1, 10, 100]);
});

test('config rejects a server without port', () => {
  const { port, ...noPort } = sandbox;
  assert.throws(() => validateSandbox(noPort), /port/);
  assert.throws(() => validateSandbox({ ...sandbox, readyPath: undefined }), /readyPath/);
  assert.deepEqual(validateSandbox({ ...noPort, kind: 'script' }).kind, 'script');
});

test('config rejects wrong types and unknown values', () => {
  assert.throws(() => validateSandbox({ ...sandbox, runtime: 'ruby' }), /runtime/);
  assert.throws(() => validateSandbox({ ...sandbox, command: [] }), /command/);
  assert.throws(() => validateSandbox(null), /sandbox/);
  assert.throws(() => validateWorkload({ ...workload, seconds: 'x' }), /seconds/);
  assert.throws(() => validateWorkload({ ...workload, clients: Infinity }), /clients/);
  assert.throws(() => validateWorkload({ ...workload, requests: [] }), /requests/);
  assert.throws(() => validateWorkload({ ...workload, requests: [{ name: 'a' }] }), /requests/);
});

test('config rejects optional fields of the wrong type', () => {
  assert.throws(() => validateSandbox({ ...sandbox, buildArgs: [] }), /buildArgs/);
  assert.throws(() => validateSandbox({ ...sandbox, services: [{ name: 'db' }] }), /services/);
  const withBody = { ...workload.requests[0], body: {}, headers: {}, expect: [200] };
  assert.ok(validateWorkload({ ...workload, requests: [withBody] }));
  assert.throws(() => validateWorkload({ ...workload, requests: [{ ...withBody, expect: ['x'] }] }), /requests/);
});

test('config accepts optional resource limits and stores them as scenario.limits', () => {
  assert.ok(validateWorkload(workload));
  for (const limits of [{ maxMemory: -1 }, { maxCpu: 0 }, { maxRead: '1' }, { maxMemroy: 1 }, []]) {
    assert.throws(() => validateWorkload({ ...workload, limits }), /limits/, JSON.stringify(limits));
  }
  const dir = configured();
  const limits = { maxMemory: 1, maxCpu: 0.5, maxRead: 2, maxWrite: 3 };
  writeFileSync(join(dir, 'workload.json'), JSON.stringify({ ...workload, limits }));
  applyConfig(dir);
  assert.deepEqual(readJson(join(dir, 'scenario.json')).limits, limits);
});

test('config subcommand validates and stores', () => {
  const dir = configured();
  assert.equal(cli('config', dir).status, 0);
  assert.deepEqual(readJson(join(dir, 'scenario.json')).sandbox, sandbox);
  writeFileSync(join(dir, 'sandbox.json'), JSON.stringify({ ...sandbox, port: undefined }));
  const bad = cli('config', dir);
  assert.equal(bad.status, 1);
  assert.match(bad.err, /port/);
});

// npm ci --ignore-scripts still runs a git dependency's prepare script (checked on npm 10.9.9, node:22-slim).
function nodeProject(files, extra = {}) {
  const { project, lab } = setup();
  for (const [f, v] of Object.entries(files)) writeFileSync(join(project, f), JSON.stringify(v));
  const { dir } = newRun(lab, { project });
  writeFileSync(join(dir, 'sandbox.json'), JSON.stringify({ ...sandbox, ...extra }));
  writeFileSync(join(dir, 'workload.json'), JSON.stringify(workload));
  return dir;
}

const withDep = (dep) => ({ 'package.json': { dependencies: { ok: '^1.0.0', dep } } });
const quoted = (spec) => (e) => e.message.startsWith(`package.json: "dep": "${spec}" is not a registry version`);
const LOCK = { packages: { '': {}, 'node_modules/dep': { version: '1.0.0', resolved: 'git+ssh://git@github.com/u/r.git#abc' } } };
const REGISTRY = { 'package.json': { dependencies: { a: '^1.0.0', b: 'latest', c: 'npm:@s/c@^2', d: '>=1 <2 || 3' } } };

test('config refuses git, URL and file dependencies for the generic Node build, quoting the dependency', () => {
  for (const spec of ['git+file:///dep', 'github:u/r', 'u/r', 'https://x.test/a.tgz', 'file:../a']) {
    assert.throws(() => applyConfig(nodeProject(withDep(spec))), quoted(spec), spec);
  }
  const locked = nodeProject({ 'package.json': {}, 'package-lock.json': LOCK });
  assert.throws(() => applyConfig(locked), /package-lock\.json: "node_modules\/dep" resolves to "git\+ssh/);
  const shrink = nodeProject({ 'package.json': {}, 'npm-shrinkwrap.json': LOCK });
  assert.throws(() => applyConfig(shrink), /npm-shrinkwrap\.json: "node_modules\/dep" resolves to "git\+ssh/);
});

test('registry dependencies pass, and a project Dockerfile is not held to the generic policy', () => {
  applyConfig(nodeProject(REGISTRY));
  applyConfig(nodeProject(withDep('github:u/r'), { dockerfile: 'Dockerfile' }));
});
