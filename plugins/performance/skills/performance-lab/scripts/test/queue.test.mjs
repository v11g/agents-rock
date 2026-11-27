import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeQueue, makeSlot, makeOnce } from '../lib/queue.mjs';

const later = () => {
  let open;
  const p = new Promise((r) => { open = r; });
  return { p, open };
};
const tick = () => new Promise((r) => setTimeout(r, 10));

test('queue runs at most three jobs', async () => {
  const q = makeQueue({ limit: 3 });
  const gates = [0, 1, 2, 3, 4].map(later);
  const done = gates.map((g, i) => q.push({ run: () => g.p.then(() => i) }));
  assert.deepEqual([q.running().length, q.waiting().length], [3, 2]);
  gates[1].open();
  assert.equal(await done[1], 1);
  await tick();
  assert.deepEqual([q.running().length, q.waiting().length], [3, 1]);
  gates.forEach((g) => g.open());
  assert.deepEqual(await Promise.all(done), [0, 1, 2, 3, 4]);
  assert.deepEqual([q.running().length, q.waiting().length], [0, 0]);
});

test('a job that is not ready waits without a slot and starts when another job ends', async () => {
  const q = makeQueue({ limit: 3 });
  let base = 'running';
  const first = later();
  const a = q.push({ run: () => first.p.then(() => { base = 'done'; }) });
  const order = [];
  const b = q.push({ ready: () => base === 'done', run: async () => order.push('b') });
  const c = q.push({ run: async () => order.push('c') });
  await c;
  assert.deepEqual([order, q.waiting().length], [['c'], 1], 'c passed the waiting b');
  first.open();
  await Promise.all([a, b]);
  assert.deepEqual(order, ['c', 'b']);
});

test('a waiting job can be dropped; a running one cannot', async () => {
  const q = makeQueue({ limit: 1 });
  const gate = later();
  const first = { run: () => gate.p.then(() => 'a') };
  const second = { run: async () => 'b' };
  const done = [q.push(first), q.push(second)];
  assert.deepEqual([q.drop(second), q.drop(second), q.drop(first)], [true, false, false]);
  assert.equal(await done[1], undefined, 'a dropped job resolves without running');
  gate.open();
  assert.equal(await done[0], 'a');
});

test('a failing job frees its slot', async () => {
  const q = makeQueue({ limit: 1 });
  const bad = q.push({ run: async () => { throw new Error('x'); } });
  const good = q.push({ run: async () => 'ok' });
  await assert.rejects(bad, /x/);
  assert.equal(await good, 'ok');
});

test('measuring is serialised', async () => {
  const slot = makeSlot();
  let now = 0;
  let most = 0;
  const work = async () => {
    most = Math.max(most, ++now);
    await tick();
    now--;
  };
  const fail = slot.hold(async () => { throw new Error('boom'); });
  await Promise.all([slot.hold(work), fail.catch(() => {}), slot.hold(work), slot.hold(work)]);
  await assert.rejects(fail, /boom/);
  assert.equal(most, 1);
});

test('single flight runs once per key and forgets a failure', async () => {
  const once = makeOnce();
  let calls = 0;
  const fn = async () => { calls++; await tick(); return calls; };
  assert.deepEqual(await Promise.all([once('r:1', fn), once('r:1', fn)]), [1, 1]);
  assert.equal(await once('r:10', fn), 2);
  assert.equal(await once('r:1', fn), 1, 'cached');
  await assert.rejects(once('bad', async () => { throw new Error('no'); }));
  assert.equal(await once('bad', async () => 'retried'), 'retried');
});
