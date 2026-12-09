import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefFor } from '../lib/brief.mjs';

const P = { id: 'p1', title: 'Cache the item list', change: { kind: 'cache' }, where: [{ file: 'src/items.js', line: 42 }, { file: 'src/db.js' }],
  evidence: [{ ref: 'fn:10:src/items.js:42', note: 'listItems is 31% of CPU' }, { ref: 'endpoint:10:list' }], check: 'GET /items p95 drops' };
const T = { n: 3, scale: 10, target: 'list' };

test('brief carries where, evidence, check and the rules', () => {
  const md = briefFor(P, T);
  for (const s of ['# Cache the item list', 'cache', 'src/items.js:42', 'src/db.js', 'listItems is 31% of CPU', 'endpoint:10:list',
    'GET /items p95 drops', 'list']) assert.ok(md.includes(s), s);
  for (const re of [/change only what/i, /current stack/i, /no dependenc/i, /no new files? unless/i, /do not run anything/i]) assert.match(md, re);
  assert.ok(!md.includes('undefined'));
  assert.ok(!/request/i.test(md), 'v1 carries no human text');
});

test('a later revision carries the human text', () => {
  const md = briefFor({ ...P, check: undefined, change: undefined }, T, 'Use a Map, not an object.');
  assert.match(md, /Use a Map, not an object\./);
  assert.ok(!md.includes('undefined'));
});
