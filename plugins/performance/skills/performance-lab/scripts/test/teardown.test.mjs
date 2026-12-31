import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { down, guard } from '../lib/teardown.mjs';
import { docker } from '../lib/docker.mjs';
import { recordFiles } from '../lib/inspect.mjs';
import { writeCompose } from '../lib/compose.mjs';
import { cli, fakeDocker, readJson } from './helpers.mjs';
import { upRun, at, printed } from './up-helpers.mjs';

const COMPOSE = { name: 'perf-x', services: { db: { image: 'postgres:16' } } };

function withSandbox() {
  const r = upRun([[' logs ', 0, 'app log line\n']]);
  const run = readJson(join(r.dir, 'run.json'));
  writeFileSync(join(r.dir, 'run.json'), JSON.stringify({ ...run, images: ['perf-x-base', 'perf-x-app'] }));
  writeCompose(r.dir, COMPOSE);
  return r;
}

test('failure after up removes the sandbox', async () => {
  const { dir, lines } = withSandbox();
  await assert.rejects(guard(dir, {}, async () => { throw new Error('seed failed'); }), /seed failed/);
  const l = lines();
  assert.ok(at(l, /logs --no-color --tail 30 app$/) < at(l, /down -v --remove-orphans$/));
  assert.match(printed(), /last app log lines:\napp log line/);
  assert.ok(readJson(join(dir, 'run.json')).endedAt);
});

test('--keep leaves it', async () => {
  const { dir, lines } = withSandbox();
  await assert.rejects(guard(dir, { keep: true }, async () => { throw new Error('x'); }));
  assert.equal(at(lines(), /down|image rm/), -1);
  assert.equal(readJson(join(dir, 'run.json')).endedAt, undefined);
  assert.equal(await guard(dir, {}, async () => 7), 7);
});

test("down removes the run's built images but not service images", async () => {
  const { dir, lines } = withSandbox();
  await down(dir);
  const l = lines();
  assert.deepEqual(l.filter((x) => x.startsWith('image rm')), ['image rm perf-x-app perf-x-base']);
  assert.ok(at(l, /down -v --remove-orphans$/) < at(l, /^image rm/));
  assert.ok(!l.some((x) => /postgres|node:22|busybox/.test(x)));
});

test('down reports what it could not remove and still ends the run', async () => {
  const { dir } = withSandbox();
  fakeDocker(join(dir, '..', '..', '..', '..', 'fake'), [['^image rm', 1, 'conflict: image is in use\n']]);
  const r = await down(dir);
  assert.deepEqual([r.down, r.leftovers], [false, ['image rm perf-x-app perf-x-base: conflict: image is in use']]);
  assert.ok(readJson(join(dir, 'run.json')).endedAt);
  const c = cli('down', dir);
  assert.equal(c.status, 1);
  assert.match(c.err, /could not remove[^]*conflict: image is in use/);
});

test('no docker call goes through a shell', async () => {
  const { root, log } = upRun();
  const marker = join(root, 'pwned');
  await docker(['echo', `$(touch ${marker})`, 'a b;c', '`id`']);
  assert.deepEqual(log().at(-1).args, ['echo', `$(touch ${marker})`, 'a b;c', '`id`']);
  assert.equal(existsSync(marker), false);
  const lib = new URL('../lib/', import.meta.url).pathname;
  const sources = readdirSync(lib, { recursive: true }).filter((f) => /\.\w+$/.test(f)).map((f) => readFileSync(join(lib, f), 'utf8')).join('\n');
  assert.doesNotMatch(sources, /shell:/);
  const imports = sources.match(/import \{[^}]*\} from 'node:child_process'/g);
  assert.ok(imports.every((i) => /^import \{ (spawn|spawnSync) \}/.test(i)), imports.join('|'));
});

test('packaged python projects get their dist files from pkg_files.py in an isolated interpreter', async () => {
  const pkg = { ownPackages: ['shop'], packageRoots: ['shop/__init__.py', 'shop/cart.py'] };
  const { dir, log } = upRun([['pkg_files', 0, JSON.stringify(pkg) + '\n']]);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'pyproject.toml'), '[build-system]\nrequires = ["setuptools"]\n\n[project]\nname = "shop-app"\n');
  const sandbox = { runtime: 'python', runtimeBin: '/opt/venv/bin/python' };
  await recordFiles(dir, { image: { name: 'img', workdir: '' }, sandbox: { ...sandbox, appDir: '/srv' }, staged: ['src/shop/cart.py'] });
  const calls = log().filter((c) => c.args?.[0] === 'run').map((c) => c.args.slice(c.args.indexOf('img')));
  assert.deepEqual(calls, [['img', '-I', '/perf-lib/list-files.py', '/srv'], ['img', '-I', '/perf-lib/pkg_files.py', 'shop-app']]);
  const s = readJson(join(dir, 'scenario.json'));
  assert.deepEqual([s.imageRoot, s.ownPackages, s.packageRoots, s.projectFiles], ['/srv', pkg.ownPackages, pkg.packageRoots, ['src/shop/cart.py']]);
});

test('a failing app-log read still runs down and keeps the original error', async () => {
  const { dir, lines } = withSandbox();
  const stderr = process.stderr.write.mock;
  stderr.mockImplementationOnce(() => { throw new Error('EPIPE'); });
  await assert.rejects(guard(dir, {}, async () => { throw new Error('seed failed'); }), /seed failed/);
  assert.ok(at(lines(), /down -v --remove-orphans$/) >= 0);
  assert.ok(readJson(join(dir, 'run.json')).endedAt);
});
