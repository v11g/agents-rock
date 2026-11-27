import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { git, gitState } from '../lib/git.mjs';
import { setup } from './helpers.mjs';

const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

function repo(root) {
  mkdirSync(root, { recursive: true });
  sh(root, 'init', '-q');
  writeFileSync(join(root, 'a.txt'), 'a\n');
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'one');
  return root;
}

// Hooks and a clean/smudge filter that each touch a marker file in marks.
function trap(top, marks) {
  writeFileSync(join(top, '.gitattributes'), '*.txt filter=m\n');
  sh(top, 'add', '-A');
  sh(top, 'commit', '-q', '-m', 'attrs');
  mkdirSync(marks);
  for (const h of ['post-checkout', 'pre-commit']) {
    writeFileSync(join(top, '.git', 'hooks', h), `#!/bin/sh\ntouch ${marks}/${h}\n`, { mode: 0o755 });
  }
  sh(top, 'config', 'filter.m.clean', `sh -c 'touch ${marks}/clean; cat'`);
  sh(top, 'config', 'filter.m.smudge', `sh -c 'touch ${marks}/smudge; cat'`);
  return marks;
}

test('gitState reports head, dirty, root and rel', () => {
  const { root } = setup();
  const top = repo(join(root, 'mono'));
  mkdirSync(join(top, 'pkg'));
  assert.deepEqual(gitState(top), { head: sh(top, 'rev-parse', 'HEAD').stdout.trim(), dirty: false, root: top, rel: '' });
  writeFileSync(join(top, 'new.txt'), 'x');
  assert.equal(gitState(join(top, 'pkg')).dirty, true);
  assert.equal(gitState(join(top, 'pkg')).rel, 'pkg');
});

test('gitState is null for a plain folder and for a repo with no commit', () => {
  const { project } = setup();
  assert.equal(gitState(project), null);
  sh(project, 'init', '-q');
  assert.equal(gitState(project), null);
});

test('trial git runs no hook or filter', async () => {
  const { root } = setup();
  const top = repo(join(root, 'r'));
  const marks = trap(top, join(root, 'marks'));
  const wt = join(root, 'wt');
  const add = await git(['worktree', 'add', '-b', 'perf/x', wt], top);
  assert.equal(add.code, 0, add.err);
  writeFileSync(join(wt, 'b.txt'), 'b\n'); // matches *.txt, so the clean filter would fire
  await git(['add', '-A'], wt);
  const c = await git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '--no-verify', '-m', 'two'], wt);
  assert.equal(c.code, 0, c.err);
  assert.equal(existsSync(join(wt, 'b.txt')), true);
  assert.deepEqual(['post-checkout', 'pre-commit', 'clean', 'smudge'].filter((m) => existsSync(join(marks, m))), []);
});

test('gitState is null when git is missing', () => {
  const { project } = setup();
  const saved = process.env.PATH;
  process.env.PATH = '';
  try {
    assert.equal(gitState(project), null);
  } finally {
    process.env.PATH = saved;
  }
});
