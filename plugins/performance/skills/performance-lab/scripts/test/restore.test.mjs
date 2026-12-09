import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { restore } from '../lib/remeasure.mjs';
import { pidRecord, startTime, stopPid } from '../lib/pids.mjs';
import { DEADLINES } from '../lib/docker.mjs';
import { readJson } from './helpers.mjs';
import { childDir, parentRun, until } from './remeasure-helpers.mjs';

const LIB = new URL('../lib/', import.meta.url).href;
// The bridge: opens a child run and records every docker CLI pid; the test kills it mid-build.
const BRIDGE = `import { appendFileSync, writeFileSync } from 'node:fs';
import { openSource } from '${LIB}remeasure.mjs';
import { pidRecord } from '${LIB}pids.mjs';
const [dir, source, out] = process.argv.slice(2);
await openSource(dir, source, { scale: 1, onRun: (id) => writeFileSync(out + '/run', id),
  onSpawn: (pid) => appendFileSync(out + '/pids', JSON.stringify(pidRecord(pid)) + '\\n') });`;

test('after a bridge kill during a build, restore stops the recorded docker pid, waits, then downs the child run, '
  + 'and no image or container appears afterwards', { timeout: 30e3 }, async () => {
  // The fake build sleeps, then "creates" its image as a file in its cwd (the child run folder).
  const slow = "note({ building: true }); await new Promise((r) => setTimeout(r, 3000)); "
    + "(await import('node:fs')).writeFileSync(process.cwd() + '/created', 'image');";
  const { dir, source, log, root } = parentRun([['^build ', 0, '', slow]]);
  writeFileSync(join(root, 'bridge.mjs'), BRIDGE);
  const bridge = spawn(process.execPath, [join(root, 'bridge.mjs'), dir, source, root], { stdio: 'ignore' });
  await until(() => log().some((c) => c.building));
  bridge.kill('SIGKILL');
  await new Promise((r) => bridge.once('exit', r));
  const pids = readFileSync(join(root, 'pids'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const child = childDir(dir, readFileSync(join(root, 'run'), 'utf8'));
  await restore(child, pids);
  assert.ok(pids.every((p) => startTime(p.pid) === null), 'every recorded docker CLI has exited');
  assert.equal(typeof readJson(join(child, 'run.json')).endedAt, 'string');
  await new Promise((r) => setTimeout(r, 3500));
  assert.equal(existsSync(join(child, 'created')), false, 'the killed build never created its image');
});

test('restore leaves alone a recorded pid now owned by another process', { timeout: 30e3 }, async () => {
  const { dir } = parentRun();
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  const rec = pidRecord(other.pid);
  assert.ok(rec.start);
  await restore(dir, [{ pid: other.pid, start: `${rec.start}0` }]);
  assert.equal(startTime(other.pid), rec.start, 'still running');
  other.kill();
});

test('stopPid gives up when a process outlives the grace plus the exit wait', { timeout: 30e3 }, async (t) => {
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  const saved = { ...DEADLINES };
  t.after(() => Object.assign(DEADLINES, saved));
  Object.assign(DEADLINES, { grace: 50, exit: 200 });
  mock.method(process, 'kill', () => true); // signals are lost: the process never exits
  const started = Date.now();
  await assert.rejects(stopPid(pidRecord(other.pid)), /did not exit/);
  mock.restoreAll();
  assert.ok(Date.now() - started < 2000);
});
