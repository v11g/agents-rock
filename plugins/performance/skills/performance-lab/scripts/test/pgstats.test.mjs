import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PG_RESET, PG_QUERY, parsePg, queryShares } from '../lib/pgstats.mjs';

test('SQL constants match the contract', () => {
  assert.equal(PG_RESET, 'SELECT pg_stat_statements_reset()');
  assert.match(PG_QUERY, /pg_stat_statements WHERE query NOT ILIKE '%pg_stat_statements%' ORDER BY total_exec_time DESC LIMIT 20/);
});

test('parsePg reads queries with tabs, newlines and quotes', () => {
  const q = "SELECT\t'a\"b'\nFROM t";
  const out = parsePg(JSON.stringify([{ query: q, calls: 2, total_exec_time: 3.5, mean_exec_time: 1.75, rows: 4 }]) + '\n');
  assert.deepEqual(out, [{ query: q, calls: 2, totalMs: 3.5, meanMs: 1.75, rows: 4 }]);
});

const EPS = [{ ok: 300, latencySumMs: 600 }, { ok: 200, latencySumMs: 400 }];

test('query share uses summed request time and is labelled diagnostic', () => {
  const [q] = queryShares([{ query: 'x', calls: 10, totalMs: 250 }], EPS);
  assert.equal(q.share, 0.25);
  assert.equal(q.diagnostic, true);
});

test('callsPerRequest flags N+1', () => {
  const [q] = queryShares([{ query: 'x', calls: 5500, totalMs: 1 }], [{ ok: 500, latencySumMs: 10 }]);
  assert.equal(q.callsPerRequest, 11);
});

test('zero endpoints or no successful request give null ratios, never NaN or Infinity', () => {
  const q = [{ query: 'q', calls: 3, totalMs: 9 }];
  for (const endpoints of [[], [{ latencySumMs: 0, ok: 0 }]]) {
    assert.deepEqual(queryShares(q, endpoints).map((x) => [x.share, x.callsPerRequest]), [[null, null]]);
  }
});

test('unreadable psql output says what it got', () => {
  assert.throws(() => parsePg(''), /cannot read query stats from psql: ""/);
  assert.throws(() => parsePg('ERROR: relation does not exist'), /psql: "ERROR: relation/);
});
