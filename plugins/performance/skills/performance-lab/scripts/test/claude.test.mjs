import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runClaude, EDIT_ARGS, ISOLATION } from '../lib/claude.mjs';
import { startTime } from '../lib/pids.mjs';
import { tmp } from './helpers.mjs';
import './revision-helpers.mjs';

test('edit line uses the confirmed flags, JSON values as single arguments and no allow rule', () => {
  assert.deepEqual(ISOLATION, ['--setting-sources', 'user', '--settings', '{"disableAllHooks":true}', '--strict-mcp-config',
    '--mcp-config', '{"mcpServers":{}}']);
  assert.deepEqual(EDIT_ARGS.slice(0, 12), ['-p', '--output-format', 'stream-json', '--verbose', '--tools', 'Read', 'Edit', 'Write',
    'Grep', 'Glob', '--permission-mode', 'acceptEdits']);
  assert.ok(!EDIT_ARGS.includes('--allowedTools'));
  assert.deepEqual(EDIT_ARGS.slice(12), ISOLATION);
});

test('runClaude streams lines, reports the pid at spawn and feeds stdin', async () => {
  const dir = tmp();
  writeFileSync(join(dir, 'a.js'), '1\n');
  const lines = [];
  const pids = [];
  const r = await runClaude(EDIT_ARGS, { cwd: dir, input: 'EDIT: a.js', deadline: 10e3, onLine: (l) => lines.push(l), onSpawn: (p) => pids.push(p) });
  assert.deepEqual([r.code, r.timedOut, pids.length], [0, false, 1]);
  assert.equal(lines.join('\n') + '\n', r.out);
  assert.equal(JSON.parse(lines[0]).subtype, 'init');
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf8'), '1\n// perf trial\n');
});

test('runClaude stops a CLI past its deadline or on abort and waits for it to exit', async () => {
  let pid;
  const r = await runClaude(EDIT_ARGS, { cwd: tmp(), input: 'HANG', deadline: 300, onSpawn: (p) => { pid = p; } });
  assert.deepEqual([r.timedOut, r.aborted, startTime(pid)], [true, false, null]);
  const ac = new AbortController();
  const pending = runClaude(EDIT_ARGS, { cwd: tmp(), input: 'HANG', deadline: 10e3, signal: ac.signal, onSpawn: (p) => { pid = p; } });
  setTimeout(() => ac.abort(), 200);
  const a = await pending;
  assert.deepEqual([a.timedOut, a.aborted, startTime(pid)], [false, true, null]);
  const pre = await runClaude(EDIT_ARGS, { cwd: tmp(), input: 'x', signal: AbortSignal.abort() });
  assert.equal(pre.aborted, true);
});

test('a failing CLI reports its exit code and stderr', async () => {
  const r = await runClaude(EDIT_ARGS, { cwd: tmp(), input: 'FAIL' });
  assert.deepEqual([r.code, r.err.trim()], [1, 'boom']);
});
