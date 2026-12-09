import { spawn } from 'node:child_process';
import { spawnSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { reducedEnv } from './docker.mjs';
import { labRoot } from './paths.mjs';

const cfg = (...kv) => kv.flatMap((x) => ['-c', x]);

// Names of the filter.<name>.* drivers the repo or the user configured.
function filterNames(cwd) {
  const r = spawnSync('git', ['config', '--get-regexp', '^filter\\.'], { cwd, env: reducedEnv(), encoding: 'utf8' });
  const keys = (r.stdout ?? '').split('\n').filter(Boolean).map((l) => l.split(' ')[0]);
  return [...new Set(keys.map((k) => k.slice('filter.'.length, k.lastIndexOf('.'))))];
}

// Config that stops git from running project code: hooks, fsmonitor, external diff, filters.
function safeArgs(cwd) {
  const hooks = join(labRoot(), 'no-hooks');
  mkdirSync(hooks, { recursive: true });
  const filters = filterNames(cwd).flatMap((n) => cfg(`filter.${n}.clean=cat`, `filter.${n}.smudge=cat`,
    `filter.${n}.process=`, `filter.${n}.required=false`));
  return [...cfg(`core.hooksPath=${hooks}`, 'core.fsmonitor=false', 'commit.gpgsign=false', 'diff.external=', 'core.pager=cat'), ...filters];
}

// No shell, reduced env, never project code. Commits need --no-verify and diffs --no-ext-diff --no-textconv from the caller.
export function git(args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...safeArgs(cwd), ...args], { cwd, env: reducedEnv() });
    const s = { code: null, out: '', err: '' };
    child.stdout.on('data', (d) => { s.out += d; });
    child.stderr.on('data', (d) => { s.err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ ...s, code }));
  });
}

const sync = (args, cwd) => spawnSync('git', [...safeArgs(cwd), ...args], { cwd, env: reducedEnv(), encoding: 'utf8' });

// null: not a repo, or no commit yet.
export function gitState(project) {
  const head = sync(['rev-parse', 'HEAD'], project);
  if (head.status !== 0) return null;
  const root = realpathSync(sync(['rev-parse', '--show-toplevel'], project).stdout.trim());
  const dirty = sync(['status', '--porcelain'], project).stdout.trim() !== '';
  return { head: head.stdout.trim(), dirty, root, rel: relative(root, realpathSync(project)) };
}
