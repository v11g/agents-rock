import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { restoreRevision } from '../lib/revision.mjs';
import { startTime } from '../lib/pids.mjs';
import { readJson } from './helpers.mjs';
import { until } from './remeasure-helpers.mjs';
import { EDIT, rev, trial, trialRun } from './revision-helpers.mjs';

const LIB = new URL('../lib/', import.meta.url).href;
// The bridge runs one revision job; the test SIGKILLs it, as a crash or a reboot of the bridge would.
const BRIDGE = `import { runRevision } from '${LIB}revision.mjs';
import { makeOnce, makeSlot } from '${LIB}queue.mjs';
const [dir, n] = process.argv.slice(2);
await runRevision({ slot: makeSlot(), once: makeOnce() }, dir, { n: Number(n), k: 1 });`;

async function killed(r, n, when) {
  writeFileSync(join(r.root, 'bridge.mjs'), BRIDGE);
  const bridge = spawn(process.execPath, [join(r.root, 'bridge.mjs'), r.dir, String(n)], { stdio: 'ignore' });
  await until(when);
  bridge.kill('SIGKILL');
  await new Promise((done) => bridge.once('exit', done));
  return rev(r.dir, n, 1);
}

test('pid and child run are recorded before they finish: killed during the edit', { timeout: 120e3 }, async () => {
  const r = trialRun();
  const n = trial(r.dir, 'p1', 'HANG');
  const before = await killed(r, n, () => rev(r.dir, n, 1).pids?.length);
  assert.ok(startTime(before.pids[0].pid), 'the worker outlived the bridge');
  await restoreRevision(r.dir, { n, k: 1 });
  const v = rev(r.dir, n, 1);
  assert.equal(startTime(before.pids[0].pid), null);
  assert.deepEqual([v.status, v.steps[1].status, v.pids], ['interrupted', 'interrupted', []]);
});

test('pid and child run are recorded before they finish: killed during a build', { timeout: 120e3 }, async () => {
  const slow = "note({ building: true }); await new Promise((r) => setTimeout(r, 3000)); "
    + "(await import('node:fs')).writeFileSync(process.cwd() + '/created', 'image');";
  const r = trialRun([['^build ', 0, '', slow]]);
  const n = trial(r.dir, 'p1', EDIT);
  const before = await killed(r, n, () => r.log().some((c) => c.building));
  assert.equal(before.childRuns.length, 1);
  assert.ok(before.pids.length > 0);
  await restoreRevision(r.dir, { n, k: 1 });
  const child = join(r.dir, '..', before.childRuns[0]);
  assert.ok(before.pids.every((p) => startTime(p.pid) === null), 'every recorded CLI has exited');
  assert.equal(typeof readJson(join(child, 'run.json')).endedAt, 'string');
  assert.deepEqual([rev(r.dir, n, 1).status, rev(r.dir, n, 1).steps[2].status], ['interrupted', 'interrupted']);
  await new Promise((done) => setTimeout(done, 3500));
  assert.equal(existsSync(join(child, 'created')), false, 'the killed build never created its image');
});
