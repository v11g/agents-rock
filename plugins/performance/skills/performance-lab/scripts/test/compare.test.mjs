import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareRuns } from '../lib/compare.mjs';
import { cli, setup } from './helpers.mjs';
import { fixture, writeRun } from './report-helpers.mjs';

test('comparison lists p95 before and after', () => {
  const p = (n) => ({ p95: n });
  const run = (endpoints) => ({ 1: { endpoints } });
  const before = run({ a: p(100), b: p(100), gone: p(5), dead: p(null) });
  const after = run({ a: p(50), b: p(102), fresh: p(9), dead: p(3) });
  assert.deepEqual(compareRuns(before, after), [
    { endpoint: 'a', p95Before: 100, p95After: 50, changePct: -50, noise: false },
    { endpoint: 'b', p95Before: 100, p95After: 102, changePct: 2, noise: true },
  ]);
});

test('comparison skips endpoints that failed in either run', () => {
  const ep = (p95, failRate = 0) => ({ p95, failRate });
  const run = (endpoints) => ({ 1: { endpoints } });
  const before = run({ ok: ep(100), badNow: ep(100), badThen: ep(100, 0.6), nul: ep(null) });
  const after = run({ ok: ep(90), badNow: ep(1, 0.5), badThen: ep(50), nul: ep(5) });
  assert.deepEqual(compareRuns(before, after).map((r) => r.endpoint), ['ok', 'badNow']);
});

const only = (a) => ({ 1: { endpoints: { a } } });

test('comparison keeps a route that worked before and fails now, marked failing', () => {
  const rows = compareRuns(only({ p95: 100 }), only({ p95: null, failRate: 1 }));
  assert.deepEqual(rows, [{ endpoint: 'a', p95Before: 100, p95After: null, changePct: null, noise: false, failing: true }]);
});

test('init with --from then report shows the comparison', () => {
  const { project } = setup();
  const first = JSON.parse(cli('init', project).out);
  writeRun(first.runDir, fixture());
  const second = JSON.parse(cli('init', project, '--from', first.run).out);
  const slower = fixture();
  slower.findings[1].endpoints['GET /items'].p95 = 20;
  writeRun(second.runDir, slower);
  const r = cli('report', second.runDir);
  assert.equal(r.status, 0, r.err);
  const { compare } = JSON.parse(readFileSync(join(second.runDir, 'report.json'), 'utf8'));
  assert.equal(compare.from, first.run);
  assert.deepEqual(compare.rows.map((x) => [x.endpoint, x.p95After, x.noise]), [['GET /items', 20, false]]);
  assert.ok(existsSync(join(second.runDir, 'summary.md')));
});

test('report refuses unclean data', () => {
  const { project } = setup();
  const run = JSON.parse(cli('init', project).out);
  const c = fixture();
  c.data.proposals[1].evidence = [{ ref: 'fn:1:nope.js:1', note: '' }];
  writeRun(run.runDir, c);
  const r = cli('report', run.runDir);
  assert.equal(r.status, 1);
  assert.match(r.err, /unresolved ref/);
  assert.equal(existsSync(join(run.runDir, 'report.html')), false);
});
