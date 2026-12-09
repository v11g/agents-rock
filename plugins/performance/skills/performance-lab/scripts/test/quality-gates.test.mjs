import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkFile } from './gates-check.mjs';

const SKILL = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const authored = (f) => /\.(mjs|cjs|py)$/.test(f) && !f.includes('fixtures') && !f.includes('node_modules');

test('every authored file in the skill meets the quality gates', () => {
  const files = readdirSync(SKILL, { recursive: true }).filter(authored);
  const bad = files.flatMap((f) => checkFile(f, readFileSync(join(SKILL, f), 'utf8')));
  assert.ok(files.length > 0);
  assert.deepEqual(bad, []);
});

test('the checker flags long, wide, deep and crowded JS', () => {
  const body = '  const a = 1;\n'.repeat(21);
  const deep = 'function d() {\n  if (a) {\n    if (b) {\n      if (c) {\n        x();\n      }\n    }\n  }\n}\n';
  const many = Array.from({ length: 11 }, (_, i) => `function f${i}() {}\n`).join('');
  const out = [
    checkFile('a.mjs', `function long() {\n${body}}\n`),
    checkFile('b.mjs', 'function wide(a, b, c, d) {\n  return a;\n}\n'),
    checkFile('c.mjs', deep),
    checkFile('d.mjs', many),
    checkFile('e.mjs', 'x\n'.repeat(201)),
  ].map((v) => v.join('|'));
  assert.match(out[0], /a\.mjs:1: .*lines/);
  assert.match(out[1], /b\.mjs:1: .*params/);
  assert.match(out[2], /c\.mjs:1: .*nesting/);
  assert.match(out[3], /d\.mjs:.*functions/);
  assert.match(out[4], /e\.mjs:.*200/);
});

test('the checker counts named arrows but not callbacks, and ignores strings', () => {
  const cb = Array.from({ length: 12 }, () => 'run(() => { go(); });\n').join('');
  const named = Array.from({ length: 11 }, (_, i) => `const f${i} = (x) => x;\n`).join('');
  assert.deepEqual(checkFile('cb.mjs', cb), []);
  assert.deepEqual(checkFile('s.mjs', "const s = 'function z(a,b,c,d) {';\n// function y(a,b,c,d) {\n"), []);
  assert.match(checkFile('n.mjs', named).join('|'), /functions/);
});

test('the checker measures Python defs by indent', () => {
  const deep = 'def f(a):\n    if a:\n        for i in a:\n            if i:\n                pass\n';
  const wide = 'def g(a, b, c, d):\n    return a\n';
  assert.match(checkFile('d.py', deep).join('|'), /d\.py:1: .*nesting/);
  assert.match(checkFile('w.py', wide).join('|'), /w\.py:1: .*params/);
  assert.deepEqual(checkFile('ok.py', 'def h(a):\n    return a\n\nx = 1\n'), []);
  assert.match(checkFile('l.py', 'def k():\n' + '    x = 1\n'.repeat(21)).join('|'), /lines/);
});
