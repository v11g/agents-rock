import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmp } from './helpers.mjs';

const hasPython3 = spawnSync('python3', ['--version']).status === 0;
const DOCKER = fileURLToPath(new URL('../../assets/docker/', import.meta.url));
const pyDeps = (...args) => spawnSync('python3', ['-I', join(DOCKER, 'py_deps.py'), ...args], { encoding: 'utf8' });
const lines = (r) => r.stdout.trim().split('\n');
const PACKAGED = '[build-system]\nrequires = ["hatchling>=1.20"]\nbuild-backend = "hatchling.build"\n'
  + '[project]\nname = "x"\nversion = "1"\ndependencies = ["flask>=3", "requests[socks]"]\n';

test('py_deps reads build requires and static dependencies, refuses dynamic ones', { skip: !hasPython3 }, () => {
  const dir = tmp();
  writeFileSync(join(dir, 'pyproject.toml'), PACKAGED);
  assert.deepEqual(lines(pyDeps('--mode', dir)), ['packaged']);
  assert.deepEqual(lines(pyDeps('--deps', dir)), ['hatchling>=1.20', 'flask>=3', 'requests[socks]']);
  assert.deepEqual(lines(pyDeps('--build', dir)), ['hatchling>=1.20']);
  writeFileSync(join(dir, 'pyproject.toml'), '[project]\nname = "x"\ndynamic = ["dependencies"]\n');
  const dynamic = pyDeps('--deps', dir);
  assert.notEqual(dynamic.status, 0);
  assert.match(dynamic.stderr, /dynamic/);
});

test('py_deps leaves requirements-only projects to their requirements file', { skip: !hasPython3 }, () => {
  const dir = tmp();
  writeFileSync(join(dir, 'pyproject.toml'), '[tool.black]\nline-length = 100\n');
  writeFileSync(join(dir, 'requirements.txt'), 'flask\n');
  assert.deepEqual(lines(pyDeps('--mode', dir)), ['requirements']);
  assert.deepEqual(lines(pyDeps('--deps', dir)), [`-r ${join(dir, 'requirements.txt')}`]);
});

test('py_deps --check rejects a hook-requested VCS or URL requirement', { skip: !hasPython3 }, () => {
  const file = join(tmp(), 'extra.txt');
  for (const line of ['git+https://github.com/a/b.git', 'pkg @ https://example.com/p.whl', '-e .', '--index-url https://x']) {
    writeFileSync(file, `wheel\n${line}\n`);
    const r = pyDeps('--check', file);
    assert.notEqual(r.status, 0, line);
    assert.ok(r.stderr.includes(line), line);
  }
  writeFileSync(file, 'wheel\nsetuptools>=68\n');
  assert.equal(pyDeps('--check', file).status, 0);
});

test('py_build_reqs asks the backend for its wheel build requirements', { skip: !hasPython3 }, () => {
  const dir = tmp();
  writeFileSync(join(dir, 'pyproject.toml'), '[build-system]\nrequires = []\nbuild-backend = "mybackend"\nbackend-path = ["."]\n');
  writeFileSync(join(dir, 'mybackend.py'), 'def get_requires_for_build_wheel(config_settings=None):\n    print("noise")\n    return ["cython>=3"]\n');
  const out = join(dir, 'extra.txt');
  const r = spawnSync('python3', ['-I', join(DOCKER, 'py_build_reqs.py'), out], { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8').trim(), 'cython>=3');
});
