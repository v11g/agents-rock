import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './helpers.mjs';
import { frameContext } from '../lib/frames.mjs';
import { normalizePy } from '../lib/pyprofile.mjs';

const SAMPLES = readJson(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'python', 'samples.json'));
const SCENARIO = {
  imageRoot: '/app',
  projectFiles: ['main.py', 'src/shop/__init__.py', 'src/shop/cart.py', 'src/acme/shop/tax.py'],
  packageRoots: ['acme/shop/tax.py', 'shop/__init__.py', 'shop/cart.py'],
  ownPackages: ['acme', 'shop'],
};
const files = (scenario) => normalizePy(SAMPLES, { ctx: frameContext(scenario) }).rows.map((r) => r.file).sort();

test('normalizePy keeps the project\'s own installed package and drops third-party ones', () => {
  assert.deepEqual(files(SCENARIO), ['main.py', 'src/acme/shop/tax.py', 'src/shop/cart.py']);
});

test('installed files map back to src/ paths before scope is applied', () => {
  assert.deepEqual(files({ ...SCENARIO, scope: 'src/shop' }), ['src/shop/cart.py']);
  assert.deepEqual(files({ ...SCENARIO, scope: 'src' }), ['src/acme/shop/tax.py', 'src/shop/cart.py']);
});

test('a namespace package without __init__.py maps and a third-party file in the same namespace is dropped', () => {
  const { rows } = normalizePy(SAMPLES, { ctx: frameContext({ ...SCENARIO, imageRoot: '/' }) });
  assert.deepEqual(rows.filter((r) => r.name === 'tax').map((r) => r.file), ['src/acme/shop/tax.py']);
  assert.equal(rows.some((r) => r.name === 'util'), false);
});

test('cpuSeconds is samples times interval', () => {
  const out = normalizePy(SAMPLES, { ctx: frameContext(SCENARIO) });
  assert.equal(out.cpuSeconds, 0.5);
  assert.equal(out.timeKind, 'cpu-sampled');
  assert.equal(out.unmapped, false);
  const cart = out.rows.find((r) => r.name === 'total_price');
  assert.deepEqual([cart.line, cart.self, cart.total], [3, 0.2, 0.3]);
});

test('without WORKDIR, project functions stay while perf-lib and standard-library frames are dropped (Python)', () => {
  const frame = (file) => ({ file, line: 1, name: 'f', self: 1, total: 1 });
  const paths = ['/main.py', '/perf-lib/perf_run.py', '/usr/lib/python3.14/json/__init__.py',
    '/usr/local/lib/python3.14/site-packages/req/api.py', '<frozen runpy>'];
  const samples = { intervalMs: 10, ticks: 5, busyObservations: 5, frames: paths.map(frame) };
  const imageFiles = paths.map((p) => p.slice(1));
  const ctx = frameContext({ imageRoot: '/', projectFiles: ['main.py'], imageFiles });
  assert.deepEqual(normalizePy(samples, { ctx }).rows.map((r) => r.file), ['main.py']);
});
