import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitState } from '../lib/git.mjs';
import { record } from '../lib/lab.mjs';
import { tmp } from './helpers.mjs';
import { jobs, rev, trial, trialRun } from './revision-helpers.mjs';

// The fake claude behind a spy that logs each call's cwd.
const SPY = join(tmp(), 'claude.mjs');
const LOG = join(tmp(), 'calls.jsonl');
writeFileSync(SPY, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(LOG)}, JSON.stringify({ cwd: process.cwd() }) + '\\n');
await import(${JSON.stringify(pathToFileURL(process.env.PERF_CLAUDE_BIN).href)});
`, { mode: 0o755 });
process.env.PERF_CLAUDE_BIN = SPY;

test('the edit worker runs in the project folder of a monorepo', { timeout: 120e3 }, async () => {
  const r = trialRun();
  mkdirSync(join(r.project, 'sub'));
  writeFileSync(join(r.project, 'sub', 'server.js'), '1\n');
  r.sh('add', '-A');
  r.sh('commit', '-qm', 'sub');
  record(r.dir, { git: { ...gitState(r.project), rel: 'sub' } });
  const n = trial(r.dir, 'p1', 'Speed it up.\nEDIT: server.js\n');
  await jobs(r.dir).go(n, 1);
  const v = rev(r.dir, n, 1);
  assert.equal(v.steps[1].status, 'done', v.error);
  assert.match(readFileSync(join(v.worktree, 'sub', 'server.js'), 'utf8'), /perf trial/);
  assert.equal(existsSync(join(v.worktree, 'server.js')) &&
    /perf trial/.test(readFileSync(join(v.worktree, 'server.js'), 'utf8')), false, 'nothing edited at the repo root');
  const [call] = readFileSync(LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(call.cwd, join(v.worktree, 'sub'));
});
