import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapRatio, noiseOf } from '../lib/stats/bootstrap.mjs';
import { verdictOf, resourceVerdict, shouldExtend } from '../lib/stats/verdict.mjs';
import { schedule } from '../lib/stats/schedule.mjs';
import { rankRevisions } from '../lib/stats/rank.mjs';

test('bootstrap of constant groups is exact', () => {
  const r = bootstrapRatio([100, 100, 100], [90, 90, 90]);
  assert.equal(r.point.toFixed(4), '1.1111');
  assert.deepEqual([r.low, r.high].map((x) => x.toFixed(4)), ['1.1111', '1.1111']);
});
test('same seed, same interval; interval contains the point', () => {
  const a = [41, 40.8, 41.6, 41.1, 40.9, 41.4, 41.2], b = [38.7, 38.4, 39, 38.5, 38.4, 38.8, 38.6];
  assert.deepEqual(bootstrapRatio(a, b, { seed: 7 }), bootstrapRatio(a, b, { seed: 7 }));
  const r = bootstrapRatio(a, b); assert.ok(r.low <= r.point && r.point <= r.high);
});
test('all-zero groups are a ratio of 1, not NaN', () => {
  assert.deepEqual(bootstrapRatio([0, 0, 0], [0, 0, 0]), { point: 1, low: 1, high: 1 });
  assert.equal(noiseOf([0, 0, 0], [0, 0, 0]), 0.005);
});
test('mixed zero and non-zero groups never give NaN', () => {
  for (const [a, b] of [[[0, 0, 5], [0, 3, 0]], [[4096, 4096, 4096], [0, 0, 0]], [[0, 0, 0], [0, 0, 9]]]) {
    const r = bootstrapRatio(a, b);
    assert.ok(r.low <= r.point && r.point <= r.high, JSON.stringify([a, b, r]));
    assert.ok(!Number.isNaN(noiseOf(a, b)));
  }
});
test('noise has a 0.5 % floor', () => assert.equal(noiseOf([50, 50, 50], [50, 50, 50]), 0.005));
test('verdict bar is the larger of noise and minimum gain', () => {
  assert.equal(verdictOf({ low: 1.031, point: 1.05, high: 1.07 }, 0.005), 'faster');
  assert.equal(verdictOf({ low: 1.03, point: 1.05, high: 1.07 }, 0.005), 'inconclusive');
  assert.equal(verdictOf({ low: 1.04, point: 1.06, high: 1.08 }, 0.05), 'inconclusive');
  assert.equal(verdictOf({ low: 0.9, point: 0.92, high: 0.94 }, 0.01), 'slower');
});
test('a resource gain that slows speed by more than 5 % is inconclusive', () => {
  const v = resourceVerdict({ low: 1.2, point: 1.3, high: 1.4 }, 0.01, { low: 0.9, point: 0.92, high: 0.94 });
  assert.deepEqual(v, { verdict: 'inconclusive', reason: 'slower by more than 5 %' });
});
test('extend only a speed goal that is past the bar on the median but not the low end', () => {
  const ci = { low: 1.02, point: 1.06, high: 1.1 };
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'speed', runs: 7 }), true);
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'memory', runs: 7 }), false);
  assert.equal(shouldExtend({ ci, noise: 0.005, goal: 'speed', runs: 21 }), false);
});
test('schedule: warm-up first, six orders cycle, roles are a seeded permutation', () => {
  const s = schedule(7, 3);
  assert.equal(s.windows.length, 24);
  assert.deepEqual(s.windows.slice(0, 3).map((w) => w.round), [0, 0, 0]);
  assert.equal(s.windows.slice(3, 6).map((w) => w.letter).join(''), 'ABC');
  assert.equal(s.windows.slice(21, 24).map((w) => w.letter).join(''), 'ABC');
  assert.equal(s.windows.slice(3).map((w) => w.letter).join(''), 'ABCCBABCAACBCABBACABC');
  assert.deepEqual(Object.values(s.roles).sort(), ['base', 'candidate', 'control']);
  assert.deepEqual(schedule(7, 3).roles, s.roles);
});
test('rank drops a dominated revision and counts gains inside noise as 1', () => {
  const g = (low, point, high) => ({ low, point, high, noise: 0.01 });
  const out = rankRevisions([{ rev: 1, goals: { speed: g(1.05, 1.07, 1.09) } },
    { rev: 2, goals: { speed: g(1.0, 1.02, 1.04) } }]);
  assert.deepEqual(out.map((r) => [r.rev, r.dropped]), [[1, false], [2, true]]);
  assert.equal(out[1].score, 1);
});
