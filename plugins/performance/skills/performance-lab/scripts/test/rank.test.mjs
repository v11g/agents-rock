import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rank } from '../lib/rank.mjs';

const row = (name, total, extra = {}) => ({ file: 'src/a.js', line: 1, name, self: total, total, built: false, ...extra });

test('rank hides under 2% and counts them', () => {
  const out = rank([row('big', 5), row('small', 0.1), row('tiny', 0.05)], 10);
  assert.deepEqual(out.shown.map((r) => r.name), ['big']);
  assert.equal(out.hidden, 2);
});

test('rank sorts desc, keeps built, and caps at 20', () => {
  const many = Array.from({ length: 25 }, (_, i) => row('f' + i, 1 + i / 100, { self: 0.5, built: i === 24 }));
  const out = rank(many, 40);
  assert.equal(out.shown.length, 20);
  assert.equal(out.hidden, 5);
  assert.equal(out.shown[0].name, 'f24');
  assert.equal(out.shown[0].built, true);
  assert.equal(out.shown[0].selfShare, 0.0125);
});

test('shares never exceed 1', () => {
  const out = rank([row('all', 4)], 4);
  assert.equal(out.shown[0].share, 1);
  assert.ok(out.shown.every((r) => r.share <= 1));
});
