import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmp, readJson } from './helpers.mjs';
import { mapFrame } from '../lib/sourcemap.mjs';

const AGENT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'assets', 'perf-lib', 'perf-agent.cjs');
const BUSY = 'function work() {\n  const t = Date.now();\n  while (Date.now() - t < 200);\n}\nwork();\n';
// Generated line 1 maps to source line 5 (VLQ "AAIA": col 0, source 0, line +4, col 0).
const MAP = (sources) => ({ version: 3, sources, names: [], mappings: 'AAIA' });

// Runs build/a.js under the agent for the whole script; returns the generated URL and the maps it wrote.
function profileScript(root, mapRef) {
  const script = join(root, 'build', 'a.js');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, BUSY + '//# sourceMappingURL=' + mapRef + '\n');
  const out = join(root, 'perf');
  mkdirSync(out);
  const env = { ...process.env, PERF_DIR: out, PERF_WINDOW: 'all', NODE_OPTIONS: '--require ' + AGENT };
  const r = spawnSync(process.execPath, [script], { env });
  assert.equal(r.status, 0, String(r.stderr));
  const maps = readJson(join(out, readdirSync(out).find((f) => f.endsWith('.maps.json'))));
  return { url: pathToFileURL(script).href, maps };
}

test('a map in another directory resolves its sources', () => {
  const root = tmp();
  mkdirSync(join(root, 'maps'));
  writeFileSync(join(root, 'maps', 'a.js.map'), JSON.stringify(MAP(['../src/a.ts'])));
  const { url, maps } = profileScript(root, '../maps/a.js.map');
  assert.equal(maps[url].mapUrl, pathToFileURL(join(root, 'maps', 'a.js.map')).href);
  const hit = mapFrame({ file: url, line: 1, column: 13 }, maps[url]);
  assert.deepEqual(hit, { file: pathToFileURL(join(root, 'src', 'a.ts')).href, line: 5 });
});

test('an inline map resolves', () => {
  const root = tmp();
  const data = Buffer.from(JSON.stringify(MAP(['a.ts']))).toString('base64');
  const { url, maps } = profileScript(root, 'data:application/json;charset=utf-8;base64,' + data);
  assert.equal(maps[url].mapUrl, url);
  const hit = mapFrame({ file: url, line: 1, column: 13 }, maps[url]);
  assert.deepEqual(hit, { file: pathToFileURL(join(root, 'build', 'a.ts')).href, line: 5 });
});

test('mapFrame resolves line and column among several segments on one line', () => {
  // Line 1: col 0 -> line 1, col 10 -> line 3, col 20 -> line 5. Line 2: col 4 -> line 7.
  const entry = { mapUrl: 'file:///app/out/x.js.map', map: { version: 3, sources: ['x.ts'], mappings: 'AAAA,UAEA,UAEA;IAEA' } };
  const at = (line, column) => mapFrame({ file: 'file:///app/out/x.js', line, column }, entry).line;
  assert.deepEqual([at(1, 5), at(1, 10), at(1, 15), at(1, 99), at(2, 2), at(2, 4)], [1, 3, 3, 5, 5, 7]);
  assert.equal(mapFrame({ file: 'file:///app/out/x.js', line: 1, column: 0 }, entry).file, 'file:///app/out/x.ts');
});

test('mapFrame resolves sources outside the build folder via sourceRoot', () => {
  const map = { version: 3, sourceRoot: '../', sources: ['src/server.ts'], mappings: 'AAAA' };
  const hit = mapFrame({ file: 'file:///app/build/server.js', line: 1, column: 3 }, { mapUrl: 'file:///app/build/server.js.map', map });
  assert.deepEqual(hit, { file: 'file:///app/src/server.ts', line: 1 });
});

test('a source that is not a file keeps the generated frame', () => {
  const map = { version: 3, sources: ['webpack:///./src/x.ts'], mappings: 'AAIA' };
  const hit = mapFrame({ file: 'file:///app/out/main.js', line: 1, column: 3 }, { mapUrl: 'file:///app/out/main.js.map', map });
  assert.deepEqual(hit, { file: 'file:///app/out/main.js', line: 1 });
});

test('a frame without a map is unchanged', () => {
  assert.deepEqual(mapFrame({ file: 'file:///app/a.js', line: 3, column: 1 }, undefined), { file: 'file:///app/a.js', line: 3 });
});
