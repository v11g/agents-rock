import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeEnv, appEnv } from '../lib/env.mjs';

const names = ['app', 'loader', 'db'];
const node = { runtime: 'node', kind: 'server', command: ['node', 'a.js'], env: {},
  services: [{ name: 'db', image: 'postgres:16', env: { POSTGRES_PASSWORD: 'pw' } }] };

test('safeEnv blocks outside URLs, keeps service URLs', () => {
  const input = { DATABASE_URL: 'postgres://u:pw@db:5432/x', STRIPE: 'https://api.stripe.com/v1', PLAIN: 'hello' };
  const { env, blocked } = safeEnv(input, names);
  assert.equal(env.DATABASE_URL, 'postgres://u:pw@db:5432/x');
  assert.equal(env.STRIPE, 'http://blocked.invalid');
  assert.equal(env.PLAIN, 'hello');
  assert.deepEqual(blocked, ['STRIPE']);
});

test('safeEnv replaces secrets except service credentials the agent set', () => {
  const { env, blocked } = safeEnv({ STRIPE_SECRET: 'sk', DB_PASSWORD: 'pw', api_token: 't' }, names, ['pw']);
  assert.deepEqual(env, { STRIPE_SECRET: 'perf-lab-dummy', DB_PASSWORD: 'pw', api_token: 'perf-lab-dummy' });
  assert.deepEqual(blocked, ['STRIPE_SECRET', 'api_token']);
});

test('safeEnv flags inherited image env', () => {
  const imageEnv = ['PATH=/usr/bin', 'SENTRY_DSN=https://o1.ingest.sentry.io/1', 'GH_TOKEN=abc=='];
  const { env, blocked } = appEnv(node, imageEnv, names);
  assert.equal(env.SENTRY_DSN, 'http://blocked.invalid');
  assert.equal(env.GH_TOKEN, 'perf-lab-dummy');
  assert.equal(env.PATH, undefined);
  assert.deepEqual(blocked.sort(), ['GH_TOKEN', 'SENTRY_DSN']);
});

test('sandbox env wins over inherited env and runtime defaults apply', () => {
  const own = appEnv({ ...node, env: { GH_TOKEN: 'pw', NODE_ENV: 'test' } }, ['GH_TOKEN=abc'], names);
  assert.equal(own.env.GH_TOKEN, 'pw');
  assert.deepEqual(own.blocked, []);
  assert.equal(own.env.NODE_ENV, 'test');
  assert.equal(appEnv(node, [], names).env.NODE_ENV, 'production');
  const py = appEnv({ ...node, runtime: 'python' }, ['NODE_OPTIONS=--inspect'], names);
  assert.equal(py.env.DEBUG, 'False');
  assert.equal(py.env.NODE_OPTIONS, undefined);
});

test('NODE_OPTIONS keeps the inherited value', () => {
  const { env, stripped } = appEnv(node, ['NODE_OPTIONS=--require ./instrumentation.cjs --max-old-space-size=512'], names);
  assert.equal(env.NODE_OPTIONS, '--require ./instrumentation.cjs --max-old-space-size=512 --require /perf-lib/perf-agent.cjs');
  assert.deepEqual(stripped, []);
  assert.equal(appEnv(node, [], names).env.NODE_OPTIONS, '--require /perf-lib/perf-agent.cjs');
});

test('inherited inspector and profiler flags are stripped and reported', () => {
  const flags = '--inspect=0.0.0.0:9229 --debug-port=1 --cpu-prof --cpu-prof-dir=/x --heap-prof --prof --perf-basic-prof --import ./otel.mjs';
  const { env, stripped } = appEnv(node, [`NODE_OPTIONS=${flags}`], names);
  assert.equal(env.NODE_OPTIONS, '--import ./otel.mjs --require /perf-lib/perf-agent.cjs');
  assert.deepEqual(stripped, flags.split(' ').slice(0, 7));
});
