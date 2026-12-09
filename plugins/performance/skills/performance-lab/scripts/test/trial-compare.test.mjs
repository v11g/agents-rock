import { test } from 'node:test';
import assert from 'node:assert/strict';
import { responseMask, compareResponses } from '../lib/trial-responses.mjs';
import { cpuSide, cpuInsight } from '../lib/trial-cpu.mjs';

const r = (body, status = 200) => [{ name: 'list', status, body }];
const base = r({ id: 1, at: 'a', items: [1, 2], meta: { k: 1 } });

test('mask holds paths that differ between the two baselines', () => {
  const m = responseMask(base, r({ id: 1, at: 'b', items: [1, 2], meta: { k: 1 } }));
  assert.deepEqual(m, { paths: [{ request: 'list', path: '$.at' }], requests: [], stable: true });
  assert.deepEqual(responseMask(base, r({}, 500)).requests, ['list']);
});

test('more than half masked is unstable', () => {
  const m = responseMask(r({ a: 1, b: 2, c: 3 }), r({ a: 9, b: 8, c: 3 }));
  assert.equal(m.stable, false);
  const u = compareResponses(r({ a: 1 }), m, r({ a: 1 }));
  assert.equal(u.status, 'unchecked');
  assert.match(u.note, /run to run/);
  assert.equal(compareResponses(undefined, m, []).note, 'script output is not compared');
});

test('a changed value or status outside the mask is different', () => {
  const mask = responseMask(base, r({ id: 1, at: 'b', items: [1, 2], meta: { k: 1 } }));
  assert.equal(compareResponses(base, mask, r({ id: 1, at: 'zzz', items: [1, 2], meta: { k: 1 } })).status, 'same');
  const d = compareResponses(base, mask, r({ id: 2, at: 'q', items: [1, 2], meta: { k: 1 } }));
  assert.deepEqual(d.diffs, [{ request: 'list', path: '$.id', base: 1, rev: 2 }]);
  assert.equal(compareResponses(base, mask, r({}, 500)).status, 'different');
});

test('added or removed keys, a filled empty array, a changed array length and object-to-array are different', () => {
  const cmp = (a, b) => compareResponses(r(a), { paths: [], requests: [], stable: true }, r(b));
  assert.equal(cmp({ a: 1 }, { a: 1, b: 2 }).diffs[0].path, '$.b');
  assert.equal(cmp({ a: 1, b: 2 }, { a: 1 }).diffs[0].path, '$.b');
  assert.equal(cmp({ a: [] }, { a: [1] }).status, 'different');
  assert.equal(cmp({ a: [1, 2] }, { a: [1] }).status, 'different');
  assert.equal(cmp({ a: {} }, { a: [] }).status, 'different');
  assert.equal(cmp({ a: [{ x: 1 }] }, { a: [{ x: 1 }] }).status, 'same');
});

test('a masked path covers everything below it', () => {
  const mask = { paths: [{ request: 'list', path: '$.items' }], requests: [], stable: true };
  assert.equal(compareResponses(r({ items: [1] }), mask, r({ items: [1, { z: 1 }] })).status, 'same');
});

const cpu = (pct, k = 'src/a.js:hot') => ({ cpu: { [k]: pct, 'src/b.js:other': 1 } });
const P = { ceiling: { ref: 'fn:1:src/a.js:3' }, expectedPct: [10, 30] };
const fn = { file: 'src/a.js', name: 'hot' };

test('cpu side finds the function by file and name after its line moved', () => {
  assert.deepEqual(cpuSide([cpu(30), cpu(10), cpu(20)], fn), { medianPct: 20 });
});

test('a removed function counts zero; a missing profile or no ceiling is null', () => {
  assert.deepEqual(cpuSide([cpu(30, 'src/a.js:gone'), cpu(10, 'x:y'), cpu(0, 'z:z')], fn), { medianPct: 0 });
  assert.equal(cpuSide([cpu(30), { cpu: null }, cpu(20)], fn), null);
  assert.equal(cpuSide([{ endpoints: {} }], fn), null);
  assert.equal(cpuSide([cpu(30)], null), null);
});

test('cpu insight wording for beat, within, short and no ceiling', () => {
  assert.equal(cpuInsight(40, 5, P), 'beat its expected range (−35 vs −10–30 points)');
  assert.equal(cpuInsight(40, 20, P), 'landed in its expected range');
  assert.equal(cpuInsight(40, 35, P), 'fell short of its expected range');
  assert.match(cpuInsight(null, null, { ceiling: null }), /^no ceiling/);
  assert.match(cpuInsight(null, 5, P), /CPU not compared/);
});
