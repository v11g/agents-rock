import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialScale, trialTarget, best, speedLine, conflicts } from '../lib/trial-numbers.mjs';

// A timing summary: routes failing in a window are already left out.
const SUMMARY = { routes: { a: { p95: 11 }, b: { p95: 85 } }, excluded: ['c'] };

test('scale follows the ceiling ref, capped to profiled scales', () => {
  const p = { ceiling: { ref: 'fn:100:a.js:1' }, evidence: [{ ref: 'endpoint:10:list' }] };
  assert.equal(trialScale(p, [1, 10, 100]), 100);
  assert.equal(trialScale(p, [1, 10]), 10);
  assert.equal(trialScale({ ceiling: null, evidence: [{ ref: 'ladder:list' }, { ref: 'query:10:0' }] }, [1, 10, 100]), 10);
  assert.equal(trialScale({ evidence: [{ ref: 'ladder:list' }] }, [10, 100]), 10);
});

test('target is the named endpoint, else the slowest in the timing summary', () => {
  assert.equal(trialTarget({ evidence: [{ ref: 'fn:1:a.js:2' }, { ref: 'endpoint:1:a' }] }, SUMMARY), 'a');
  assert.equal(trialTarget({ evidence: [{ ref: 'ladder:b' }] }, SUMMARY), 'b');
  assert.equal(trialTarget({ evidence: [] }, SUMMARY), 'b');
});

test('a script run targets script seconds', () => {
  assert.equal(trialTarget({ evidence: [] }, { routes: {}, pooled: null, excluded: [] }), 'script');
});

const G = (base, cand) => ({ base, candidate: cand, control: base });
const M = (verdict, low, o = {}) => ({ goal: 'speed', target: 'list', groups: G([100, 100, 100], [60, 60, 60]),
  ratio: { low, point: low + 0.1, high: low + 0.2 }, noise: 0.01, verdict, ...o });
const R = (rev, measure, o = {}) => ({ rev, status: 'done', measure, responses: { status: 'same' }, ...o });
const REVS = [
  R(1, M('inconclusive', 0.9, { reason: 'fewer than 3 usable runs', ratio: { point: 1.5 } })),
  R(2, M('faster', 2), { responses: { status: 'different' } }),
  R(3, M('inconclusive', 1)), R(4, M('slower', 0.5)),
  R(5, M('faster', 1.8), { status: 'failed' }), R(6, M('faster', 1.2)), R(7, M('faster', 1.4)),
];

test('best is the top-ranked faster revision with the same answers', () => {
  assert.equal(best(REVS), 7);
  assert.equal(best(REVS.slice(0, 5)), null, 'a faster revision whose answers differ is never best');
});

test('a resource goal counts a lower verdict', () => {
  assert.equal(best([R(1, M('lower', 1.3, { goal: 'memory' })), R(2, M('faster', 1.9, { goal: 'memory' }))]), 1);
});

test('a revision with no responses is not best', () => {
  assert.equal(best([R(1, M('faster', 1.2), { responses: undefined })]), null);
});

test('unchecked responses can still be best', () => {
  assert.equal(best([R(1, M('faster', 1.2), { responses: { status: 'unchecked' } })]), 1);
});

test('speed line for faster, noise and not compared', () => {
  assert.equal(speedLine('list', M('faster', 1.5)), 'p50 list: 100 → 60 ms (−40%)');
  assert.equal(speedLine('list', M('inconclusive', 1)), 'no change beyond noise');
  assert.equal(speedLine('list', REVS[0].measure), 'list: not compared (fewer than 3 usable runs)');
  assert.equal(speedLine('script', M('faster', 1.5, { target: 'script', groups: G([2, 2, 2], [1, 1, 1]) })), 'script time: 2000 → 1000 ms (−50%)');
});

const T = (n, files) => ({ trial: { n }, revs: [{ diff: { files } }, {}] });
const WHERE = [{ file: 'src/a.js' }, { file: 'x.js' }];

test('conflicts finds trials touching the same files', () => {
  const out = conflicts([T(1, ['src/a.js']), T(2, ['src/b.js']), T(3, [])], { where: WHERE });
  assert.deepEqual(out, [1]);
});

test('route, resource and I/O refs name the scale; a route ref names the target', () => {
  for (const ref of ['route:10:list', 'res:10:cpu', 'io:10:read']) assert.equal(trialScale({ evidence: [{ ref }] }, [1, 10]), 10, ref);
  assert.equal(trialTarget({ evidence: [{ ref: 'route:1:a' }] }, SUMMARY), 'a');
});
