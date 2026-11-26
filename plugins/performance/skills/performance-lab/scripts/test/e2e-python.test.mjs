// Real Docker: Python apps (packaged, src layout, namespace, build backends, venv interpreter, waitress).
// The generic image fetches wheels from PyPI in its fetch stage; project code only runs offline.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readJson } from './helpers.mjs';
import { findings, hasDocker, inSandbox, labRun, ok, topSelf } from './e2e-helpers.mjs';

const skip = !hasDocker && 'set PERF_E2E=1 (needs a Docker daemon)';
const SLOW = { target: 'http://app:8000', seconds: 4, clients: 2, requests: [{ name: 'slow', method: 'GET', path: '/slow', weight: 1 }] };
const SHOP = { runtime: 'python', kind: 'server', command: ['python', '-m', 'shop.server'], env: {}, port: 8000, readyPath: '/health',
  services: [] };
const names = (f) => f.functions.map((r) => r.name);
const SERVER_PY = readFileSync(join(import.meta.dirname, 'fixtures', 'python-server', 'server.py'), 'utf8');
const BACKEND = `"""In-tree backend: setuptools plus one extra build wheel (six) that build_wheel needs."""
from setuptools import build_meta as _orig
from setuptools.build_meta import *  # noqa: F403


def get_requires_for_build_wheel(config_settings=None):
    return [*_orig.get_requires_for_build_wheel(config_settings), 'six']


def build_wheel(*args, **kwargs):
    import six  # noqa: F401 - only importable when the extra wheel was fetched
    return _orig.build_wheel(*args, **kwargs)
`;

// up + one 1x window of a configured run; edit(project) may change the staged project first.
function profiled(t, run, edit = () => {}) {
  const { dir, project } = labRun(t, { workload: SLOW, ...run });
  edit(project);
  ok('up', dir);
  ok('profile', dir, '--scale', '1');
  return { dir, f: findings(dir, 1) };
}

const row = (f, name) => f.functions.find((r) => r.name === name);

test('packaged python module whose build backend (setuptools) is not in the base image builds offline; its slow function appears',
  { skip, timeout: 900e3 }, (t) => {
    const { dir, f } = profiled(t, { fixture: 'py-shop', sandbox: SHOP });
    assert.equal(readJson(join(dir, 'run.json')).build.dockerfile, 'generic');
    assert.deepEqual(readJson(join(dir, 'scenario.json')).ownPackages, ['other', 'shop']);
    assert.equal(row(f, 'shop_slow')?.file, 'src/shop/server.py', JSON.stringify(f.functions));
    assert.equal(row(f, 'other_slow')?.file, 'src/other/work.py');
  });

test("packaged src/ layout with --scope src/shop keeps shop's slow function and drops another package", { skip, timeout: 900e3 }, (t) => {
  const { f } = profiled(t, { fixture: 'py-shop', sandbox: SHOP, scope: 'src/shop' });
  assert.ok(names(f).includes('shop_slow'), JSON.stringify(f.functions));
  assert.ok(!names(f).includes('other_slow'));
  assert.ok(f.functions.every((r) => r.file.startsWith('src/shop/')));
});

test('installed namespace package with --scope src/shop keeps its slow function', { skip, timeout: 900e3 }, (t) => {
  const noInit = (p) => ['shop', 'other'].forEach((pkg) => rmSync(join(p, 'src', pkg, '__init__.py')));
  const { f } = profiled(t, { fixture: 'py-shop', sandbox: SHOP, scope: 'src/shop' }, noInit);
  assert.equal(row(f, 'shop_slow')?.file, 'src/shop/server.py', JSON.stringify(f.functions));
  assert.ok(!names(f).includes('other_slow'));
});

test('a backend that asks for an extra build wheel via get_requires_for_build_wheel builds', { skip, timeout: 900e3 }, (t) => {
  const inTree = (p) => {
    const toml = readFileSync(join(p, 'pyproject.toml'), 'utf8');
    writeFileSync(join(p, 'pyproject.toml'), toml.replace('"setuptools.build_meta"', '"backend"\nbackend-path = ["_build"]'));
    writeFileSync(join(p, '_build', 'backend.py'), BACKEND);
  };
  const { f } = profiled(t, { fixture: 'py-shop', files: { '_build/backend.py': '' }, sandbox: SHOP }, inTree);
  assert.ok(names(f).includes('shop_slow'), JSON.stringify(f.functions));
});

test('a python image whose interpreter exists only at runtimeBin (/opt/venv/bin/python) launches and samples', { skip, timeout: 900e3 }, (t) => {
  const bin = '/opt/venv/bin/python';
  const Dockerfile = `FROM python:3.12-slim\nRUN python -m venv --without-pip --copies /opt/venv && rm /usr/local/bin/python*\n`
    + 'WORKDIR /srv/app\nCOPY server.py .\nUSER nobody\n';
  const sandbox = { ...SHOP, command: [bin, 'server.py'], runtimeBin: bin, dockerfile: 'Dockerfile' };
  const { dir, f } = profiled(t, { files: { Dockerfile, 'server.py': SERVER_PY }, sandbox });
  assert.equal(inSandbox(dir, ['exec', '-T', 'app', 'sh', '-c', 'command -v python python3 || echo none']), 'none');
  assert.equal(topSelf(f), 'do_GET', JSON.stringify(f.functions));
  assert.equal(f.timeKind, 'cpu-sampled');
});

test('python waitress server: the slow handler on a worker thread tops the ranking', { skip, timeout: 900e3 }, (t) => {
  const sandbox = { ...SHOP, command: ['waitress-serve', '--listen=0.0.0.0:8000', '--threads=4', 'app:app'] };
  const { f } = profiled(t, { fixture: 'py-waitress', sandbox });
  assert.equal(topSelf(f), 'slow_handler', JSON.stringify(f.functions));
});
