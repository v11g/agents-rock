import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { tmp, readJson } from './helpers.mjs';
import { aggregate } from '../lib/cpuprofile.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const LIB = join(HERE, '..', '..', 'assets', 'perf-lib');
const AGENT = join(LIB, 'perf-agent.cjs');
const APP = join(HERE, 'fixtures', 'node', 'app.cjs');
const MAPS = join(HERE, 'fixtures', 'node', 'maps');
const apps = [];
after(() => apps.forEach((p) => p.kill()));

const envFor = (dir, extra = {}) => ({ ...process.env, PERF_DIR: dir, NODE_OPTIONS: `--require ${AGENT}`, ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ls = (dir, ext) => readdirSync(dir).filter((f) => f.endsWith(ext)).sort();

// The app process; resolves once it printed "ready" (after its warmup).
function startApp(dir, extra) {
  const p = spawn(process.execPath, [APP], { env: envFor(dir, extra) });
  apps.push(p);
  return new Promise((resolve, reject) => {
    p.stdout.on('data', (d) => String(d).includes('ready') && resolve(p));
    p.on('exit', (code) => reject(new Error('app exited with ' + code)));
  });
}

// perf-ctl as the lab runs it: PERF_CTL=1 and an emptied NODE_OPTIONS unless a test passes one.
async function ctl(dir, cmd, extra = {}) {
  const env = { ...process.env, PERF_DIR: dir, PERF_CTL: '1', NODE_OPTIONS: '', ...extra };
  try {
    await promisify(execFile)(process.execPath, [join(LIB, 'perf-ctl.cjs'), cmd], { env });
    return 0;
  } catch (e) {
    return e.code;
  }
}

async function until(ok) {
  for (let i = 0; i < 100 && !ok(); i++) await sleep(50);
  assert.ok(ok(), 'condition never held');
}

const names = (dir, file) => readJson(join(dir, file)).nodes.map((n) => n.callFrame.functionName);

test('perf-ctl start waits for the acknowledgement', async () => {
  const dir = tmp();
  const started = ctl(dir, 'start');
  await sleep(300);
  assert.deepEqual(ls(dir, '.started'), []);
  const app = await startApp(dir);
  assert.equal(await started, 0);
  assert.deepEqual(ls(dir, '.started'), [`${app.pid}-0.started`]);
  assert.equal(readFileSync(join(dir, `${app.pid}-0.started`), 'utf8'), String(app.pid));
});

test('a control process with the inherited NODE_OPTIONS cannot acknowledge or block', async () => {
  const dir = tmp();
  const app = await startApp(dir);
  const inherited = { NODE_OPTIONS: `--require ${AGENT}` };
  assert.equal(await ctl(dir, 'start', inherited), 0);
  assert.equal(await ctl(dir, 'stop', inherited), 0);
  assert.deepEqual(ls(dir, '.started'), [`${app.pid}-0.started`]);
  assert.deepEqual(ls(dir, '.done'), [`${app.pid}-0.done`]);
});

test('stop ignores a started pid that has exited', async () => {
  const dir = tmp();
  const { pid } = spawnSync(process.execPath, ['-e', '']);
  writeFileSync(join(dir, `${pid}-0.started`), String(pid));
  const t0 = Date.now();
  assert.equal(await ctl(dir, 'stop'), 0);
  assert.ok(Date.now() - t0 < 5000);
});

test('a worker thread and the main thread keep separate profiles and stop waits for both', async () => {
  const dir = tmp();
  const app = await startApp(dir, { WORKER: '1' });
  assert.equal(await ctl(dir, 'start'), 0);
  await until(() => ls(dir, '.started').length === 2);
  await sleep(500);
  assert.equal(await ctl(dir, 'stop'), 0);
  assert.deepEqual(ls(dir, '.done'), [`${app.pid}-0.done`, `${app.pid}-1.done`]);
  for (const f of ls(dir, '.cpuprofile')) assert.ok(names(dir, f).includes('hot'), f);
});

test('a worker that exits after start does not block stop', async () => {
  const dir = tmp();
  const app = await startApp(dir, { WORKER: 'exit' });
  assert.equal(await ctl(dir, 'start'), 0);
  await until(() => existsSync(join(dir, `${app.pid}-1.gone`)));
  assert.equal(await ctl(dir, 'stop'), 0);
  assert.deepEqual(ls(dir, '.done'), [`${app.pid}-0.done`]);
});

test('a worker terminated by its parent after start does not block stop', async () => {
  const dir = tmp();
  const app = await startApp(dir, { WORKER: 'terminate' });
  assert.equal(await ctl(dir, 'start'), 0);
  await until(() => ls(dir, '.started').length === 2);
  await sleep(300);
  const t0 = Date.now();
  assert.equal(await ctl(dir, 'stop'), 0);
  assert.ok(Date.now() - t0 < 5000, 'stop took ' + (Date.now() - t0) + ' ms');
  assert.deepEqual(ls(dir, '.done'), [`${app.pid}-0.done`]);
});

test('perf-agent profiles only between start and stop', async () => {
  const dir = tmp();
  const app = await startApp(dir);
  assert.equal(await ctl(dir, 'start'), 0);
  await sleep(500);
  assert.equal(await ctl(dir, 'stop'), 0);
  const fns = names(dir, `${app.pid}-0.cpuprofile`);
  assert.ok(fns.includes('hot'));
  assert.ok(!fns.includes('warmup'));
});

test('a script writes its own duration to script-time.json, and a child that outlives it does not', async () => {
  const dir = tmp();
  const child = "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600)'], { stdio: 'ignore', detached: true }).unref();";
  const r = spawnSync(process.execPath, ['-e', `${child} const t = Date.now(); while (Date.now() - t < 200);`], { env: envFor(dir, { PERF_WINDOW: 'all' }) });
  assert.equal(r.status, 0, String(r.stderr));
  await sleep(900);
  const { seconds } = readJson(join(dir, 'script-time.json'));
  assert.ok(seconds >= 0.2 && seconds < 0.55, String(seconds));
});

test('perf-agent writes maps for built files', () => {
  const dir = tmp();
  const r = spawnSync(process.execPath, [join(MAPS, 'server.js')], { env: envFor(dir, { PERF_WINDOW: 'all' }) });
  assert.equal(r.status, 0, String(r.stderr));
  const key = ls(dir, '.done')[0].slice(0, -5);
  const maps = readJson(join(dir, key + '.maps.json'));
  const url = pathToFileURL(join(MAPS, 'server.js')).href;
  assert.equal(maps[url].mapUrl, url + '.map');
  assert.deepEqual(maps[url].map.sources, ['src/server.ts']);
  const ctx = { imageRoot: MAPS, projectFiles: new Set(['src/server.ts']), imageFiles: new Set(['server.js']) };
  const { rows } = aggregate([readJson(join(dir, key + '.cpuprofile'))], { ctx, maps });
  const busy = rows.find((x) => x.name === 'busy');
  assert.deepEqual([busy.file, busy.line, busy.built], ['src/server.ts', 1, false]);
});

test('PERF_WINDOW=time records the script duration and never profiles', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'start'), '');
  const code = 'const t = Date.now(); while (Date.now() - t < 300);';
  const r = spawnSync(process.execPath, ['-e', code], { env: envFor(dir, { PERF_WINDOW: 'time' }) });
  assert.equal(r.status, 0, String(r.stderr));
  assert.ok(readJson(join(dir, 'script-time.json')).seconds >= 0.3);
  assert.deepEqual(readdirSync(dir).sort(), ['script-time.json', 'start']);
});
