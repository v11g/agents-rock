import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { restoreRevision } from './revision.mjs';
import { listTrials, readTrial } from './trial-store.mjs';
import { changed, consume, enqueue } from './bridge-jobs.mjs';
import { interruptChat } from './trial-inbox.mjs';
import { readJson } from './paths.mjs';

const queued = (runDir, n) => readTrial(runDir, n).chat.messages.some((m) => m.status === 'queued');
// A run made by 0.1 is only cleaned up: nothing on it is queued, consumed or delivered.
const old = (runDir) => readJson(join(runDir, 'run.json')).labVersion !== 2;
const runDirs = (lab) => (existsSync(join(lab, 'runs')) ? readdirSync(join(lab, 'runs')) : [])
  .map((id) => join(lab, 'runs', id)).filter((dir) => existsSync(join(dir, 'applied')));

async function restoreTrial(work, runDir, { trial, revs }) {
  await interruptChat(runDir, trial.n);
  for (const r of revs.filter((x) => x.status === 'running')) {
    await restoreRevision(runDir, { n: trial.n, k: r.rev }).catch((e) => console.error(`restore: ${e.message}`));
  }
  if (old(runDir)) return;
  revs.filter((r) => r.status === 'queued').forEach((r) => enqueue(work, runDir, { n: trial.n, k: r.rev }));
  consume(work, runDir, trial.n);
}

// One unreadable file (a torn requests.json, v<k>.json or chat.json) is logged and skipped, so the bridge still starts.
async function guarded(where, fn) {
  try {
    return await fn();
  } catch (e) {
    console.error(`restore ${where}: ${e.message}`);
    return [];
  }
}

async function restoreOne(work, runDir, t) {
  await restoreTrial(work, runDir, t);
  return !old(runDir) && queued(runDir, t.trial.n) ? [{ runDir, n: t.trial.n }] : [];
}

// One run's open trials; resolves those with queued chat messages.
async function restoreRun(work, runDir) {
  const open = listTrials(runDir).filter((t) => !t.trial.closed);
  const all = [];
  for (const t of open) all.push(...await guarded(`${runDir}#${t.trial.n}`, () => restoreOne(work, runDir, t)));
  if (open.length) await changed(work, runDir);
  return all;
}

// A starting bridge: running revisions end interrupted (live pids stopped, child runs down), queued ones are queued again,
// requests.json entries become revisions once, chat messages being answered are marked interrupted. Closed trials stay.
// Resolves the open trials that have queued chat messages as [{runDir, n}], for the bridge to deliver.
export async function restore(lab, work) {
  const all = [];
  for (const runDir of runDirs(lab)) all.push(...await guarded(runDir, () => restoreRun(work, runDir)));
  return all;
}
