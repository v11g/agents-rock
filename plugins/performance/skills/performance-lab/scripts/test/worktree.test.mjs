import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { newRun } from '../lib/lab.mjs';
import { addWorktree, commitAll, diffOf, removeWorktree } from '../lib/worktree.mjs';
import { setup } from './helpers.mjs';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).stdout.trim();

// A run of a committed project with a second branch and an untracked file of the user's.
function gitRun() {
  const { project, lab } = setup();
  sh(project, 'init', '-q', '-b', 'main');
  writeFileSync(join(project, 'a.txt'), 'a\n');
  sh(project, 'add', '-A');
  sh(project, 'commit', '-q', '-m', 'one');
  sh(project, 'branch', 'other');
  writeFileSync(join(project, 'mine.txt'), 'local work\n');
  const { dir } = newRun(lab, { project });
  return { project, lab, dir, head: sh(project, 'rev-parse', 'HEAD') };
}

// What the project owns: working tree, index, every branch but perf/*.
const snapshot = (p) => ({ status: sh(p, 'status', '--porcelain'), index: sh(p, 'ls-files', '-s'), head: sh(p, 'symbolic-ref', 'HEAD'),
  branches: sh(p, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads').split('\n').filter((l) => !l.startsWith('refs/heads/perf/')),
  mine: readFileSync(join(p, 'mine.txt'), 'utf8') });

const revise = (path) => {
  writeFileSync(join(path, 'a.txt'), 'a2\n');
  writeFileSync(join(path, 'b.txt'), 'b\n');
};

test('worktree is created outside the project on a new branch', async () => {
  const { project, lab, dir, head } = gitRun();
  const path = await addWorktree(dir, { name: '1-x-v1', branch: 'perf/1-x-v1', start: head });
  assert.equal(path, join(lab, 'wt', '1-x-v1'));
  assert.ok(!path.startsWith(project));
  assert.deepEqual([sh(path, 'branch', '--show-current'), sh(path, 'rev-parse', 'HEAD')], ['perf/1-x-v1', head]);
  const base = await addWorktree(dir, { name: 'r-baseline', start: head });
  assert.deepEqual([sh(base, 'branch', '--show-current'), sh(base, 'rev-parse', 'HEAD')], ['', head], 'baseline is detached');
  await assert.rejects(addWorktree(dir, { name: 'o', branch: 'other', start: head }), /branch other already exists/);
  await assert.rejects(addWorktree(dir, { name: '../x', branch: 'perf/y', start: head }), /invalid worktree name/);
  assert.equal(existsSync(join(lab, 'wt', 'o')), false);
});

test('project working tree and other branches are untouched', async () => {
  const { project, dir, head } = gitRun();
  const before = snapshot(project);
  const path = await addWorktree(dir, { name: '1-x-v1', branch: 'perf/1-x-v1', start: head });
  revise(path);
  await commitAll(path, 'v1');
  await removeWorktree(path);
  assert.deepEqual(snapshot(project), before);
});

test('commitAll reports changed files', async () => {
  const { dir, head } = gitRun();
  const path = await addWorktree(dir, { name: '1-x-v1', branch: 'perf/1-x-v1', start: head });
  revise(path);
  const c = await commitAll(path, 'perf: v1');
  assert.match(c.commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(c.files, ['a.txt', 'b.txt']);
  assert.equal(sh(path, 'log', '-1', '--format=%H %an %ae %s'), `${c.commit} performance-lab performance-lab@localhost perf: v1`);
  assert.deepEqual(await commitAll(path, 'again'), { commit: null, files: [] });
  const patch = await diffOf(path, head);
  assert.match(patch, /^-a$/m);
  assert.match(patch, /^\+b$/m);
});

test('removeWorktree keeps the branch', async () => {
  const { project, dir, head } = gitRun();
  const path = await addWorktree(dir, { name: '1-x-v1', branch: 'perf/1-x-v1', start: head });
  revise(path);
  const { commit } = await commitAll(path, 'v1');
  await removeWorktree(path);
  assert.equal(existsSync(path), false);
  assert.equal(sh(project, 'rev-parse', 'perf/1-x-v1'), commit);
  assert.ok(!sh(project, 'worktree', 'list').includes(path));
});

test('commitAll refuses a rewritten .git pointer and the main index and refs stay unchanged', async () => {
  const { project, dir, head } = gitRun();
  const path = await addWorktree(dir, { name: '1-x-v1', branch: 'perf/1-x-v1', start: head });
  revise(path);
  writeFileSync(join(path, '.git'), `gitdir: ${join(project, '.git')}\n`);
  const before = { ...snapshot(project), refs: sh(project, 'show-ref') };
  await assert.rejects(commitAll(path, 'v1'), /refusing to commit/);
  assert.deepEqual({ ...snapshot(project), refs: sh(project, 'show-ref') }, before);
});
