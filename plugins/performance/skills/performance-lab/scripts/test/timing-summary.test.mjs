import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, noiseFrom } from '../lib/timing-summary.mjs';

const route = (p50, over = {}) => ({ count: 10, ok: 10, failed: 0, failRate: 0, rps: 2, p50, p95: p50 * 2, p99: p50 * 3, ...over });
const windows = (...rows) => rows.map((endpoints) => ({ routes: endpoints, pooled: endpoints.list }));

test('summarize sums counts and takes the median of rates and percentiles', () => {
  const w = windows({ list: route(10) }, { list: route(12, { rps: 4 }) }, { list: route(11) });
  const s = summarize(w);
  assert.deepEqual(s.routes.list, { count: 30, ok: 30, failed: 0, failRate: 0, rps: 2, p50: 11, p95: 22, p99: 33 });
  assert.deepEqual([s.pooled.count, s.pooled.p50, s.excluded], [30, 11, []]);
  assert.ok(Math.abs(noiseFrom(w) - 2 / 11) < 1e-12);
});

test('a route failing half the time in one window is excluded, from the noise too', () => {
  const bad = route(500, { ok: 5, failed: 5, failRate: 0.5 });
  const w = windows({ list: route(10), add: route(1) }, { list: route(12), add: bad }, { list: route(11), add: route(90) });
  const s = summarize(w);
  assert.deepEqual([Object.keys(s.routes), s.excluded], [['list'], ['add']]);
  assert.ok(Math.abs(noiseFrom(w) - 2 / 11) < 1e-12);
});

test('noise needs two windows and a route with readings; script windows summarize to nothing', () => {
  assert.equal(noiseFrom(windows({ list: route(10) })), null);
  const script = [{ script: { exitCode: 0, seconds: 1 } }, { script: { exitCode: 0, seconds: 2 } }];
  assert.deepEqual(summarize(script), { routes: {}, pooled: null, excluded: [] });
  assert.equal(noiseFrom(script), null);
  const silent = route(10, { count: 0, ok: 0, p50: null, p95: null, p99: null });
  assert.equal(summarize(windows({ list: silent })).routes.list.p50, null);
  assert.equal(noiseFrom(windows({ list: silent }, { list: silent })), null);
});
