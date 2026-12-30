import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areas } from '../lib/model-areas.mjs';
import { byId, ctx, found, summed, timed } from './model-helpers.mjs';

test('areas come in a fixed order; unbuilt ones are not run; issues follow the proposal dimension', () => {
  const proposals = [{ id: 'p1', dimension: 'leak' }, { id: 'p2', dimension: 'latency' }];
  const list = areas(ctx({ data: { proposals } }));
  assert.deepEqual(list.map((a) => a.id), ['speed', 'latency', 'memory', 'leaks', 'io', 'database', 'size', 'history']);
  assert.deepEqual([list[1].issues, list[3].issues], [['p2'], ['p1']]);
  for (const i of [3, 6, 7]) assert.deepEqual([list[i].state, list[i].means], ['not run', 'Not measured by this version yet.']);
  assert.deepEqual([list[0].state, list[2].state, list[4].state, list[5].state], ['ok', 'ok', 'ok', 'ok']);
});

test('latency: a route growing 2× or more is attention and says how much', () => {
  const a = byId(ctx()).latency;
  assert.equal(a.state, 'attention');
  assert.match(a.headline, /GET \/list is 16× slower at 100× the data/);
  assert.deepEqual(a.spark, [120, 1900]);
  assert.equal(byId(ctx({ timing: { 1: timed(120), 100: timed(130) } })).latency.state, 'ok');
});

test('latency: an excluded route is attention and the text says so', () => {
  const summary = summed(100, ['POST /pay']);
  const bad = timed(100, { summary });
  const a = byId(ctx({ timing: { 1: timed(100), 100: bad } })).latency;
  assert.equal(a.state, 'attention');
  assert.match(a.headline, /POST \/pay left out.*fail/);
  assert.match(a.means, /left out.*fail/);
});

test('latency: no readings, or one data size only, is unavailable', () => {
  const nothing = { routes: {}, pooled: null, excluded: [] };
  const script = timed(1, { summary: nothing });
  const cases = [{}, { 1: script, 100: script }, { 1: timed(100) }, { 1: timed(100), 100: timed(null) }];
  const states = cases.map((timing) => byId(ctx({ timing })).latency.state);
  assert.deepEqual(states, Array(4).fill('unavailable'));
  assert.deepEqual(byId(ctx({ timing: { 1: script } })).latency.spark, []);
});

test('speed: a 10 % function is attention; no profile anywhere is unavailable', () => {
  const hot = found({ functions: [{ name: 'loadAll', share: 0.61 }] });
  const a = byId(ctx({ findings: { 1: found(), 100: hot } })).speed;
  assert.deepEqual([a.state, a.spark], ['attention', [5, 61]]);
  assert.match(a.headline, /loadAll uses 61 % of CPU/);
  const gone = found({ functions: [], profileMissing: 'app exited' });
  const profiles = { 1: gone, 100: gone };
  const b = byId(ctx({ findings: profiles })).speed;
  assert.deepEqual([b.state, b.spark, b.figures], ['unavailable', [], []]);
});

test('database: not run without postgres, n+1 at 3 calls, attention at 20 % of request time', () => {
  const run = (findings, over) => byId(ctx({ findings, ...over })).database;
  const db = (queries, over) => run({ 1: found({ queries }) }, over);
  const noPostgres = { sandbox: {} };
  assert.equal(db([], { scenario: noPostgres }).state, 'not run');
  const n1 = db([{ share: 0.5, callsPerRequest: 4 }]);
  assert.equal(n1.state, 'n+1');
  assert.match(n1.headline, /4 times per request/);
  assert.equal(db([{ share: 0.2, callsPerRequest: 1 }]).state, 'attention');
  assert.equal(db([]).state, 'ok');
  assert.equal(db([{ share: null, callsPerRequest: null }]).state, 'unavailable');
  assert.equal(byId(ctx({ findings: {} })).database.state, 'unavailable');
});
