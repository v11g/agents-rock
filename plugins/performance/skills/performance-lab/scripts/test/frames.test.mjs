import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers.mjs';
import { classify, frameContext } from '../lib/frames.mjs';

const LIB = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'perf-lib');
const hasPython3 = spawnSync('python3', ['--version']).status === 0;
const kept = (r) => (r.keep ? [r.file, r.built] : 'dropped');

test('classify keeps generated dist output, drops unrelated image files, and marks built-only rows', () => {
  const ctx = frameContext({ imageRoot: '/app', projectFiles: ['src/a.ts', 'package.json'], imageFiles: ['src/a.ts', 'out/server.js'], scope: null });
  assert.deepEqual(kept(classify('/app/src/a.ts', ctx)), ['src/a.ts', false]);
  assert.deepEqual(kept(classify('/app/out/server.js', ctx)), ['out/server.js', true]);
  assert.equal(kept(classify('/app/out/other.js', ctx)), 'dropped');
  assert.equal(kept(classify('/usr/local/lib/x.js', ctx)), 'dropped');
  assert.equal(kept(classify('/app/node_modules/x/index.js', ctx)), 'dropped');
});

test('without WORKDIR, project functions stay while perf-lib and standard-library frames are dropped', () => {
  const imageFiles = ['server.js', 'perf-lib/perf-agent.cjs', 'usr/lib/python3.12/json/__init__.py', 'usr/local/lib/python3.12/site-packages/req/api.py'];
  const ctx = frameContext({ imageRoot: '/', projectFiles: ['server.js'], imageFiles, scope: null });
  assert.deepEqual(kept(classify('/server.js', ctx)), ['server.js', false]);
  for (const p of ['/perf-lib/perf-agent.cjs', '/usr/lib/python3.12/json/__init__.py', '/usr/local/lib/python3.12/site-packages/req/api.py', 'node:internal/fs', '']) {
    assert.equal(kept(classify(p, ctx)), 'dropped', p);
  }
});

test('scope keeps only files under the folder', () => {
  const ctx = frameContext({ imageRoot: '/app', projectFiles: ['src/orders/a.js', 'src/ordersx/b.js'], scope: 'src/orders/' });
  assert.deepEqual(kept(classify('/app/src/orders/a.js', ctx)), ['src/orders/a.js', false]);
  assert.equal(kept(classify('/app/src/ordersx/b.js', ctx)), 'dropped');
});

function tree() {
  const root = tmp();
  const files = ['src/a.js', 'out/b.js', '.hidden.js', 'node_modules/x/i.js', '.git/config', '.venv/lib/x.py', 'lib/site-packages/y.py'];
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), '');
  }
  return root;
}
const EXPECTED = ['.hidden.js', 'out/b.js', 'src/a.js'];

test('list-files.cjs lists image files and skips dependency and hidden folders', () => {
  const r = spawnSync(process.execPath, [join(LIB, 'list-files.cjs'), tree()], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), EXPECTED);
});

test('list-files.py lists the same files', { skip: !hasPython3 }, () => {
  const r = spawnSync('python3', [join(LIB, 'list-files.py'), tree()], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(r.stdout), EXPECTED);
});

test('a --scope naming a single file keeps that file', () => {
  const ctx = frameContext({ imageRoot: '/app', projectFiles: ['src/a.js', 'src/ab.js'], imageFiles: [], scope: './src/a.js' });
  assert.deepEqual(kept(classify('/app/src/a.js', ctx)), ['src/a.js', false]);
  assert.equal(kept(classify('/app/src/ab.js', ctx)), 'dropped');
});
