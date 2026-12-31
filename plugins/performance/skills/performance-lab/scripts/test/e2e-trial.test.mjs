// Real Docker: a revision worktree re-measured as a child run of the same lab.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkLimits } from '../lib/cgroup.mjs';
import { record, writeInside } from '../lib/lab.mjs';
import { gitState } from '../lib/git.mjs';
import { addWorktree, commitAll, removeWorktree } from '../lib/worktree.mjs';
import { closeChild, openSource } from '../lib/remeasure.mjs';
import { cli, readJson } from './helpers.mjs';
import { cli as bridge } from './bridge-helpers.mjs';
import { NODE, hasDocker, labRun, ok } from './e2e-helpers.mjs';

const skip = !hasDocker && 'set PERF_E2E=1 (needs a Docker daemon)';
const COUNT = { target: 'http://app:3000', seconds: 3, clients: 2, requests: [{ name: 'count', method: 'GET', path: '/count', weight: 1 }] };
const sh = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });

// A profiled node-sqlite run, seeded with 25 rows at 1x and down again, whose project is a git repo.
function profiledRun(t) {
  const sandbox = { ...NODE, volumes: [{ name: 'data', path: '/data' }] };
  const { dir, project } = labRun(t, { fixture: 'node-sqlite', sandbox, workload: COUNT });
  ok('up', dir);
  ok('seed', dir, '--', 'node', 'seed.js', '25');
  ok('seed-record', dir, '--scale', '1', '--items', '25', '--seconds', '1');
  ok('down', dir);
  for (const args of [['init', '-q'], ['add', '-A'], ['commit', '-q', '-m', 'one']]) assert.equal(sh(project, ...args).status, 0);
  record(dir, { git: gitState(project) }); // as init would have recorded it for a repo
  return { dir, head: gitState(project).head };
}

test('a revision of node-sqlite opens as a child run with its seeds replayed', { skip, timeout: 900e3 }, async (t) => {
  const { dir, head } = profiledRun(t);
  const wt = await addWorktree(dir, { name: '1-count-v1', branch: 'perf/1-count-v1', start: head });
  const server = join(wt, 'server.js');
  writeFileSync(server, readFileSync(server, 'utf8').replace("res.end('ok')", "res.end('ok!')"));
  assert.deepEqual((await commitAll(wt, 'v1')).files, ['server.js']);
  const child = await openSource(dir, wt, { scale: 1 });
  try {
    assert.deepEqual(child.responses, [{ name: 'count', status: 200, body: '25' }], 'seeds replayed before the check');
  } finally {
    assert.equal((await closeChild(child)).down, true);
  }
  assert.equal(readJson(join(child.dir, 'run.json')).trialOf, readJson(join(dir, 'run.json')).id);
  await removeWorktree(wt);
});

const FAKE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'trial', 'fake-claude.mjs');
const ep = { count: 100, ok: 100, failed: 0, cancelled: 0, failRate: 0, rps: 60, p50: 5, p95: 9, p99: 18 };
const FIND = { scale: 1, cpuSeconds: 10, timeKind: 'cpu', hidden: 0, unmapped: false, functions: [], endpoints: { count: ep }, queries: [] };
// The fake claude edits the file named after "EDIT:" in the brief, which carries the proposal's check.
const TIMING = { windows: [], summary: { routes: { count: ep }, excluded: [] }, limits: checkLimits([]) };
const PROPOSAL = { id: 'p1', dimension: 'latency', title: 'Count faster', change: { kind: 'code' }, where: [{ file: 'server.js' }], ceiling: null,
  evidence: [{ ref: 'route:1:count', note: 'count is the slowest endpoint' }], effort: { lines: 2, risk: 'low', note: 'one line' },
  check: 'count p95 drops\nEDIT: server.js' };
const DATA = { stack: ['node'], verdict: { text: 'Counting is slow.', doFirst: 'p1' }, proposals: [PROPOSAL], ruledOut: [], suspected: [], notMeasured: [] };

// The revision record once it is done or failed (or as it stands after 1000 s).
async function finished(file) {
  for (let i = 0; i < 4000 && !['done', 'failed'].includes(readJson(file).status); i++) await new Promise((r) => setTimeout(r, 250));
  return readJson(file);
}

// Base, candidate and control, every round counted; 21 rounds when the result was close.
function threeGroups(m) {
  assert.ok([7, 21].includes(m.runs), JSON.stringify(m));
  assert.deepEqual(Object.values(m.groups).map((g) => g.length), Array(3).fill(m.runs), JSON.stringify(m));
  assert.match(m.verdict, /^(faster|slower|inconclusive)$/);
}

test('try on node-sqlite runs v1 to done and the report shows the trial', { skip, timeout: 1200e3 }, async (t) => {
  process.env.PERF_CLAUDE_BIN = FAKE;
  const { dir } = profiledRun(t);
  writeInside(dir, 'data.json', DATA);
  writeInside(dir, 'findings/1.json', FIND);
  writeInside(dir, 'timing/1.json', TIMING);
  assert.equal(cli('check', dir).out.trim(), 'data clean');
  try {
    const started = await bridge(['try', dir, 'p1']);
    assert.equal(started.status, 0, started.err);
    const v1 = await finished(join(dir, 'applied', '1', 'v1.json'));
    assert.equal(v1.status, 'done', v1.error);
    threeGroups(v1.measure);
    const [trial] = readJson(join(dir, 'report.json')).trials;
    assert.match(trial.tries[0].diff, /\S/);
    assert.match(readFileSync(join(dir, 'applied/1/v1.json'), 'utf8'), /perf\/1-count-faster-v1/);
  } finally {
    await bridge(['stop', dir]); // before the lab folder goes
  }
});
