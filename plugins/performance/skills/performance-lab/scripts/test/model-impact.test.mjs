import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impact } from '../lib/model-impact.mjs';
import { ctx, found, limits, timed } from './model-helpers.mjs';

const SMALL = 'None of the big or medium rules fired on what was measured for this fix.';
const UNMEASURED = 'Not enough was measured to rate it higher.';
const prop = (...refs) => ({ id: 'p', evidence: refs.map((ref) => ({ ref })) });
const fn = { name: 'sortAll', file: 'src/a.js', line: 3, share: 0.12 };
const world = (queries = [], over = {}) => {
  const f = found({ functions: [fn], queries });
  return ctx({ findings: { 1: f, 100: f }, ...over });
};
const FN = 'fn:100:src/a.js:3';
const query = (q) => impact(prop('query:100:0'), world([q]));

test('small says only that no rule fired on what was measured', () => {
  assert.equal(impact(prop(FN), world()).rule, SMALL);
});

test('small says not enough was measured when nothing resolved or growth could not be judged', () => {
  const cases = [
    impact(prop('route:100:GET /gone'), world()),
    impact(prop(FN), world([], { timing: {} })),
    impact(prop(FN), world([], { timing: { 100: timed(10) } })),
    impact(prop('ladder:GET /list'), world([], { timing: { 1: timed(null), 100: timed(10) } })),
  ];
  assert.deepEqual(cases.map((c) => [c.label, c.rule]), Array(4).fill(['small', UNMEASURED]));
});

test('a query under 3 calls is not called extra work', () => {
  const shared = query({ callsPerRequest: 1, share: 0.4 });
  assert.equal(shared.what, 'Requests wait on the database: one query takes 40 % of request time.');
  assert.equal(query({ callsPerRequest: 1, share: null }).what, 'The query runs once per request.');
  assert.deepEqual(query({ callsPerRequest: 2, share: null }).math, ['one query runs 2 times per request']);
});

test('the calls shown are the calls compared', () => {
  const a = query({ callsPerRequest: 2.96, share: 0.1 });
  assert.deepEqual([a.label, a.math], ['medium', ['one query runs 3 times per request']]);
});

test('what comes from the ref whose rule set the label, who from the first ref', () => {
  const a = impact(prop(FN, 'query:100:0'), world([{ callsPerRequest: 11 }]));
  assert.equal(a.who, 'every request through sortAll');
  assert.match(a.what, /runs 11 times per request/);
});

test('a query with no call count speaks of its share of request time', () => {
  const a = query({ callsPerRequest: null, share: 0.4 });
  assert.deepEqual([a.label, a.math], ['small', ['one query takes 40 % of request time']]);
});

test('disk and CPU readings, and an exceeded disk limit', () => {
  const over = limits({ read: { state: 'exceeded', worst: 2048 } });
  const resources = { readPerRequest: 2048, writePerRequest: 1024, cpuMsPerRequest: 12 };
  const windows = [{ resources }];
  const busy = timed(10, { windows, limits: over });
  const timing = { 1: timed(10), 100: busy };
  const c = world([], { timing });
  const read = impact(prop('io:100:read'), c);
  assert.deepEqual([read.label, read.math], ['medium', ['2 KB read from disk per request']]);
  assert.deepEqual(impact(prop('io:100:write'), c).math, ['1 KB written to disk per request']);
  const cpu = impact(prop('res:100:cpu'), c);
  assert.deepEqual([cpu.label, cpu.math], ['small', ['12 ms of CPU per request']]);
});

test('with no rule fired, what stays with the first ref', () => {
  const a = impact(prop('route:100:GET /list', FN), world([], { timing: { 1: timed(10), 100: timed(12) } }));
  assert.match(a.what, /slowest 1 in 20/);
});
