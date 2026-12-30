import { test } from 'node:test';
import assert from 'node:assert/strict';
import { areas } from '../lib/model-areas.mjs';
import { byId, ctx, found, limits, summed, timed } from './model-helpers.mjs';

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

test('database: a script run counts no queries, so it is never ok', () => {
  const sandbox = { kind: 'script', postgres: {} };
  const scenario = { sandbox };
  const a = byId(ctx({ scenario })).database;
  assert.deepEqual([a.state, a.means], ['unavailable', 'Queries are counted for server apps only.']);
});

test('speed: a profile missing at any scale is unavailable unless another scale is hot', () => {
  const gone = found({ functions: [], profileMissing: 'app exited' });
  const hot = found({ functions: [{ name: 'loadAll', share: 0.61 }] });
  const speed = (first) => byId(ctx({ findings: { 1: first, 100: gone } })).speed.state;
  assert.deepEqual([speed(found()), speed(hot)], ['unavailable', 'attention']);
});

test('speed: a CPU limit exceeded at any scale is a regression that names the limit', () => {
  const over = limits({ cpu: { state: 'exceeded', worst: 3 } });
  const timing = { 1: timed(1), 100: timed(1, { limits: over }) };
  const scenario = { sandbox: {}, limits: { maxCpu: 2 } };
  const a = byId(ctx({ timing, scenario })).speed;
  assert.equal(a.state, 'regression');
  assert.match(a.headline, /more CPU than your limit of 2 cores/);
  assert.match(a.means, /CPU/);
});

test('latency: an excluded route leaves no spark line', () => {
  const summary = summed(100, ['POST /pay']);
  const bad = timed(100, { summary });
  assert.deepEqual(byId(ctx({ timing: { 1: timed(100), 100: bad } })).latency.spark, []);
});

// The CPU card when the largest scale's CPU limit ended in this state.
function cpuCard(state, over) {
  const cpu = { state, worst: null };
  const bad = limits({ cpu });
  const timing = { 1: timed(1), 100: timed(1, { limits: bad }) };
  const a = byId(ctx({ timing, ...over })).speed;
  return [a.state, a.headline];
}

test('speed: a CPU limit that could not be judged is never ok', () => {
  const scenario = { sandbox: {}, limits: { maxCpu: 2 } };
  const unjudged = ['unavailable', 'CPU limit could not be judged'];
  assert.deepEqual([cpuCard('unavailable', { scenario }), cpuCard('inconclusive', { scenario })], [unjudged, unjudged]);
  assert.equal(cpuCard('inconclusive')[0], 'ok', 'no limit set: nothing to judge');
});

// The history card over these compareRuns rows: [changePct, noise] per route.
function historyCard(...changes) {
  const rows = changes.map(([changePct, noise]) => ({ changePct, noise, failing: changePct === null }));
  const compare = { from: '20261125-140200', rows };
  const a = byId(ctx({ compare })).history;
  assert.ok(a.means && !/Not measured/.test(a.means));
  return [a.state, a.headline];
}

test('history: nothing compared is never ok', () => {
  assert.deepEqual(historyCard(), ['inconclusive', 'Nothing could be compared with run 20261125-140200']);
});

test('history: routes slower beyond the noise threshold need attention', () => {
  assert.deepEqual(historyCard([40, false], [2, true], [-30, false]), ['attention', '1 route got slower than in run 20261125-140200']);
  assert.deepEqual(historyCard([40, false], [9, false]), ['attention', '2 routes got slower than in run 20261125-140200']);
});

test('history: a route that fails now needs attention and is named in the headline', () => {
  const failing = [null, false];
  assert.deepEqual(historyCard(failing, [4, true]), ['attention', '1 route now fails, unlike in run 20261125-140200']);
  assert.deepEqual(historyCard(failing, failing, [40, false], [9, false]),
    ['attention', '2 routes now fail, 2 got slower than in run 20261125-140200']);
});

test('history: routes the same or faster are ok', () => {
  assert.deepEqual(historyCard([4, true], [-30, false]), ['ok', 'Compared with run 20261125-140200']);
});
