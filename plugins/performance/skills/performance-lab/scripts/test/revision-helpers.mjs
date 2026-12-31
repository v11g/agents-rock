import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { record, writeInside } from '../lib/lab.mjs';
import { gitState } from '../lib/git.mjs';
import { newTrial, newRevision, readTrial } from '../lib/trial-store.mjs';
import { makeQueue, makeOnce, makeSlot } from '../lib/queue.mjs';
import { revisionJob } from '../lib/revision.mjs';
import { tdir } from '../lib/trial-paths.mjs';
import { parentRun } from './remeasure-helpers.mjs';

process.env.PERF_CLAUDE_BIN = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'trial', 'fake-claude.mjs');

const FIND = { endpoints: { list: { p95: 9, ok: 10, failed: 0, count: 10, failRate: 0 } } };
export const PROPOSALS = [
  { id: 'p1', dimension: 'latency', title: 'Cache the list', change: { kind: 'cache' }, where: [{ file: 'server.js', line: 1 }],
    evidence: [{ ref: 'endpoint:1:list', note: 'list is slow' }], check: 'list p95 drops' },
  { id: 'p2', dimension: 'database', title: 'Index it', where: [{ file: 'server.js' }], evidence: [{ ref: 'endpoint:10:list' }] },
  { id: 'p3', dimension: 'speed', title: 'Trim it', where: [], evidence: [{ ref: 'fn:1:server.js:1' }] },
  { id: 'p4', dimension: 'leak', title: 'Free it', where: [], evidence: [] },
];
const SNAP = JSON.stringify({ memoryCurrent: 400, memoryPeak: 900, cpuUsec: 1000, ioRead: 0, ioWrite: 0 });
const LIST = { count: 10, ok: 10, failed: 0, failRate: 0, rps: 2, p50: 5, p95: 9, p99: 9 };
// Timed windows of the trial rounds: cgroup readings and a load result with a pooled row.
const LOAD = JSON.stringify({ seconds: 5, endpoints: { list: LIST }, pooled: LIST });
const TIMING = { routes: { list: LIST }, pooled: LIST, excluded: [] };
const ROUNDS = [['cgroup-read', 0, SNAP], ['/workload\\.mjs /workload\\.json', 0, LOAD]];
const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).stdout.trim();

// A profiled run at 1x and 10x whose project is a committed git repo; fake docker answers responses first.
export function trialRun(responses = []) {
  const r = parentRun([...responses, ...ROUNDS]);
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'one']]) sh(r.project, ...args);
  record(r.dir, { git: gitState(r.project) });
  writeInside(r.dir, 'data.json', { proposals: PROPOSALS });
  writeInside(r.dir, 'findings/1.json', FIND);
  writeInside(r.dir, 'findings/10.json', FIND);
  for (const scale of [1, 10]) writeInside(r.dir, `timing/${scale}.json`, { scale, summary: TIMING });
  return { ...r, sh: (...args) => sh(r.project, ...args) };
}

// A queue, slot and single flight as the bridge holds them; go(n, k) queues a revision job and resolves when it ends.
export function jobs(dir) {
  const ctx = { slot: makeSlot(), once: makeOnce(), onChange: () => { ctx.changes++; }, changes: 0 };
  const q = makeQueue({ limit: 3 });
  const go = (n, k) => q.push(revisionJob(ctx, dir, { n, k }));
  return { ctx, q, go };
}

export function trial(dir, id, brief) {
  const { n } = newTrial(dir, id);
  newRevision(dir, n, { from: 'baseline', brief });
  return n;
}

export const rev = (dir, n, k) => readTrial(dir, n).revs.find((r) => r.rev === k);
export const logOf = (dir, n, k) => readFileSync(join(tdir(dir, n), `v${k}.log`), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
export const EDIT = 'Speed it up.\nEDIT: server.js\n';
