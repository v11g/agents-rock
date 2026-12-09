import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { git } from './git.mjs';
import { insideDir, openRun, writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const AUTHOR = ['-c', 'user.name=performance-lab', '-c', 'user.email=performance-lab@localhost'];

async function ok(pending, what) {
  const r = await pending;
  if (r.code !== 0) throw new Error(`${what} failed: ${r.err.trim()}`);
  return r.out;
}

// Which repository git in path acts on; recorded at creation, so an edited .git pointer shows.
const where = async (path) => (await ok(git(['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir',
  '--show-toplevel'], path), 'git rev-parse')).trim().split('\n');
// Kept beside the worktree, outside it: nothing inside the worktree can change it.
const recordOf = (path) => readJson(`${resolve(path)}.json`);

// <lab>/wt/<name> on a new branch from start; no branch: detached (the baseline). An existing branch is refused.
export async function addWorktree(runDir, { name, branch, start }) {
  const { run, lab } = openRun(runDir);
  if (!run.git) throw new Error('the project is not a git repository with a commit');
  if (!NAME.test(name) || /^-/.test(start)) throw new Error(`invalid worktree name or start: ${name} ${start}`);
  const path = insideDir(join(lab, 'wt'), name);
  const exists = branch && (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], run.git.root)).code === 0;
  if (exists) throw new Error(`branch ${branch} already exists`);
  mkdirSync(join(lab, 'wt'), { recursive: true });
  await ok(git(['worktree', 'add', ...(branch ? ['-b', branch] : ['--detach']), path, start], run.git.root), 'git worktree add');
  writeInside(join(lab, 'wt'), `${name}.json`, { repo: run.git.root, where: await where(path) });
  return path;
}

// Commits everything in the worktree; refuses when git there would act on another repository or worktree.
export async function commitAll(path, message) {
  if (JSON.stringify(await where(path)) !== JSON.stringify(recordOf(path).where)) {
    throw new Error(`refusing to commit: ${path} no longer points at its own worktree`);
  }
  await ok(git(['add', '-A'], path), 'git add');
  const staged = await ok(git(['diff', '--cached', '--name-only', '-z', '--no-ext-diff', '--no-textconv'], path), 'git diff');
  const files = staged.split('\0').filter(Boolean);
  if (!files.length) return { commit: null, files: [] };
  await ok(git([...AUTHOR, 'commit', '--no-verify', '-q', '-m', message], path), 'git commit');
  return { commit: (await ok(git(['rev-parse', 'HEAD'], path), 'git rev-parse')).trim(), files };
}

export const diffOf = (path, base) => ok(git(['diff', '--no-ext-diff', '--no-textconv', base, 'HEAD'], path), 'git diff');

// The branch stays: it is what the human merges.
export const removeWorktree = (path) => ok(git(['worktree', 'remove', '--force', resolve(path)], recordOf(path).repo), 'git worktree remove');
