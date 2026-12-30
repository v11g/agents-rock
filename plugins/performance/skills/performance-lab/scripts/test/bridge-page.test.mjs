import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readTrial } from '../lib/trial-store.mjs';
import { until } from './remeasure-helpers.mjs';
import { trial } from './revision-helpers.mjs';
import { call, closeAll, served } from './bridge-helpers.mjs';

afterEach(closeAll);

test('a trial link opens the report on that trial', async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const r = await call(b, { path: `/r/${id}/trial/${n}` });
  assert.deepEqual([r.status, r.headers.location], [302, `/r/${id}/?t=${b.token}#t${n}`]);
  assert.equal((await call(b, { path: `/r/${id}/trial/9` })).status, 404);
});

test('the old chat and log fragments are gone', async () => {
  const { b, id, dir } = await served();
  const n = trial(dir, 'p1', 'x');
  const out = await Promise.all([`/r/${id}/trial/${n}/chat`, `/r/${id}/trial/${n}/log/1`].map((path) => call(b, { path })));
  assert.deepEqual(out.map((r) => r.status), [404, 404]);
});

test('the page closes a trial once; the page token and Origin guard it', async () => {
  const { b, id, dir, seen } = await served();
  const n = trial(dir, 'p1', 'x');
  const close = (o = {}) => call(b, { method: 'POST', path: `/r/${id}/api/trial/${n}/close`, ...o });
  const refused = await Promise.all([close({ token: null }), close({ token: b.control }), close({ headers: { origin: null } })]);
  assert.deepEqual(refused.map((r) => r.status), [403, 403, 403]);
  assert.equal(readTrial(dir, n).trial.closed, undefined);
  const r = await close();
  assert.deepEqual([r.status, JSON.parse(r.body), readTrial(dir, n).trial.closed], [200, { closed: n }, true]);
  assert.ok(seen.rebuilt.includes(dir), 'pages rebuilt');
  const again = await close();
  assert.deepEqual([again.status, JSON.parse(again.body)], [409, { error: 'the trial is closed' }]);
});

test('a chat message rebuilds the report, so the page shows it', async () => {
  const { b, id, dir, seen } = await served();
  const n = trial(dir, 'p1', 'x');
  const r = await call(b, { method: 'POST', path: `/r/${id}/api/trial/${n}/message`, body: { text: 'hello' } });
  assert.equal(r.status, 200);
  await until(() => seen.rebuilt.includes(dir));
  assert.ok(seen.rebuilt.includes(dir), 'pages rebuilt');
});
