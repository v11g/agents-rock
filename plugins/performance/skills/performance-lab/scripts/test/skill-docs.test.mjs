import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cli } from './helpers.mjs';
import { cli as bridge } from './bridge-helpers.mjs';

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

test('every lab.mjs subcommand in the usage text is documented', () => {
  const commands = [...cli().err.matchAll(/(?:lab\.mjs |\| )([a-z][\w-]*)/g)].map((m) => m[1]);
  assert.ok(commands.length >= 10, commands.join());
  const text = docs().map(read).join('\n');
  for (const cmd of commands) assert.match(text, new RegExp('(lab\\.mjs |/ `)' + cmd + '\\b'), cmd);
});

test('skill docs list every bridge command', async () => {
  const usage = (await bridge([])).err;
  const used = new Set(docs().flatMap((f) => [...read(f).matchAll(/bridge\.mjs ([a-z][\w-]*)/g)].map((m) => m[1])));
  for (const cmd of ['start', 'stop', 'try', 'revise', 'close']) assert.ok(used.has(cmd), cmd + ' is not documented');
  for (const cmd of used) assert.match(usage, new RegExp('(bridge\\.mjs | \\| )' + cmd + ' ', 'm'), cmd);
  assert.match(read('steps/trials.md'), /Claude Code/);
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
