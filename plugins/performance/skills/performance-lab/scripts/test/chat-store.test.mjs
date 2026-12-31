import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deliver } from '../lib/chat.mjs';
import { makeJobs } from '../lib/bridge-jobs.mjs';
import { addMessage } from '../lib/trial-inbox.mjs';
import { tdir } from '../lib/trial-paths.mjs';
import { trial, trialRun } from './revision-helpers.mjs';

test('a chat store that cannot be written stops the drain instead of spinning', { timeout: 30e3 }, async (t) => {
  const { dir } = trialRun();
  const n = trial(dir, 'p1', 'x');
  addMessage(dir, n, 'hi');
  const file = join(tdir(dir, n), 'chat.json');
  const lock = (mode) => (chmodSync(file, mode & 0o666), chmodSync(dirname(file), mode));
  let rounds = 0;
  // Unlocks after 20 rounds, so a spinning drain ends instead of hanging the run.
  const rebuild = () => ++rounds === 20 && lock(0o755);
  lock(0o500);
  t.after(() => lock(0o755));
  const work = makeJobs({ rebuild });
  const hub = { send: () => {} };
  await deliver({ work, hub }, dir, n);
  assert.equal(rounds, 1);
});
