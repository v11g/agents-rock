import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { stageProject } from '../lib/stage.mjs';
import { tmp } from './helpers.mjs';

function project(files, name = 'proj') {
  const dir = join(tmp(), name);
  mkdirSync(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const dest = () => join(tmp(), 'src');
const copied = (out) => readdirSync(out, { recursive: true }).filter((f) => statSync(join(out, f)).isFile()).sort();
const LISTED = ['.env', '.env.local', '.npmrc', '.yarnrc.yml', '.pypirc', '.netrc', '.git-credentials', 'certs/a.pem',
  'KEY.PEM', 'a.key', 'a.p12', 'a.pfx', 'id_rsa', 'id_ed25519.pub', 'gcp-credentials.json', 'my-service-account.json',
  'infra/x.tfstate', '.aws/config', 'home/.ssh/known_hosts'];
// Built from parts so this file never holds a whole token.
const DETECTED = [['AKIA', 'ABCDEFGHIJKLMNOP'], ['-----BEGIN RSA ', 'PRIVATE KEY-----'], ['sk_', 'live_', 'a'.repeat(24)],
  ['xox', 'b-1234567890-abc'], ['gh', 'p_', 'A'.repeat(36)], ['//registry.npmjs.org/', ':_authToken=abc'],
  ['AI', 'za', 'B'.repeat(35)], ['"type"', ': "service_account"']].map((p) => p.join(''));
const where = (i) => (i % 2 ? `config/c${i}.yml` : `src/s${i}.js`);

test('credential audit leaves out every listed file name, also as a symlink target', async () => {
  const dir = project(Object.fromEntries([...LISTED, 'app.js'].map((f) => [f, 'x\n'])));
  symlinkSync('certs/a.pem', join(dir, 'cert-link.txt'));
  const out = dest();
  const r = await stageProject(dir, out);
  assert.deepEqual(copied(out), ['app.js']);
  assert.deepEqual([r.files, r.staged], [1, ['app.js']]);
  assert.deepEqual(r.excluded.sort(), [...LISTED, 'cert-link.txt'].sort());
});

test('each content detector stops the run before any build and redacts the match', async () => {
  const files = { 'ok.js': 'fine\n' };
  DETECTED.forEach((s, i) => { files[where(i)] = `line one\nvalue: ${s}\n`; });
  const out = dest();
  const err = await stageProject(project(files), out).then(() => null, (e) => e);
  assert.ok(err instanceof Error);
  assert.match(err.message, /sandbox\.exclude/);
  for (const [i, s] of DETECTED.entries()) {
    assert.ok(err.message.includes(`${where(i)}:2: ${s.slice(0, 4)}…`), where(i));
    assert.ok(!err.message.includes(s));
    assert.equal(existsSync(join(out, where(i))), false);
  }
});

test('a symlink to a file outside the project is skipped', async () => {
  const outside = join(tmp(), 'secret.txt');
  writeFileSync(outside, 'x');
  const dir = project({ 'a.js': 'one' });
  symlinkSync(outside, join(dir, 'leak.txt'));
  symlinkSync('a.js', join(dir, 'alias.js'));
  const out = dest();
  const r = await stageProject(dir, out);
  assert.deepEqual(r.excluded, ['leak.txt']);
  assert.equal(readFileSync(join(out, 'alias.js'), 'utf8'), 'one');
  assert.equal(statSync(join(out, 'alias.js')).isFile(), true);
});

test('a symlink to an excluded .env is skipped', async () => {
  const dir = project({ '.env': 'A=1', 'a.js': 'x' });
  symlinkSync('.env', join(dir, 'settings.txt'));
  const out = dest();
  const r = await stageProject(dir, out);
  assert.deepEqual(r.excluded.sort(), ['.env', 'settings.txt']);
  assert.deepEqual(copied(out), ['a.js']);
});

test('staging copies a project whose path has spaces', async () => {
  const dir = project({ 'src/my file.js': 'x' }, 'my project');
  const out = join(tmp(), 'run dir', 'src');
  const r = await stageProject(dir, out);
  assert.equal(r.files, 1);
  assert.equal(readFileSync(join(out, 'src', 'my file.js'), 'utf8'), 'x');
});

test('staging leaves out .env and ignored files', async () => {
  const dir = project({ '.gitignore': 'ignored.log\nnode_modules/\n', '.env': 'A=1', 'ignored.log': 'x',
    'node_modules/x/index.js': 'x', 'app.js': 'x', 'untracked.js': 'x' });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  spawnSync('git', ['add', 'app.js', '.gitignore'], { cwd: dir });
  const out = dest();
  const r = await stageProject(dir, out);
  assert.deepEqual(copied(out), ['.gitignore', 'app.js', 'untracked.js']);
  assert.deepEqual(r.excluded, ['.env']);
});

test('sandbox.exclude is applied and executable bits survive', async () => {
  const dir = project({ 'fixtures/big.sql': 'x', 'run.sh': '#!/bin/sh\n' });
  chmodSync(join(dir, 'run.sh'), 0o755);
  const out = dest();
  const r = await stageProject(dir, out, ['fixtures/**']);
  assert.deepEqual(r.excluded, ['fixtures/big.sql']);
  assert.equal(statSync(join(out, 'run.sh')).mode & 0o111, 0o111);
});

test('a non-git project skips node_modules, .git and .venv', async () => {
  const dir = project({ 'node_modules/a.js': 'x', '.venv/b.py': 'x', '.git/config': 'x', 'app.py': 'x' });
  const out = dest();
  assert.equal((await stageProject(dir, out)).files, 1);
  assert.deepEqual(copied(out), ['app.py']);
});
