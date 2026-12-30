import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { record, writeInside } from '../lib/lab.mjs';
import { newRevision, newTrial, updateRev, updateTrial } from '../lib/trial-store.mjs';
import { saveChat } from '../lib/trial-inbox.mjs';
import { validateModel } from '../lib/model-check.mjs';
import { buildModel } from '../lib/report-model.mjs';
import { fixture, profiled } from './report-helpers.mjs';

const ratio = { low: 1.6, point: 1.67, high: 1.7 };
const measure = { goal: 'speed', target: 'GET /items', runs: 7, groups: { base: [100], candidate: [60], control: [100] },
  ratio, noise: 0.01, verdict: 'faster', extend: false };
const done = (dir, n, k) => updateRev(dir, { n, k }, { status: 'done', measure, responses: { status: 'same', diffs: [] },
  rounds: [{ round: 1, role: 'base', p50: 100, memoryPeak: null, cpuMsPerRequest: null }] });

test('the model of the report fixture validates and carries the run facts', () => {
  const { dir, lab } = profiled(fixture());
  const m = buildModel(dir);
  assert.deepEqual(validateModel(m), []);
  assert.equal(m.schema, 'performance-lab/report@2');
  assert.deepEqual(Object.keys(m.run), ['id', 'project', 'scope', 'windowSeconds', 'measuredAt', 'scales', 'runtime', 'kind', 'lab', 'git']);
  assert.deepEqual([m.run.project, m.run.scales, m.run.runtime, m.run.kind, m.run.lab], ['proj', [550, 5500], 'node', 'server', lab]);
  assert.equal(m.answer, 'The API loads every item.');
  assert.equal(m.doFirst, 'p1');
  assert.deepEqual(m.issues.map((i) => i.rank), [1, 2]);
  assert.equal(m.areas.length, 8);
  assert.deepEqual([m.trials, 'compare' in m], [[], false]);
});

test('run limits and failed endpoints are told in notes and notMeasured', () => {
  const c = fixture({ run: { isolation: 'weakened', hostReach: ['172.18.0.1:5432'], emulated: 'arm64', allowBuildNetwork: true } });
  c.findings[10].profileMissing = 'the agent never wrote';
  c.findings[1].unmapped = true;
  const m = buildModel(profiled(c).dir);
  const notes = m.notes.join('\n');
  for (const re of [/mulated.*arm64/, /isolation weakened.*172\.18\.0\.1:5432/, /network access/, /built files/]) assert.match(notes, re);
  const gaps = m.notMeasured.join('\n');
  for (const re of [/Bulk import was rejected/, /POST \/pay at 1× failed/, /Profile at 10×.*never wrote/, /Generic Dockerfile/]) assert.match(gaps, re);
});

test('a trial is shown with its tries, diff cut at 200 lines, decision and chat', () => {
  const { dir } = profiled(fixture());
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: '# Cache the item list\n' });
  done(dir, n, 1);
  newRevision(dir, n, { from: 'v1', brief: '# Cache the item list\n\n## From the human\nAlso cache the ids\n\n## Rules\n' });
  updateRev(dir, { n, k: 2 }, { status: 'running', steps: [{ name: 'branch', status: 'done' }, { name: 'edit', status: 'running' }] });
  writeInside(dir, `applied/${n}/v1.diff`, Array.from({ length: 250 }, (_, i) => `+line ${i}`).join('\n') + '\n');
  saveChat(dir, n, (c) => ({ ...c, messages: [{ id: 'a', from: 'human', text: 'why?', status: 'answered' }] }));
  const [t] = buildModel(dir).trials;
  assert.deepEqual([t.n, t.issue, t.state, t.recommended, t.decision], [n, 'p1', 'running', 1, null]);
  assert.equal(t.branch, `perf/${n}-cache-the-item-list-v1`);
  const [v1, v2] = t.tries;
  assert.deepEqual([v1.try, v1.label, v1.status, v1.responses.status, v1.measure.verdict, v1.rounds.length],
    [1, 'Cache the item list', 'done', 'same', 'faster', 1]);
  assert.deepEqual([v1.diff.split('\n').length, v1.diffTruncated, 'step' in v1], [200, true, false]);
  assert.deepEqual([v2.label, v2.step, v2.measure, v2.responses, v2.rounds, v2.diff, v2.diffTruncated],
    ['Also cache the ids', { i: 1, name: 'edit' }, null, null, [], null, false]);
  assert.deepEqual(t.chat, [{ who: 'human', text: 'why?' }]);
});

test('a chat message not answered says why', () => {
  const { dir } = profiled(fixture());
  const { n } = newTrial(dir, 'p1');
  const said = (id, status, more) => ({ id, from: 'human', text: id, status, ...more });
  saveChat(dir, n, (c) => ({ ...c, messages: [said('a', 'answered'), { id: 'r', from: 'agent', text: 'because' }, said('q', 'queued'),
    said('s', 'sent'), said('i', 'interrupted'), said('f', 'failed', { error: 'claude exited 1' })] }));
  assert.deepEqual(buildModel(dir).trials[0].chat, [{ who: 'human', text: 'a' }, { who: 'agent', text: 'because' },
    { who: 'human', text: 'q', note: 'Waiting' }, { who: 'human', text: 's', note: 'Answering…' },
    { who: 'human', text: 'i', note: 'Interrupted, send it again' }, { who: 'human', text: 'f', note: 'Failed: claude exited 1' }]);
});

test('a kept or closed trial records the decision', () => {
  const { dir } = profiled(fixture());
  const a = newTrial(dir, 'p1').n;
  const b = newTrial(dir, 'p2').n;
  updateTrial(dir, a, { kept: 1 });
  updateTrial(dir, b, { closed: true });
  const [first, second] = buildModel(dir).trials;
  assert.deepEqual([first.state, first.decision, first.branch], ['kept', { kept: 1 }, null]);
  assert.deepEqual([second.state, second.decision], ['closed', { closed: true }]);
});

test('a run from an earlier one is compared with it', () => {
  const before = profiled(fixture());
  const after = profiled(fixture(), { from: before.id });
  const { compare } = buildModel(after.dir);
  assert.equal(compare.from, before.id);
  assert.deepEqual(compare.rows.map((r) => r.endpoint), ['GET /items']);
});

test('buildModel throws the validation problems', () => {
  const { dir } = profiled(fixture());
  rmSync(join(dir, 'data.json'));
  const c = fixture();
  delete c.data.verdict;
  writeInside(dir, 'data.json', c.data);
  assert.throws(() => buildModel(dir), /verdict\.text is missing/);
});

test('validateModel names schema, keys, area states and numbers', () => {
  const issue = { ceiling: { pct: Infinity } };
  const area = { id: 'speed', state: 'fine' };
  const bad = { schema: 'x', run: {}, issues: [issue], areas: [area] };
  const out = validateModel(bad).join('\n');
  for (const re of [/schema/, /missing: answer/, /missing: trials/, /area speed: unknown state fine/, /issues\.0\.ceiling\.pct: not a finite number/]) assert.match(out, re);
});

test('the guessed request mix is told only when a load test ran', () => {
  const guess = /mix is guessed from the routes, not from real logs/;
  assert.match(buildModel(profiled(fixture()).dir).notes.join('\n'), guess);
  const c = fixture();
  c.scenario.workload = null;
  assert.doesNotMatch(buildModel(profiled(c).dir).notes.join('\n'), guess);
});

test('a skipped data size is listed as not measured, with its reason', () => {
  const m = buildModel(profiled(fixture()).dir);
  assert.ok(m.notMeasured.includes('100×: skipped, seeding 10x took 3 min'), m.notMeasured.join('\n'));
});

test('a failed try keeps its reason', () => {
  const { dir } = profiled(fixture());
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: 'do it' });
  updateRev(dir, { n, k: 1 }, { status: 'failed', error: 'the worker changed no file' });
  assert.equal(buildModel(dir).trials[0].tries[0].error, 'the worker changed no file');
});

test('the model carries what was ruled out and suspected, by area', () => {
  const c = fixture();
  c.data.suspected = [{ title: 'Buffer kept', why: 'grows', how: 'heap snapshot', dimension: 'leak' }];
  const m = buildModel(profiled(c).dir);
  const evidence = [{ ref: 'endpoint:1:GET /items', note: 'pool idle' }];
  assert.deepEqual(m.ruledOut, [{ area: 'latency', title: 'Raise the pool', why: 'common cause', evidence }]);
  assert.deepEqual(m.suspected, [{ area: 'leaks', title: 'Buffer kept', why: 'grows', how: 'heap snapshot' }]);
});

test('the model says whether the project is a git repository', () => {
  assert.equal(buildModel(profiled(fixture()).dir).run.git, false);
  const { dir } = profiled(fixture());
  record(dir, { git: { head: 'a'.repeat(40), dirty: false, root: '/work/shop', rel: '' } });
  assert.equal(buildModel(dir).run.git, true);
});
