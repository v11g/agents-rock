import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deliver } from '../lib/chat.mjs';
import { serveBridge } from '../lib/bridge-serve.mjs';
import { closeTrial, enqueue, makeJobs, stopAll } from '../lib/bridge-jobs.mjs';
import { restore } from '../lib/bridge-restore.mjs';
import { addMessage, addRequest, requestsOf } from '../lib/trial-inbox.mjs';
import { gitState } from '../lib/git.mjs';
import { record, writeInside } from '../lib/lab.mjs';
import { pidRecord, startTime } from '../lib/pids.mjs';
import { readTrial } from '../lib/trial-store.mjs';
import { tmp } from './helpers.mjs';
import { until } from './remeasure-helpers.mjs';
import { rev, trial, trialRun } from './revision-helpers.mjs';

const BRIDGE = fileURLToPath(new URL('../bridge.mjs', import.meta.url));
// The fake claude behind a spy that logs each call's argv and cwd.
const SPY = join(tmp(), 'claude.mjs');
writeFileSync(SPY, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.PERF_SPY_LOG, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
await import(${JSON.stringify(pathToFileURL(process.env.PERF_CLAUDE_BIN).href)});
`, { mode: 0o755 });
process.env.PERF_CLAUDE_BIN = SPY;

const NOOP = () => {};
const calls = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

const bridge = () => ({ work: makeJobs({ rebuild: NOOP }), hub: { send: NOOP } });

function setup(brief = 'x') {
  const r = trialRun();
  process.env.PERF_SPY_LOG = join(r.root, 'calls.jsonl');
  const s = { r, dir: r.dir, n: trial(r.dir, 'p1', brief), b: bridge() };
  s.calls = () => calls(process.env.PERF_SPY_LOG);
  s.msgs = () => readTrial(s.dir, s.n).chat.messages;
  s.say = (...texts) => { texts.forEach((t) => addMessage(s.dir, s.n, t)); return deliver(s.b, s.dir, s.n); };
  s.revise = (from, text) => `REVISE node ${BRIDGE} revise ${s.dir} ${s.n} --from ${from} --brief-text ${text}`;
  return s;
}
const flag = (call, name) => call.args[call.args.indexOf(name) + 1];

test('a message gets one reply and keeps order', { timeout: 30e3 }, async () => {
  const s = setup();
  [1, 2].forEach((i) => addMessage(s.dir, s.n, `m${i}`));
  await Promise.all([deliver(s.b, s.dir, s.n), deliver(s.b, s.dir, s.n)]);
  assert.deepEqual(s.msgs().map((m) => [m.from, m.text, m.status]),
    [['human', 'm1', 'answered'], ['agent', 'm1', undefined], ['human', 'm2', 'answered'], ['agent', 'm2', undefined]]);
  assert.equal(s.calls().length, 2);
  assert.equal(s.b.work.chats.size, 0);
});

test('a stored reply or failure is rebuilt into the report even when its requests fail', { timeout: 30e3 }, async () => {
  const s = setup();
  const seen = [];
  s.b.work.hooks.rebuild = () => seen.push(s.msgs()[0].status);
  addRequest(s.dir, s.n, { from: 'baseline', brief: 'y' });
  rmSync(join(s.dir, 'data.json'));
  await s.say('hi');
  assert.ok(seen.length && seen.at(-1) === s.msgs()[0].status, `rebuilt with ${seen}`);
});

test('chat resumes the same session', { timeout: 30e3 }, async () => {
  const s = setup();
  await s.say('one');
  await s.say('two');
  const [a, b] = s.calls();
  assert.ok(flag(a, '--session-id') && !a.args.includes('--resume'));
  assert.equal(flag(b, '--resume'), flag(a, '--session-id'));
  assert.equal(readTrial(s.dir, s.n).chat.session, flag(a, '--session-id'));
});

test('chat runs in the run\'s baseline worktree at the project path', { timeout: 30e3 }, async () => {
  const s = setup();
  mkdirSync(join(s.r.project, 'sub'));
  writeFileSync(join(s.r.project, 'sub', 'a.js'), '1\n');
  s.r.sh('add', '-A');
  s.r.sh('commit', '-qm', 'sub');
  record(s.dir, { git: { ...gitState(s.r.project), rel: 'sub' } });
  await s.say('hi');
  const [c] = s.calls();
  const id = readTrial(s.dir, s.n).trial && JSON.parse(readFileSync(join(s.dir, 'run.json'), 'utf8')).id;
  assert.equal(c.cwd, join(dirname(dirname(s.dir)), 'wt', `${id}-baseline`, 'sub'));
  assert.deepEqual([flag(c, '--add-dir'), flag(c, '--allowedTools'), flag(c, '--output-format')], [s.dir, `Bash(node ${BRIDGE} revise:*)`, 'json']);
  assert.match(flag(c, '--append-system-prompt'), new RegExp(`trial ${s.n}[\\s\\S]*Cache the list[\\s\\S]*revise`));
});

test('a message sent while v1 edits creates the baseline worktree first', { timeout: 30e3 }, async () => {
  const s = setup('HANG');
  enqueue(s.b.work, s.dir, { n: s.n, k: 1 });
  await until(() => rev(s.dir, s.n, 1).steps[1].status === 'running');
  await s.say('hi');
  assert.equal(s.msgs()[0].status, 'answered');
  assert.equal(rev(s.dir, s.n, 1).steps[1].status, 'running', 'v1 is still editing');
  assert.match(s.calls().find((c) => flag(c, '--output-format') === 'json').cwd, /-baseline$/);
  await closeTrial(s.b.work, s.dir, s.n);
});

test('revise from chat queues v2 from v1', { timeout: 30e3 }, async () => {
  const s = setup();
  await s.say(s.revise('v1', 'more'));
  const [q] = requestsOf(s.dir, s.n);
  assert.deepEqual([rev(s.dir, s.n, 2).from, rev(s.dir, s.n, 2).request], ['v1', q.id]);
  assert.equal(q.message, s.msgs()[0].id, 'the request names the chat message (PERF_MESSAGE_ID)');
  assert.ok(s.b.work.jobs.has(`${s.dir}#${s.n}#2`), 'v2 is queued');
  await stopAll(s.b.work);
});

test('a failing chat turn marks the message, still queues its revise request and keeps the queue', { timeout: 30e3 }, async () => {
  const s = setup();
  const q = addRequest(s.dir, s.n, { from: 'v1', brief: 'again' });
  await s.say('FAIL', 'next');
  assert.deepEqual(s.msgs().map((m) => [m.text, m.status]), [['FAIL', 'failed'], ['next', 'answered'], ['next', undefined]]);
  assert.match(s.msgs()[0].error, /boom/);
  assert.equal(rev(s.dir, s.n, 2).request, q.id);
  await stopAll(s.b.work);
});

test('close during a chat turn that already sent a revise request ends the turn and queues no revision', { timeout: 30e3 }, async () => {
  const s = setup();
  const turn = s.say(`${s.revise('v1', 'more')}\nHANG`);
  await until(() => requestsOf(s.dir, s.n).length && readTrial(s.dir, s.n).chat.pid);
  const { pid } = readTrial(s.dir, s.n).chat.pid;
  await closeTrial(s.b.work, s.dir, s.n);
  await turn;
  assert.deepEqual(readTrial(s.dir, s.n).revs.map((r) => r.rev), [1]);
  assert.deepEqual([s.msgs()[0].status, startTime(pid), s.b.work.chats.size, s.b.work.jobs.size], ['interrupted', null, 0, 0]);
});

test('stop ends a running chat turn; the bridge counts it as busy until then', { timeout: 30e3 }, async () => {
  const s = setup();
  const turn = s.say('HANG');
  await until(() => readTrial(s.dir, s.n).chat.pid);
  assert.equal(s.b.work.chats.size, 1);
  await stopAll(s.b.work);
  await turn;
  assert.deepEqual([s.msgs()[0].status, s.b.work.chats.size, readTrial(s.dir, s.n).chat.pid], ['interrupted', 0, null]);
});

test('restart stops a chat process a crashed bridge left and marks its message interrupted', { timeout: 30e3 }, async () => {
  const s = setup();
  const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  await until(() => startTime(p.pid));
  const msg = addMessage(s.dir, s.n, 'hi');
  writeInside(s.dir, `applied/${s.n}/chat.json`, { session: null, pid: pidRecord(p.pid), messages: [{ ...msg, status: 'sent' }] });
  await restore(dirname(dirname(s.dir)), makeJobs({ rebuild: () => {} }));
  assert.deepEqual([startTime(p.pid), s.msgs()[0].status, readTrial(s.dir, s.n).chat.pid], [null, 'interrupted', null]);
});

test('stop during a turn that already sent a revise request starts no job; the request waits for the next bridge', { timeout: 30e3 }, async () => {
  const s = setup();
  const turn = s.say(`${s.revise('v1', 'more')}\nHANG`);
  await until(() => requestsOf(s.dir, s.n).length && readTrial(s.dir, s.n).chat.pid);
  await stopAll(s.b.work);
  await turn;
  assert.deepEqual([s.b.work.jobs.size, s.b.work.queue.running().length], [0, 0]);
  assert.deepEqual([readTrial(s.dir, s.n).revs.length, requestsOf(s.dir, s.n).length], [1, 1]);
});

test('a restarted bridge answers messages left queued', { timeout: 30e3 }, async () => {
  const s = setup();
  addMessage(s.dir, s.n, 'left');
  const b = await serveBridge(dirname(dirname(s.dir)), { rebuild: NOOP });
  await until(() => s.msgs()[0].status === 'answered');
  await b.shutdown();
  assert.deepEqual(s.msgs().map((m) => [m.from, m.text]), [['human', 'left'], ['agent', 'left']]);
});

test('a request that cannot become a revision does not strand later messages', { timeout: 30e3 }, async () => {
  const s = setup();
  writeInside(s.dir, `applied/${s.n}/requests.json`, [{ id: 'bad', from: 'v9', brief: 'x' }]);
  await s.say('a', 'b');
  assert.deepEqual(s.msgs().filter((m) => m.from === 'human').map((m) => m.status), ['answered', 'answered']);
});

test('the revise command in the system prompt works from a lab path with a space and matches the allow rule', { timeout: 30e3 }, async () => {
  const s = setup();
  const home = join(s.r.root, 'lab home');
  renameSync(process.env.PERFORMANCE_LAB_HOME, home);
  process.env.PERFORMANCE_LAB_HOME = home;
  s.dir = join(home, ...s.dir.split('/').slice(-3));
  await s.say('hi');
  const [c] = s.calls();
  const cmd = /measures: (.+)$/m.exec(flag(c, '--append-system-prompt'))[1]
    .replace('<vN|baseline>', 'v1').replace('<what to change>', 'more');
  const rule = /^Bash\((.+):\*\)$/.exec(flag(c, '--allowedTools'))[1];
  assert.ok(cmd.startsWith(`${rule} `), `${cmd} starts with the allowed prefix ${rule}`);
  await s.say(`REVISE ${cmd}`);
  assert.equal(s.msgs()[2].status, 'answered', s.msgs()[2].error);
  assert.deepEqual(requestsOf(s.dir, s.n).map((q) => [q.from, q.brief]), [['v1', 'more']]);
  await stopAll(s.b.work);
});
