import { test } from 'node:test';
import assert from 'node:assert/strict';
import { byId, ctx, limits, timed, unread } from './model-helpers.mjs';

const one = (over) => byId(ctx({ timing: { 1: timed(1, over) } }));
const blank = (resources) => one({ windows: [{ resources }] });
const assertUnread = (area) => {
  assert.deepEqual([area.state, area.spark], ['unavailable', []]);
  assert.ok(area.figures.every((f) => f.value === 'unavailable'));
};

test('memory and io: all-null readings are unavailable, never ok or 0', () => {
  const all = [blank(unread), blank(null)];
  all.flatMap((got) => [got.memory, got.io]).forEach(assertUnread);
});

test('memory and io: an exceeded limit is a regression, a partly unread limit is unavailable', () => {
  const over = { state: 'exceeded', worst: 9 };
  const limited = (l) => one({ limits: limits(l) });
  const bad = limited({ memory: over, write: over });
  assert.deepEqual([bad.memory.state, bad.io.state], ['regression', 'regression']);
  const part = { state: 'unavailable', worst: 1 };
  const got = limited({ memory: part, read: part });
  assert.deepEqual([got.memory.state, got.io.state], ['unavailable', 'unavailable']);
});

test('method notes: the memory peak includes start-up, disk writes count once flushed', () => {
  const got = byId(ctx());
  assert.match(got.memory.method.steps.join(' '), /includes start-up/);
  assert.match(got.io.method.steps.join(' '), /Writes are counted when Linux actually saves them to disk.*miss/);
  assert.match(got.memory.headline, /312 MB at most, no limit set/);
});

test('memory and io: a whole scale without a reading is unavailable, even with no limit', () => {
  const windows = [{ resources: null }];
  const blankScale = timed(1, { windows });
  const got = byId(ctx({ timing: { 1: timed(1), 100: blankScale } }));
  assert.deepEqual([got.memory.state, got.io.state], ['unavailable', 'unavailable']);
});
