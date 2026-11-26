import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cli } from './helpers.mjs';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => readFileSync(join(SKILL, rel), 'utf8');
const docs = () => ['SKILL.md', ...['steps', 'references'].flatMap((d) => readdirSync(join(SKILL, d)).map((f) => d + '/' + f))];

test('SKILL.md has name and description', () => {
  const text = read('SKILL.md');
  assert.match(text, /^---\nname: performance-lab\ndescription: .*slow.*p95.*bottleneck.*\n---\n/s);
  assert.ok(text.split('\n').length < 120);
});

test('every file SKILL.md names exists', () => {
  const named = [...read('SKILL.md').matchAll(/\b((?:steps|references)\/[\w.-]+\.md)/g)].map((m) => m[1]);
  assert.ok(named.length >= 6);
  for (const f of named) assert.ok(existsSync(join(SKILL, f)), f);
});

test('every lab.mjs subcommand named in the docs exists in the dispatcher', () => {
  const usage = cli().err;
  const used = docs().flatMap((f) => [...read(f).matchAll(/lab\.mjs ([a-z][\w-]*)/g)].map((m) => m[1]));
  assert.ok(new Set(used).size >= 10);
  for (const cmd of used) assert.match(usage, new RegExp('(lab\\.mjs |\\| )' + cmd + '( |$)', 'm'), cmd);
});

test('the documented sequence runs config before up', () => {
  const text = read('steps/profile.md');
  const at = (cmd) => text.indexOf('lab.mjs ' + cmd);
  const order = ['init', 'config', 'up', 'seed-record', 'profile', 'down'].map(at);
  assert.ok(order.every((n) => n >= 0), order.join());
  assert.deepEqual([...order].sort((a, b) => a - b), order);
});

test('credits names both sources and their licences', () => {
  const text = read('references/credits.md');
  for (const word of ['fast-anything', 'borghei', 'MIT', 'Commons Clause']) assert.ok(text.includes(word), word);
});
