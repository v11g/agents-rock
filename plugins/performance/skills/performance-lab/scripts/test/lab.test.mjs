import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { labDir, newRun, record, openRun, writeInside, insideDir, checkRunId, checkScale } from '../lib/lab.mjs';
import { setup, tmp, readJson, cli } from './helpers.mjs';

test('a lab root inside the project is refused, also through a symlink', () => {
  const { project } = setup();
  process.env.PERFORMANCE_LAB_HOME = join(project, '.lab');
  assert.throws(() => newRun(labDir(project), { project }), /inside the project/);
  const link = join(tmp(), 'link');
  symlinkSync(project, link);
  process.env.PERFORMANCE_LAB_HOME = join(link, 'sub');
  assert.throws(() => newRun(labDir(project), { project }), /inside the project/);
  assert.equal(existsSync(join(project, '.lab')), false);
});

test('a runId or scale with ../ is refused', () => {
  const { project, lab } = setup();
  assert.equal(checkRunId('20261125-101010-2'), '20261125-101010-2');
  assert.throws(() => checkRunId('../x'), /runId/);
  assert.equal(checkScale(10), 10);
  assert.throws(() => checkScale('../1'), /scale/);
  assert.throws(() => checkScale(5), /scale/);
  assert.throws(() => newRun(lab, { project, from: '../x' }), /runId/);
});

test('a project directory passed as runDir is refused', () => {
  const { project, lab } = setup();
  assert.throws(() => openRun(project), /not a run/);
  const { id, dir } = newRun(lab, { project });
  assert.equal(openRun(dir).run.id, id);
});

test('writeInside refuses a symlinked output dir pointing into the project', () => {
  const { project } = setup();
  const base = tmp();
  symlinkSync(project, join(base, 'out'));
  assert.throws(() => writeInside(base, 'out/x.json', { a: 1 }), /outside/);
  assert.equal(existsSync(join(project, 'x.json')), false);
  assert.throws(() => insideDir(base, '../x'), /outside/);
  writeInside(base, 'ok/x.json', { a: 1 });
  assert.deepEqual(readJson(join(base, 'ok/x.json')), { a: 1 });
});

test('run.json keeps from', () => {
  const { project, lab } = setup();
  const first = newRun(lab, { project });
  const second = newRun(lab, { project, from: first.id });
  assert.equal(readJson(join(second.dir, 'run.json')).from, first.id);
});

test('a new run is marked labVersion 2, and --from refuses a run made by 0.1', () => {
  const { project, lab } = setup();
  const { id, dir } = newRun(lab, { project });
  const { labVersion, ...old } = readJson(join(dir, 'run.json'));
  assert.equal(labVersion, 2);
  writeInside(dir, 'run.json', old);
  assert.throws(() => newRun(lab, { project, from: id }), { message: 'made by performance-lab 0.1 — start a new run' });
  assert.equal(readdirSync(join(lab, 'runs')).length, 1, 'no run folder is claimed');
});

test('labDir is under PERFORMANCE_LAB_HOME and named <basename>-<8 hex>', () => {
  const { project } = setup();
  assert.ok(labDir(project).startsWith(process.env.PERFORMANCE_LAB_HOME));
  assert.match(basename(labDir(project)), /^proj-[0-9a-f]{8}$/);
});

test('labDir is stable for paths with spaces', () => {
  const { project } = setup('my proj');
  assert.equal(labDir(project), labDir(project));
  assert.match(basename(labDir(project)), /^my proj-[0-9a-f]{8}$/);
});

test('newRun writes run.json and scenario.json with scope', () => {
  const { project, lab } = setup();
  const { id, dir } = newRun(lab, { project, scope: 'src' });
  const run = readJson(join(dir, 'run.json'));
  assert.deepEqual([run.id, run.project], [id, project]);
  assert.match(run.projectHash, /^[0-9a-f]{8}$/);
  assert.ok(run.startedAt);
  assert.deepEqual(readJson(join(dir, 'scenario.json')),
    { scope: 'src', sandbox: null, workload: null, scales: [1, 10, 100] });
  record(dir, { endedAt: '2026-11-25T00:00:00.000Z' });
  assert.deepEqual(readJson(join(dir, 'run.json')), { ...run, endedAt: '2026-11-25T00:00:00.000Z' });
});

test('newRun --from copies sandbox and workload', () => {
  const { project, lab } = setup();
  const base = newRun(lab, { project });
  const old = { scope: null, sandbox: { runtime: 'node' }, workload: { seconds: 5 },
    scales: [1], packageRoots: ['a'], ownPackages: ['b'] };
  writeFileSync(join(base.dir, 'scenario.json'), JSON.stringify(old));
  const next = newRun(lab, { project, from: base.id });
  assert.deepEqual(readJson(join(next.dir, 'scenario.json')), old);
});

test('--from keeps the baseline scope unless --scope overrides it', () => {
  const { project, lab } = setup();
  const base = newRun(lab, { project, scope: 'a' });
  const kept = newRun(lab, { project, from: base.id });
  assert.equal(readJson(join(kept.dir, 'scenario.json')).scope, 'a');
  assert.equal(readJson(join(kept.dir, 'run.json')).scopeOverride, undefined);
  const over = newRun(lab, { project, from: base.id, scope: 'b' });
  assert.equal(readJson(join(over.dir, 'scenario.json')).scope, 'b');
  assert.equal(readJson(join(over.dir, 'run.json')).scopeOverride, 'b');
});

test('two runs in the same second get distinct ids', () => {
  const { project, lab } = setup();
  const ids = [1, 2, 3, 4].map(() => newRun(lab, { project }).id);
  assert.equal(new Set(ids).size, 4);
  ids.forEach((id) => assert.equal(checkRunId(id), id));
});

test('init prints lab, run and runDir', () => {
  const { project, lab } = setup();
  const r = cli('init', project, '--scope', 'src');
  const out = JSON.parse(r.out);
  assert.equal(out.lab, lab);
  assert.equal(readJson(join(out.runDir, 'scenario.json')).scope, 'src');
  assert.equal(openRun(out.runDir).run.id, out.run);
});

test('init records git head and dirty', () => {
  const { project } = setup();
  const sh = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: project });
  sh('init', '-q');
  writeFileSync(join(project, 'a'), 'a');
  sh('add', '-A');
  sh('commit', '-q', '-m', 'one');
  const run = (dir) => readJson(join(dir, 'run.json')).git;
  const first = run(JSON.parse(cli('init', project).out).runDir);
  assert.deepEqual([first.head.length, first.dirty, first.root, first.rel], [40, false, project, '']);
  writeFileSync(join(project, 'b'), 'b');
  assert.equal(run(JSON.parse(cli('init', project).out).runDir).dirty, true);
});

test('init records no git for a plain folder', () => {
  const { project } = setup();
  assert.equal(readJson(join(JSON.parse(cli('init', project).out).runDir, 'run.json')).git, null);
});

test('init records the project path inside a monorepo', () => {
  const { project } = setup();
  const sh = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dirname(project) });
  sh('init', '-q');
  writeFileSync(join(project, 'a'), 'a');
  sh('add', '-A');
  sh('commit', '-q', '-m', 'one');
  const g = readJson(join(JSON.parse(cli('init', project).out).runDir, 'run.json')).git;
  assert.deepEqual([g.root, g.rel], [dirname(project), 'proj']);
});

test('unknown subcommand exits 1', () => {
  const r = cli('bogus');
  assert.equal(r.status, 1);
  assert.match(r.err, /usage/i);
  assert.equal(cli('init').status, 1);
  assert.equal(cli('init', tmp(), '--from', '../x').status, 1);
  mkdirSync(tmp(), { recursive: true });
});

test('writeInside replaces a file whole, so a reader never sees half of it', () => {
  const dir = tmp();
  writeInside(dir, 'a/v1.json', { n: 1 });
  const before = statSync(join(dir, 'a/v1.json')).ino;
  writeInside(dir, 'a/v1.json', { n: 2 });
  assert.notEqual(statSync(join(dir, 'a/v1.json')).ino, before);
  assert.deepEqual(readJson(join(dir, 'a/v1.json')), { n: 2 });
  assert.deepEqual(readdirSync(join(dir, 'a')), ['v1.json']);
});
