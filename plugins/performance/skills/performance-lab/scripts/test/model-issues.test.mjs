import { test } from 'node:test';
import assert from 'node:assert/strict';
import { impact } from '../lib/model-impact.mjs';
import { issues } from '../lib/model-issues.mjs';
import { ctx, found, limits, timed } from './model-helpers.mjs';

const MB = 1048576;
const prop = (id, refs, over = {}) => ({ id, title: `T ${id}`, dimension: 'latency', change: { kind: 'code' },
  where: [{ file: 'src/a.js' }], evidence: refs.map((ref) => ({ ref, note: `n ${ref}` })), effort: { lines: 10, risk: 'low' }, check: 'rerun', ...over });
const fn = { name: 'sortAll', file: 'src/a.js', line: 3, share: 0.12 };
const hot = found({ functions: [fn], queries: [{ share: 0.1, callsPerRequest: 11 }] });
const cpu = prop('cpu', ['fn:100:src/a.js:3'], { dimension: 'speed', ceiling: { ref: 'fn:100:src/a.js:3' }, expectedPct: [5, 10] });
const world = (ps, over = {}) => ctx({ findings: { 1: hot, 100: hot }, data: { proposals: ps }, labels: {}, ...over });
const judged = (state) => limits({ memory: { state, worst: 312 * MB } });
function memoryWorld(state, mb) {
  const timing = { 100: timed(10, { limits: judged(state) }) };
  const scenario = { sandbox: {}, limits: { maxMemory: mb * MB } };
  return world([], { timing, scenario });
}

test('a route at 1 s or more at the largest scale is big, with the arithmetic', () => {
  const a = impact(prop('p', ['ladder:GET /list']), world([]));
  assert.equal(a.label, 'big');
  assert.match(a.rule, /1 second/);
  assert.deepEqual(a.math, ['1,900 ms ÷ 120 ms = 16× slower for 100× the data']);
  assert.equal(a.who, 'anyone who opens GET /list');
  assert.match(a.what, /1,900 ms.*grows/);
});

test('a route growing faster than the data is big under 1 s; a single data size never is', () => {
  const steep = world([], { timing: { 1: timed(2), 10: timed(400) } });
  const a = impact(prop('p', ['route:10:GET /list']), steep);
  assert.deepEqual([a.label, a.math], ['big', ['400 ms ÷ 2 ms = 200× slower for 10× the data']]);
  assert.match(a.rule, /faster than the data/);
  const one = impact(prop('p', ['route:1:GET /list']), world([], { timing: { 1: timed(400) } }));
  assert.deepEqual([one.label, one.math], ['small', ['slowest 1 in 20: 400 ms at 1× data']]);
});

test('a query repeated 3 or more times per request is medium', () => {
  const a = impact(prop('p', ['query:100:0']), world([]));
  assert.deepEqual([a.label, a.who], ['medium', 'every request that runs this query']);
  assert.match(a.rule, /3 or more times/);
  assert.deepEqual(a.math, ['one query runs 11 times per request']);
});

test('an exceeded memory limit is medium; within it the math shows the headroom', () => {
  const a = impact(prop('p', ['res:100:memory']), memoryWorld('exceeded', 256));
  assert.deepEqual([a.label, a.who, a.math], ['medium', 'every request (the whole app)', ['312 MB at most, limit 256 MB']]);
  const b = impact(prop('p', ['res:100:memory']), memoryWorld('pass', 512));
  assert.deepEqual([b.label, b.math], ['small', ['512 MB limit − 312 MB at most = 200 MB free']]);
});

test('an unresolved ref adds nothing and does not crash', () => {
  const a = impact(prop('p', ['route:100:GET /gone']), world([]));
  assert.deepEqual([a.label, a.math, a.who], ['small', [], 'not known from the measurements']);
});

test('issues rank big, medium, small and carry what the report shows', () => {
  const ps = [cpu, prop('q', ['query:100:0'], { dimension: 'database' }), prop('slow', ['ladder:GET /list', 'route:9:x'])];
  const list = issues(world(ps, { labels: { cpu: 'measured-one-source', slow: 'measured' } }));
  assert.deepEqual(list.map((i) => [i.id, i.rank, i.impact.label]), [['slow', 1, 'big'], ['q', 2, 'medium'], ['cpu', 3, 'small']]);
  const [slow, , small] = list;
  assert.deepEqual(slow.confidence, { label: 'measured', words: 'Confirmed by 2 kinds of measurement' });
  assert.deepEqual(slow.refs, [{ ref: 'ladder:GET /list', note: 'n ladder:GET /list', figure: '1,900 ms' },
    { ref: 'route:9:x', note: 'n route:9:x', figure: null }]);
  assert.deepEqual(slow.proof, [{ label: 'GET /list, slowest 1 in 20 at 100× data', value: '1,900 ms', area: 'latency' }]);
  assert.deepEqual([small.area, small.ceiling, small.expectedPct], ['speed', { pct: 12 }, [5, 10]]);
  assert.deepEqual([slow.ceiling, slow.expectedPct, slow.where], [null, null, [{ file: 'src/a.js' }]]);
  assert.deepEqual(slow.try, { kind: 'code', check: 'rerun', effort: { lines: 10, risk: 'low' } });
});

test('a leak proposal is filed under the leaks area; equal labels keep the proposal order rule', () => {
  const ps = [prop('db', ['query:1:9'], { dimension: 'leak' }), cpu];
  assert.deepEqual(issues(world(ps)).map((i) => [i.id, i.area]), [['cpu', 'speed'], ['db', 'leaks']]);
});
