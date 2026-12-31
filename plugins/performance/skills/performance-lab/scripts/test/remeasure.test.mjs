import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openSource, checkResponses, closeChild, restore } from '../lib/remeasure.mjs';
import { docker, withDocker } from '../lib/docker.mjs';
import { readJson } from './helpers.mjs';
import { at } from './up-helpers.mjs';
import { RESPONSES, childDir, parentRun, until } from './remeasure-helpers.mjs';

const ordered = (l, res) => res.map((re) => at(l, re)).every((i, n, a) => i >= 0 && (n === 0 || i > a[n - 1]));

test('remeasure replays seeds, checks responses, rechecks them on the reference image and always goes down', async () => {
  const { dir, source, lines, run } = parentRun();
  const seen = [];
  const child = await openSource(dir, source, { scale: 1, onRun: (id) => seen.push([id, lines().length]), log: (l) => seen.push(l) });
  const ref = await checkResponses(child, 'compose-ref.json');
  await closeChild(child);
  assert.deepEqual([seen[0], ref, child.responses], [[child.id, 0], RESPONSES, RESPONSES], 'onRun comes before any docker call');
  assert.ok(seen.some((l) => typeof l === 'string'), 'progress lines go to log');
  const l = lines();
  const down = new RegExp(`-p perf-\\w+-${child.id} --env-file empty.env down -v --remove-orphans$`);
  assert.ok(ordered(l, [/ run --rm -T --no-deps .* app seed\.js 5$/, /--seed \/loader-seed\.json$/, /--check \/workload\.json$/,
    /-f compose-ref\.json .*--force-recreate app$/, down]), l.join('\n'));
  assert.ok(l.findLastIndex((x) => /--check \/workload\.json$/.test(x)) > at(l, /compose-ref\.json/), 'checked again on the reference');
  const c = readJson(join(child.dir, 'run.json'));
  assert.deepEqual([c.trialOf, c.from, c.project, typeof c.endedAt], [run.id, run.id, source, 'string']);
  assert.equal(child.dir, childDir(dir, child.id));
});

test('a failing response check still goes down and opens no window', async () => {
  const { dir, source, lines } = parentRun([['--check /workload', 1, 'boom']]);
  let id;
  await assert.rejects(openSource(dir, source, { scale: 1, onRun: (x) => { id = x; } }), /response check failed/);
  const l = lines();
  assert.ok(at(l, new RegExp(`${id} --env-file empty.env down -v`)) > at(l, /--check/));
  assert.equal(at(l, /--force-recreate/), -1);
  assert.equal(typeof readJson(join(childDir(dir, id), 'run.json')).endedAt, 'string');
});

test('abort during a pending build waits for the docker CLI to exit before down', async () => {
  const hang = "note({ building: true }); await new Promise(() => { process.on('SIGINT', () => setTimeout(() => "
    + '{ note({ exited: Date.now() }); process.exit(130); }, 300)); setTimeout(() => {}, 60000); })';
  const { dir, source, log } = parentRun([['^build ', 0, '', hang]]);
  const ac = new AbortController();
  const pids = [];
  let id;
  const pending = openSource(dir, source, { scale: 1, signal: ac.signal, onSpawn: (p) => pids.push(p), onRun: (x) => { id = x; } });
  await until(() => log().some((c) => c.building));
  ac.abort();
  await assert.rejects(pending, (e) => /was cancelled/.test(e.message) && !/deadline/.test(e.message));
  const entries = log();
  const exited = entries.find((c) => c.exited)?.exited;
  assert.ok(exited <= Date.parse(readJson(join(childDir(dir, id), 'run.json')).endedAt), 'down after the CLI exited');
  assert.deepEqual(entries.slice(entries.findIndex((c) => c.exited)).filter((c) => c.args), [], 'no docker call after the abort');
  assert.ok(pids.length > 1 && pids.every((p) => { try { process.kill(p, 0); return false; } catch { return true; } }));
});

test('an aborted call reports aborted, a deadline reports timedOut', async () => {
  parentRun([['^hang', 0, '', 'await new Promise((r) => setTimeout(r, 5000))']]);
  const pre = await docker(['ps'], { signal: AbortSignal.abort() });
  const late = await docker(['hang'], { deadline: 100 });
  assert.deepEqual([pre.aborted, pre.timedOut, late.aborted, late.timedOut], [true, false, false, true]);
});

test('closeChild and restore go down even inside an aborted ambient signal', async () => {
  const { dir, source, lines } = parentRun();
  const child = await openSource(dir, source, { scale: 1 });
  const downs = () => lines().filter((l) => / down -v --remove-orphans$/.test(l)).length;
  await withDocker({ signal: AbortSignal.abort() }, () => closeChild(child));
  assert.equal(downs(), 1);
  await withDocker({ signal: AbortSignal.abort() }, () => restore(child.dir, []));
  assert.equal(downs(), 2);
});
