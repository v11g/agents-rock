import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newRun } from '../lib/lab.mjs';
import { applyConfig } from '../lib/config.mjs';
import { pythonLaunch, checkRequirements } from '../lib/launch.mjs';
import { setup, readJson, tmp } from './helpers.mjs';

const py = (command, env = {}) => ({ runtime: 'python', kind: 'script', command, env, services: [] });
const HINT = /run one worker as a module, e\.g\. python -m uvicorn app:app/;

test('gunicorn is rejected with the one-worker hint', () => {
  assert.throws(() => pythonLaunch(py(['gunicorn', 'app:app'])), HINT);
  assert.throws(() => pythonLaunch(py(['python', '-m', 'gunicorn', 'app:app'])), HINT);
  assert.throws(() => pythonLaunch(py(['uvicorn', 'app:app', '--workers', '4'])), HINT);
  assert.throws(() => pythonLaunch(py(['hypercorn', 'app:app', '-w=2'])), HINT);
  assert.deepEqual(pythonLaunch(py(['uvicorn', 'app:app', '--workers', '1'])),
    { module: 'uvicorn', args: ['app:app', '--workers', '1'] });
});

test('uvicorn app:app --reload is rejected', () => {
  assert.throws(() => pythonLaunch(py(['uvicorn', 'app:app', '--reload'])), HINT);
  assert.throws(() => pythonLaunch(py(['uvicorn', 'app:app', '--reload-dir=src'])), HINT);
  assert.throws(() => pythonLaunch(py(['uvicorn', 'app:app'], { UVICORN_RELOAD: 'true' })), HINT);
  assert.throws(() => pythonLaunch(py(['python', '-m', 'flask', 'run'], { FLASK_DEBUG: '1' })), HINT);
  assert.throws(() => pythonLaunch(py(['python', 'manage.py', 'runserver'], { DEBUG: 'True' })), HINT);
  assert.ok(pythonLaunch(py(['python', 'manage.py', 'migrate'], { DEBUG: 'True' })));
});

test('server and python commands become module or script launches', () => {
  const cases = [
    [['hypercorn', 'app:app'], { module: 'hypercorn', args: ['app:app'] }],
    [['waitress-serve', '--port=8080', 'app:app'], { module: 'waitress', args: ['--port=8080', 'app:app'] }],
    [['python', 'app.py', '--x'], { script: 'app.py', args: ['--x'] }],
    [['python3.12', '-m', 'pkg.main'], { module: 'pkg.main', args: [] }],
    [['/usr/local/bin/python', 'main.py'], { script: 'main.py', args: [] }],
  ];
  for (const [command, want] of cases) assert.deepEqual(pythonLaunch(py(command)), want);
  assert.throws(() => pythonLaunch(py(['node', 'x.js'])), /sandbox\.python/);
});

test('a declared sandbox.python needs exactly one of script and module', () => {
  const given = { ...py(['x']), python: { module: 'app', args: [] } };
  assert.deepEqual(pythonLaunch(given), given.python);
  assert.throws(() => pythonLaunch({ ...given, python: { module: 'a', script: 'b', args: [] } }), /exactly one/);
  assert.throws(() => pythonLaunch({ ...given, python: { args: [] } }), /exactly one/);
  assert.throws(() => pythonLaunch({ ...given, python: { module: 'a' } }), /args/);
});

test('a declared sandbox.python gets the same one-worker and reload checks', () => {
  const given = (python) => ({ ...py(['python']), python });
  assert.throws(() => pythonLaunch(given({ module: 'gunicorn', args: ['app:app'] })), HINT);
  assert.throws(() => pythonLaunch(given({ module: 'gunicorn.app.wsgiapp', args: ['app:app'] })), HINT);
  assert.throws(() => pythonLaunch(given({ module: 'uvicorn', args: ['app:app', '--reload'] })), HINT);
  assert.throws(() => pythonLaunch(given({ script: 'serve.py', args: ['--workers', '4'] })), HINT);
});

test('requirement lines must be plain name[extras] specifier', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'more.txt'), 'pydantic~=2.5\n');
  const good = 'flask==3.0.0\nrequests[socks]>=2,<3 ; python_version >= "3.8"\n# note\n\nuvicorn  # server\n-r more.txt\n';
  writeFileSync(join(dir, 'requirements.txt'), good);
  checkRequirements(dir);
  const bad = ['-e .', 'git+https://github.com/a/b.git', 'pkg @ https://example.com/pkg.whl', '--index-url https://evil',
    '-f https://x', './local/pkg', '-r ../outside.txt'];
  for (const line of bad) {
    writeFileSync(join(dir, 'requirements.txt'), `flask\n${line}\n`);
    assert.throws(() => checkRequirements(dir), (e) => e.message.includes(line), line);
  }
  assert.doesNotThrow(() => checkRequirements(tmp()));
});

test('config stores the python launch and rejects a bad requirement', () => {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  writeFileSync(join(dir, 'sandbox.json'), JSON.stringify(py(['uvicorn', 'app:app'])));
  writeFileSync(join(dir, 'workload.json'), JSON.stringify({ target: 'http://app:8000', seconds: 1, clients: 1,
    requests: [{ name: 'a', method: 'GET', path: '/', weight: 1 }] }));
  applyConfig(dir);
  assert.deepEqual(readJson(join(dir, 'scenario.json')).sandbox.python, { module: 'uvicorn', args: ['app:app'] });
  writeFileSync(join(project, 'requirements.txt'), '-e git+https://x/y.git\n');
  assert.throws(() => applyConfig(dir), /-e git\+https/);
});

test('flask --debug run is rejected (its reloader child escapes the sampler)', () => {
  assert.throws(() => pythonLaunch(py(['flask', '--debug', 'run'])), HINT);
  assert.throws(() => pythonLaunch(py(['python', '-m', 'flask', '--debug', 'run'])), HINT);
  assert.ok(pythonLaunch(py(['python', '-m', 'flask', 'run'])));
});
