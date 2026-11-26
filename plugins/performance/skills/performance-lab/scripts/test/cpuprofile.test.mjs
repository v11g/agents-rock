import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from './helpers.mjs';
import { aggregate } from '../lib/cpuprofile.mjs';

const PROFILE = readJson(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'node', 'two.cpuprofile'));
const ctx = (extra = {}) => ({ imageRoot: '/app', projectFiles: new Set(['src/a.js', 'src/b.js']), imageFiles: new Set(), ...extra });
const ms = (x) => Math.round(x * 1e6) / 1e3;
const row = (out, name) => out.rows.find((r) => r.name === name);
const times = (r) => [ms(r.self), ms(r.total)];

// Two functions in out/x.js (lines 1 and 2) whose map sends them to two different source files.
const BUILT = {
  nodes: [
    { id: 1, callFrame: { functionName: '(root)', url: '', lineNumber: 0, columnNumber: 0 }, children: [2, 3] },
    { id: 2, callFrame: { functionName: 'order', url: 'file:///app/out/x.js', lineNumber: 0, columnNumber: 9 }, children: [] },
    { id: 3, callFrame: { functionName: 'other', url: 'file:///app/out/x.js', lineNumber: 1, columnNumber: 9 }, children: [] },
  ],
  samples: [2, 3], timeDeltas: [1000, 1000],
};
const MAPS = { 'file:///app/out/x.js': { mapUrl: 'file:///app/out/x.js.map',
  map: { version: 3, sourceRoot: '../', sources: ['src/orders/x.ts', 'src/other.ts'], mappings: 'AAAA;ACAA' } } };

test('self and total per function', () => {
  const out = aggregate([PROFILE], { ctx: ctx() });
  assert.equal(ms(out.cpuSeconds), 6, 'idle samples are not CPU time');
  assert.deepEqual(times(row(out, 'main')), [1, 6]);
  assert.deepEqual(times(row(out, 'helper')), [1, 2]);
  assert.deepEqual([row(out, 'helper').file, row(out, 'helper').line], ['src/b.js', 10]);
});

test('recursion counted once in total', () => {
  assert.deepEqual(times(row(aggregate([PROFILE], { ctx: ctx() }), 'rec')), [2, 2]);
});

test('node_modules and internal frames dropped', () => {
  const out = aggregate([PROFILE], { ctx: ctx() });
  assert.deepEqual(out.rows.map((r) => r.name).sort(), ['helper', 'main', 'rec']);
});

test('scope applies to mapped paths', () => {
  const projectFiles = new Set(['src/orders/x.ts', 'src/other.ts']);
  const out = aggregate([BUILT], { ctx: ctx({ projectFiles, scope: 'src/orders' }), maps: MAPS });
  assert.deepEqual(out.rows.map((r) => [r.name, r.file, r.line, r.built]), [['order', 'src/orders/x.ts', 1, false]]);
  assert.equal(out.unmapped, false);
});

test('two profiles are summed', () => {
  const out = aggregate([PROFILE, PROFILE], { ctx: ctx() });
  assert.equal(ms(out.cpuSeconds), 12);
  assert.deepEqual(times(row(out, 'main')), [2, 12]);
});

test('rows found only in the image carry built and set unmapped', () => {
  const out = aggregate([BUILT], { ctx: ctx({ imageFiles: new Set(['out/x.js']) }) });
  assert.deepEqual(out.rows.map((r) => [r.name, r.file, r.built]), [['order', 'out/x.js', true], ['other', 'out/x.js', true]]);
  assert.equal(out.unmapped, true);
  assert.equal(aggregate([PROFILE], { ctx: ctx() }).unmapped, false);
});
