import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { newRun } from '../lib/lab.mjs';
import { buildBase, buildPerf } from '../lib/build.mjs';
import { PINNED_SYNTAX } from '../lib/dockerfile.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { setup, fakeDocker, readJson } from './helpers.mjs';

const ASSET = (f) => fileURLToPath(new URL(`../../assets/docker/${f}`, import.meta.url));
const DIGEST = 'node@sha256:' + 'c'.repeat(64);
const IMAGE_ID = 'sha256:' + 'd'.repeat(64);
const info = (config) => JSON.stringify([{ Id: 'sha256:' + 'd'.repeat(64), RepoDigests: [DIGEST], Config: config }]);
const INSPECT = ['image inspect', 0, info({ OnBuild: null, User: 'node', WorkingDir: '/srv/app', Env: ['PATH=/bin'] })];
const node = { runtime: 'node', kind: 'script', command: ['node', 'a.js'], env: {}, services: [], dockerfile: 'Dockerfile' };
const generic = { ...node, dockerfile: undefined };

function runWith(dockerfile, responses = [INSPECT]) {
  const { root, project, lab } = setup();
  const { dir } = newRun(lab, { project });
  mkdirSync(join(dir, 'src'));
  if (dockerfile) writeFileSync(join(dir, 'src', 'Dockerfile'), dockerfile);
  return { dir, log: fakeDocker(root, responses), run: readJson(join(dir, 'run.json')) };
}
const builds = (log) => log().filter((c) => c.args[0] === 'build').map((c) => ({ ...c, line: c.args.join(' ') }));

test('build argv uses the copied generic Dockerfile when the project has none', async () => {
  const { dir, log, run } = runWith(null);
  const tag = await buildBase(dir, generic);
  const [b] = builds(log);
  assert.equal(tag, `perf-${run.projectHash}-${run.id}-base`);
  assert.deepEqual(b.args.slice(0, 5), ['build', '-t', tag, '-f', join(dir, 'generic.Dockerfile')]);
  assert.deepEqual([b.args.at(-1), b.cwd], ['src', dir]);
  assert.equal(readFileSync(join(dir, 'generic.Dockerfile'), 'utf8'), readFileSync(ASSET('node.Dockerfile'), 'utf8'));
  assert.ok(existsSync(join(dir, 'generic.Dockerfile.dockerignore')));
  assert.ok(!b.args.includes('--network=none'));
  assert.ok(b.line.includes(`--label performance-lab.run=${run.id}`));
  assert.deepEqual(readJson(join(dir, 'run.json')).images, [IMAGE_ID]);
  assert.deepEqual(log().at(-1).args, ['image', 'inspect', tag]);
});

test('the generic python build gets its helper scripts as a named context', async () => {
  const { dir, log } = runWith(null);
  await buildBase(dir, { ...generic, runtime: 'python' });
  assert.ok(builds(log)[0].line.includes(`--build-context helpers=${ASSET('')}`));
  assert.equal(readFileSync(join(dir, 'generic.Dockerfile'), 'utf8'), readFileSync(ASSET('python.Dockerfile'), 'utf8'));
});

test('a project Dockerfile is built with --network=none by default', async () => {
  const { dir, log } = runWith('FROM node:22\nRUN npm ci\n');
  await buildBase(dir, { ...node, buildArgs: { SOURCEMAPS: 'on' } });
  const calls = log();
  assert.deepEqual(calls.slice(0, 2).map((c) => c.args.slice(0, 2)), [['pull', 'node:22'], ['image', 'inspect']]);
  const [b] = builds(log);
  assert.ok(b.args.includes('--network=none'));
  assert.deepEqual(b.args.slice(3, 5), ['-f', 'src/Dockerfile']);
  assert.ok(b.line.includes('--build-arg SOURCEMAPS=on'));
  assert.deepEqual(readJson(join(dir, 'run.json')).build, { dockerfile: 'Dockerfile', network: 'none', buildArgsApplied: true });
});

test('staged FROM lines are pinned to the inspected digest', async () => {
  const { dir } = runWith('# syntax=docker/dockerfile:1\nFROM node:22 AS deps\nFROM deps\n');
  await buildBase(dir, node);
  const staged = readFileSync(join(dir, 'src', 'Dockerfile'), 'utf8');
  assert.equal(staged, `${PINNED_SYNTAX}\nFROM ${DIGEST} AS deps\nFROM deps\n`);
});

test('a local-only base without a registry digest keeps its local reference', async () => {
  // Real Docker (overlay2 store): FROM sha256:<id> is read as a repository and the build fails pulling it.
  const local = ['image inspect', 0, JSON.stringify([{ Id: 'sha256:' + 'e'.repeat(64), RepoDigests: [], Config: {} }])];
  const { dir } = runWith('FROM my-local-base:dev\n', [local]);
  await buildBase(dir, node);
  assert.equal(readFileSync(join(dir, 'src', 'Dockerfile'), 'utf8'), `${PINNED_SYNTAX}\nFROM my-local-base:dev\n`);
});

test('a base image with ONBUILD is refused', async () => {
  const { dir, log } = runWith('FROM node:22\n', [['image inspect', 0, info({ OnBuild: ['RUN curl x'] })]]);
  await assert.rejects(buildBase(dir, node), /ONBUILD/);
  assert.deepEqual(builds(log), []);
});

test('a custom # syntax frontend or BUILDKIT_SYNTAX is refused before any docker call', async () => {
  const { dir, log } = runWith('# syntax=evil/frontend\nFROM node:22\n');
  await assert.rejects(buildBase(dir, node), /syntax/);
  writeFileSync(join(dir, 'src', 'Dockerfile'), 'FROM node:22\n');
  await assert.rejects(buildBase(dir, { ...node, buildArgs: { BUILDKIT_SYNTAX: 'evil' } }), /BUILDKIT_SYNTAX/);
  assert.deepEqual(log(), []);
});

test('an unresolved FROM variable stops before any docker call', async () => {
  const { dir, log } = runWith('FROM node:${V}\n');
  await assert.rejects(buildBase(dir, node), /unresolved/);
  assert.deepEqual(log(), []);
});

test('a failing offline project build falls back to the generic Dockerfile', async () => {
  const { dir, log } = runWith('FROM node:22\n', [INSPECT, ['-f src/Dockerfile', 1, 'npm ERR! network\n']]);
  const tag = await buildBase(dir, node);
  const [first, second] = builds(log);
  assert.ok(first.args.includes('--network=none'));
  assert.equal(second.args[4], join(dir, 'generic.Dockerfile'));
  const rec = readJson(join(dir, 'run.json'));
  assert.deepEqual([rec.build.dockerfile, rec.build.buildArgsApplied], ['generic', false]);
  assert.match(rec.build.fallback, /without network/);
  assert.deepEqual([rec.images, tag], [[IMAGE_ID], `perf-${readJson(join(dir, 'run.json')).projectHash}-${rec.id}-base`]);
});

test('--allow-build-network is recorded', async () => {
  const { dir, log } = runWith('FROM node:22\n');
  await buildBase(dir, node, { allowBuildNetwork: true });
  assert.ok(!builds(log)[0].args.includes('--network=none'));
  const rec = readJson(join(dir, 'run.json'));
  assert.equal(rec.allowBuildNetwork, true);
  assert.equal(rec.build.network, 'allowed');
});

test('a failing build with network allowed stops instead of falling back', async () => {
  const { dir, log } = runWith('FROM node:22\n', [INSPECT, ['^build', 1, 'boom\n']]);
  await assert.rejects(buildBase(dir, node, { allowBuildNetwork: true }), /boom/);
  assert.equal(builds(log).length, 1);
});

test('perf.Dockerfile declares ARG BASE before the first FROM and runs no command in the final stage', () => {
  const lines = readFileSync(ASSET('perf.Dockerfile'), 'utf8').split('\n').filter((l) => l.trim() && !l.startsWith('#'));
  assert.equal(lines[0], 'ARG BASE');
  const last = lines.slice(lines.findLastIndex((l) => l.startsWith('FROM')));
  assert.equal(last[0], 'FROM ${BASE}');
  assert.ok(last.every((l) => !/^RUN\b/.test(l)));
  assert.ok(last.includes('COPY perf-lib/ /perf-lib/'));
  // COPY of /perf itself would recreate it as 755; copying its parent keeps 777 for non-root apps.
  assert.ok(last.includes('COPY --from=prep /out/ /'));
});

test('perf.Dockerfile restores the original user and workdir', async () => {
  const { dir, log, run } = runWith(null);
  const image = await buildPerf(dir, 'base-tag');
  assert.match(readFileSync(join(dir, 'perf.Dockerfile'), 'utf8'), /COPY perf-lib\/ \/perf-lib\/\nUSER node\nWORKDIR \/srv\/app\n$/);
  const [b] = builds(log);
  const tag = `perf-${run.projectHash}-${run.id}-app`;
  assert.deepEqual(b.args.slice(0, 7), ['build', '-t', tag, '-f', 'perf.Dockerfile', '--build-arg', 'BASE=base-tag']);
  assert.deepEqual([b.args.at(-1), b.cwd], ['.', dir]);
  assert.deepEqual(image, { name: tag, user: 'node', workdir: '/srv/app', env: ['PATH=/bin'], arch: undefined });
  assert.ok(existsSync(join(dir, 'perf-lib')));
});

test('an image without WORKDIR builds', async () => {
  const { dir } = runWith(null, [['image inspect', 0, info({ User: '', WorkingDir: '', Env: null })]]);
  const image = await buildPerf(dir, 'base-tag');
  const text = readFileSync(join(dir, 'perf.Dockerfile'), 'utf8');
  assert.match(text, /USER root\n$/);
  assert.doesNotMatch(text, /^WORKDIR/m);
  assert.deepEqual([image.user, image.workdir, image.env], ['root', '', []]);
});

test('generic Dockerfiles fetch without lifecycle scripts and build without network', () => {
  const nodeFile = readFileSync(ASSET('node.Dockerfile'), 'utf8');
  const pyFile = readFileSync(ASSET('python.Dockerfile'), 'utf8');
  for (const t of [nodeFile, pyFile]) assert.equal(t.split('\n')[0], PINNED_SYNTAX);
  assert.match(nodeFile, /RUN npm ci --ignore-scripts\n/);
  assert.match(nodeFile, /RUN --network=none npm rebuild && npm run build --if-present/);
  assert.equal(pyFile.match(/RUN --network=none/g).length, 2);
  assert.ok(pyFile.match(/pip download[^\n]*/g).every((l) => l.includes('--only-binary=:all:')));
  assert.match(pyFile, /py_deps\.py --check/);
  assert.match(pyFile, /RUN --network=none [^]*py_build_reqs\.py/);
});

test('a project build past its deadline is cancelled and no generic fallback starts', async () => {
  const hang = "process.on('SIGINT', () => setTimeout(() => { note({ exited: true }); process.exit(130); }, 200)); await new Promise(() => setTimeout(() => {}, 60000));";
  const { dir, log } = runWith('FROM node:22\n', [INSPECT, ['-f src/Dockerfile', 0, '', hang]]);
  const saved = { ...DEADLINES };
  Object.assign(DEADLINES, { build: 300, grace: 5000 });
  await assert.rejects(buildBase(dir, node), /deadline/).finally(() => Object.assign(DEADLINES, saved));
  const entries = log().map((c) => (c.exited ? 'EXITED' : c.args[0]));
  assert.deepEqual(entries.slice(-2), ['build', 'EXITED']);
  assert.equal(readJson(join(dir, 'run.json')).images, undefined);
});

test('a fallback to the generic Node build refuses a git dependency before building', async () => {
  const { dir, log } = runWith('FROM node:22\n', [['^build .*src/Dockerfile', 1, ''], INSPECT]);
  writeFileSync(join(dir, 'src', 'package.json'), JSON.stringify({ dependencies: { dep: 'github:u/r' } }));
  await assert.rejects(buildBase(dir, node), /package\.json: "dep": "github:u\/r" is not a registry version/);
  assert.equal(builds(log).length, 1);
});

test('a second image builds from its own source folder under its own tags', async () => {
  const { dir, log, run } = runWith(null);
  mkdirSync(join(dir, 'src-ref'));
  writeFileSync(join(dir, 'src-ref', 'Dockerfile'), 'FROM node:22\n');
  const opts = { src: 'src-ref', prefix: 'ref-' };
  const tag = await buildBase(dir, node, opts);
  assert.equal(tag, `perf-${run.projectHash}-${run.id}-ref-base`);
  const [b] = builds(log);
  assert.deepEqual([b.args[4], b.args.at(-1)], ['src-ref/Dockerfile', 'src-ref']);
  assert.equal((await buildPerf(dir, tag, opts)).name, `perf-${run.projectHash}-${run.id}-ref-app`);
  await buildBase(dir, generic, opts);
  assert.equal(builds(log).at(-1).args.at(-1), 'src-ref');
});
