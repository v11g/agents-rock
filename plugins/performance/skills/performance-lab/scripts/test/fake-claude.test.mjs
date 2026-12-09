import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmp } from './helpers.mjs';

const FX = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'trial');
const run = (cwd, args, input) => spawnSync(process.execPath, [join(FX, 'fake-claude.mjs'), '-p', ...args], { cwd, input, encoding: 'utf8' });

test('stream mode prints the saved stream and appends to the EDIT: file', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'a.js'), 'const a = 1;\n');
  const r = run(dir, ['--output-format', 'stream-json', '--verbose'], 'Speed it up.\nEDIT: a.js\n');
  assert.equal(r.status, 0);
  assert.equal(r.stdout, readFileSync(join(FX, 'edit-stream.jsonl'), 'utf8'));
  assert.equal(readFileSync(join(dir, 'a.js'), 'utf8'), 'const a = 1;\n// perf trial\n');
});

test('json mode echoes the message with the session id', () => {
  const r = run(tmp(), ['--output-format', 'json', '--resume', 'abc'], 'hello there');
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), { type: 'result', result: 'hello there', session_id: 'abc' });
});

test('json mode runs the revise command line after REVISE first', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'bridge.mjs'), "import { writeFileSync } from 'node:fs';\nwriteFileSync('revised', process.argv.slice(2).join(' '));\n");
  const r = run(dir, ['--output-format', 'json', '--session-id', 'u1'], 'try again REVISE node ' + join(dir, 'bridge.mjs') + ' revise 3 x');
  assert.equal(r.status, 0);
  assert.equal(readFileSync(join(dir, 'revised'), 'utf8'), 'revise 3 x');
  assert.match(JSON.parse(r.stdout).result, /try again/);
});

test('FAIL in the input exits 1 with boom on stderr', () => {
  const dir = tmp();
  const r = run(dir, ['--output-format', 'json'], 'please FAIL');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /boom/);
  assert.ok(!existsSync(join(dir, 'revised')));
});
