import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialScale, trialTarget, side, compare, best, speedLine, conflicts } from '../lib/trial-numbers.mjs';

const ep = (p95, o = {}) => ({ count: 100, ok: 100 - (o.failed ?? 0), failed: o.failed ?? 0, failRate: (o.failed ?? 0) / 100, p95 });
const BAD = { failed: 60 };
const win = (p95, o) => ({ endpoints: { list: ep(p95, o) } });

const RUNS = [{ endpoints: { a: ep(10), b: ep(90), c: ep(500, BAD) } }, { endpoints: { a: ep(12), b: ep(80), c: ep(500, BAD) } }];

test('scale follows the ceiling ref, capped to profiled scales', () => {
  const p = { ceiling: { ref: 'fn:100:a.js:1' }, evidence: [{ ref: 'endpoint:10:list' }] };
  assert.equal(trialScale(p, [1, 10, 100]), 100);
  assert.equal(trialScale(p, [1, 10]), 10);
  assert.equal(trialScale({ ceiling: null, evidence: [{ ref: 'ladder:list' }, { ref: 'query:10:0' }] }, [1, 10, 100]), 10);
  assert.equal(trialScale({ evidence: [{ ref: 'ladder:list' }] }, [10, 100]), 10);
});

test('target is the named endpoint, else the slowest', () => {
  const runs = RUNS;
  assert.equal(trialTarget({ evidence: [{ ref: 'fn:1:a.js:2' }, { ref: 'endpoint:1:a' }] }, runs), 'a');
  assert.equal(trialTarget({ evidence: [{ ref: 'ladder:b' }] }, runs), 'b');
  assert.equal(trialTarget({ evidence: [] }, runs), 'b');
});

test('a script run targets script seconds', () => {
  const runs = [{ endpoints: {}, script: { seconds: 2, exitCode: 0 } }, { endpoints: {}, script: { seconds: 3, exitCode: 0 } }, { endpoints: {}, script: { seconds: 4, exitCode: 0 } }];
  assert.equal(trialTarget({ evidence: [] }, runs), 'script');
  assert.deepEqual(side(runs, 'script'), { medianMs: 3000, spreadMs: 2000, errorRate: 0 });
  assert.match(side([{ script: { seconds: null, exitCode: 0 } }], 'script').invalid, /timer/);
  assert.match(side([{ script: { seconds: 1, exitCode: 2 } }], 'script').invalid, /code 2/);
});

test('median and spread of three p95s', () => {
  assert.deepEqual(side([win(30), win(10), win(20)], 'list'), { medianMs: 20, spreadMs: 20, errorRate: 0 });
});

test('a change inside the spread is noise', () => {
  const base = side([win(100), win(120), win(140)], 'list');
  assert.equal(compare(base, side([win(110), win(115), win(125)], 'list')).noise, true);
  const c = compare(base, side([win(50), win(55), win(60)], 'list'));
  assert.deepEqual([c.noise, Math.round(c.changePct)], [false, -54]);
});

test('a missing or failing target makes the side invalid', () => {
  assert.match(side([win(1), { endpoints: {} }, win(1)], 'list').invalid, /missing/);
  assert.match(side([win(1), win(1, { failed: 50 }), win(1)], 'list').invalid, /failed/);
  assert.match(side([win(NaN), win(1), win(1)], 'list').invalid, /no successful/);
  assert.match(compare(side([win(1, { failed: 50 })], 'list'), side([win(1)], 'list')).invalid, /baseline/);
  assert.match(compare({ medianMs: 0, spreadMs: 0, errorRate: 0 }, { medianMs: 1, spreadMs: 0, errorRate: 0 }).invalid, /0 ms/);
});

test('more errors than the baseline makes the revision invalid', () => {
  const base = side([win(100), win(100), win(100)], 'list');
  const rev = side([win(10, { failed: 49 }), win(10, { failed: 49 }), win(10, { failed: 49 })], 'list');
  const c = compare(base, rev);
  assert.equal(c.changePct, null);
  assert.match(c.invalid, /more errors/);
});

const R = (rev, measure, o = {}) => ({ rev, status: 'done', measure: { noise: false, ...measure }, responses: { status: 'same' }, ...o });
const REVS = [
  R(1, { invalid: 'x', changePct: null, revMs: 1 }), R(2, { changePct: -50, revMs: 40 }, { responses: { status: 'different' } }),
  R(3, { changePct: -5, revMs: 95, noise: true }), R(4, { changePct: 10, revMs: 110 }),
  R(5, { changePct: -20, revMs: 80 }, { status: 'failed' }), R(6, { changePct: -20, revMs: 80 }), R(7, { changePct: -30, revMs: 70 }),
];

test('best skips invalid sides, different responses, noise and slower revisions', () => {
  assert.equal(best(REVS), 7);
  assert.equal(best(REVS.slice(0, 5)), null);
});

test('a revision with no responses is not best', () => {
  assert.equal(best([R(1, { changePct: -9, revMs: 9 }, { responses: undefined })]), null);
});

test('unchecked responses can still be best', () => {
  assert.equal(best([R(1, { changePct: -9, revMs: 9 }, { responses: { status: 'unchecked' } })]), 1);
});

const SIDE = { medianMs: 100, spreadMs: 5, errorRate: 0 };
const FAST = { medianMs: 60, spreadMs: 5, errorRate: 0 };
const GONE = { invalid: 'list failed in a window' };

test('speed line for faster, noise and invalid', () => {
  assert.equal(speedLine('list', compare(SIDE, FAST)), 'p95 list: 100 → 60 ms (−40%)');
  assert.equal(speedLine('list', compare(SIDE, SIDE)), 'no change beyond noise');
  assert.match(speedLine('list', compare(SIDE, GONE)), /list failed in a window/);
});

const T = (n, files) => ({ trial: { n }, revs: [{ diff: { files } }, {}] });
const WHERE = [{ file: 'src/a.js' }, { file: 'x.js' }];

test('conflicts finds trials touching the same files', () => {
  const out = conflicts([T(1, ['src/a.js']), T(2, ['src/b.js']), T(3, [])], { where: WHERE });
  assert.deepEqual(out, [1]);
});

test('route, resource and I/O refs name the scale; a route ref names the target', () => {
  for (const ref of ['route:10:list', 'res:10:cpu', 'io:10:read']) assert.equal(trialScale({ evidence: [{ ref }] }, [1, 10]), 10, ref);
  assert.equal(trialTarget({ evidence: [{ ref: 'route:1:a' }] }, RUNS), 'a');
});
