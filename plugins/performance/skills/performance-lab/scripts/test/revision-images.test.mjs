import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { record, writeInside } from '../lib/lab.mjs';
import { gitState } from '../lib/git.mjs';
import { best } from '../lib/trial-numbers.mjs';
import { schedule } from '../lib/stats/schedule.mjs';
import { readJson, tmp } from './helpers.mjs';
import { nth, SCRIPT } from './measure-helpers.mjs';
import { SANDBOX } from './up-helpers.mjs';
import { EDIT, PROPOSALS, jobs, rev, trial, trialRun } from './revision-helpers.mjs';

const scenarioOf = (dir, sandbox) => {
  const file = join(dir, 'scenario.json');
  writeFileSync(file, JSON.stringify({ ...readJson(file), sandbox }));
};

// The project builds from its own Dockerfile, committed so the base worktree has it too.
function dockerfileRun(responses) {
  const r = trialRun(responses);
  writeFileSync(join(r.project, 'Dockerfile'), 'FROM node:22\n');
  r.sh('add', '-A');
  r.sh('commit', '-q', '-m', 'dockerfile');
  record(r.dir, { git: gitState(r.project) });
  scenarioOf(r.dir, { ...SANDBOX, dockerfile: 'Dockerfile' });
  return r;
}

async function tried(r, id = 'p1') {
  const n = trial(r.dir, id, EDIT);
  await jobs(r.dir).go(n, 1);
  return rev(r.dir, n, 1);
}

test('a candidate that answers differently is measured, recorded and never best', async () => {
  const body = "process.stdout.write(JSON.stringify({ responses: [{ name: 'list', status: 200, body: { id: n === 1 ? 2 : 1, at: n } }] }))";
  const v = await tried(trialRun([['--check /workload\\.json$', 0, '', nth(join(tmp(), 'checks'), body)]]));
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.responses.status, 'different');
  assert.deepEqual(v.responses.diffs.map((d) => [d.path, d.base, d.rev]), [['$.id', 1, 2]], '$.at differs between the reference checks: masked');
  assert.equal(v.rounds.length, 21);
  assert.equal(best([{ ...v, measure: { ...v.measure, verdict: 'faster' } }]), null);
});

test('a workload that changes data leaves the answers unchecked, even when they differ', async () => {
  const body = "process.stdout.write(JSON.stringify({ responses: [{ name: 'list', status: 200, body: { id: n } }] }))";
  const r = trialRun([['--check /workload\\.json$', 0, '', nth(join(tmp(), 'checks'), body)]]);
  const file = join(r.dir, 'scenario.json');
  const sc = readJson(file);
  sc.workload.requests.push({ name: 'add', method: 'POST', path: '/items' });
  writeFileSync(file, JSON.stringify(sc));
  const v = await tried(r);
  assert.equal(v.status, 'done', v.error);
  assert.deepEqual([v.responses.status, v.responses.reason], ['unchecked', 'the workload changes data, so answers cannot be compared in one sandbox']);
  assert.equal(r.lines().filter((l) => /--check \/workload\.json$/.test(l)).length, 1, 'no reference checks');
});

test('the candidate builds under the profiled run\'s network rule', async () => {
  const r = dockerfileRun();
  record(r.dir, { allowBuildNetwork: true });
  const v = await tried(r);
  assert.equal(v.status, 'done', v.error);
  const built = r.lines().find((l) => l.includes(' -f src/Dockerfile '));
  assert.ok(built && !built.includes('--network=none'), built);
});

test('a reference that fell back to the generic image fails the sandbox step', async () => {
  const r = dockerfileRun([[' -f src-ref/Dockerfile ', 1, 'offline']]);
  const v = await tried(r);
  assert.equal(v.status, 'failed');
  assert.equal(v.error, 'the base and this try built different images — the result would compare the images, not your change');
  assert.deepEqual(v.steps.map((s) => s.status), ['done', 'done', 'failed', 'pending', 'pending']);
  assert.equal(typeof readJson(join(r.dir, '..', v.childRuns[0], 'run.json')).endedAt, 'string', 'the sandbox is down');
});

test('a memory proposal on a script project is inconclusive without rounds', async () => {
  const r = trialRun();
  scenarioOf(r.dir, SCRIPT);
  writeInside(r.dir, 'scales/1.json', { scale: 1, items: 2, seedSeconds: 1, steps: [{ kind: 'cmd', argv: ['node', 'seed.js', '5'] }] });
  const p = { id: 'p5', dimension: 'memory', title: 'Smaller', where: [], evidence: [{ ref: 'ladder:list' }] };
  writeInside(r.dir, 'data.json', { proposals: [...PROPOSALS, p] });
  const v = await tried(r, 'p5');
  assert.equal(v.status, 'done', v.error);
  assert.deepEqual([v.measure.verdict, v.measure.reason], ['inconclusive', 'memory and I/O are measured for server apps only']);
  assert.deepEqual(v.rounds, []);
  assert.equal(r.lines().filter((l) => /--force-recreate app$/.test(l)).length, 0, 'no window ran');
});

// p50 per load call in schedule order: base and control 5; counted candidates alternate 4.75 / 4.95,
// so the point clears the bar while the low end does not, and the trial extends to 21 rounds.
function closeCall(seed) {
  const { roles } = schedule(7, seed);
  const calls = [...schedule(7, seed).windows, ...schedule(21, seed).windows.filter((x) => x.round >= 8)];
  let c = 0;
  return calls.map((x) => (roles[x.letter] !== 'candidate' || x.round === 0 ? 5 : [4.75, 4.95][c++ % 2]));
}

test('a close result extends to 21 rounds once', async () => {
  const p50 = JSON.stringify(closeCall(101));
  const body = `const r = { count: 10, ok: 10, failed: 0, failRate: 0, rps: 2, p50: ${p50}[n - 1], p95: 9, p99: 9 };
    process.stdout.write(JSON.stringify({ seconds: 5, endpoints: { list: r }, pooled: r }))`;
  const r = trialRun([['/workload\\.mjs /workload\\.json', 0, '', nth(join(tmp(), 'loads'), body)]]);
  const v = await tried(r);
  assert.equal(v.status, 'done', v.error);
  assert.equal(v.measure.runs, 21);
  assert.deepEqual(['base', 'candidate', 'control'].map((g) => v.measure.groups[g].length), [21, 21, 21]);
  assert.equal(v.rounds.length, 63);
  assert.equal(r.lines().filter((l) => /\/workload\.mjs \/workload\.json$/.test(l)).length, 24 + 42);
});
