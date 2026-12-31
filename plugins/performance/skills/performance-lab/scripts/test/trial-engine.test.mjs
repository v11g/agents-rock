import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, goalOf, metricOf } from '../lib/trial-engine.mjs';
import { schedule } from '../lib/stats/schedule.mjs';

const P50 = { base: 41, candidate: 38.6, control: 41 };
const window = (p50, memoryPeak = 1000) => ({ routes: { list: { p50, ok: 10, failRate: 0 } },
  resources: { memoryPeak, cpuMs: 500, cpuMsPerRequest: p50 / 10, readPerRequest: 0, writePerRequest: 0 } });
const jitter = (round) => (round % 3) * 0.05;
// make(role, round) -> window reading; the warm-up round is wildly off, so counting it would show.
function windows(make = (role, round) => window(P50[role] + jitter(round)), rounds = 7) {
  const { roles, windows: order } = schedule(rounds, 1);
  return order.map(({ round, letter }) => ({ round, letter, role: roles[letter],
    w: round ? make(roles[letter], round) : window(999, 999999) }));
}
const speed = { goal: 'speed', target: 'list', seed: 1 };

test('a lower candidate median is faster, over the counted rounds only', () => {
  const m = decide(windows(), speed);
  assert.deepEqual([m.verdict, m.reason, m.extend, m.runs, m.goal, m.target], ['faster', undefined, false, 7, 'speed', 'list']);
  assert.deepEqual([m.groups.base.length, m.groups.candidate.length, m.groups.control.length], [7, 7, 7]);
  assert.ok(!m.groups.base.includes(999));
  assert.ok(m.ratio.low > 1.031 && m.noise < 0.02);
  assert.deepEqual([m.speed, m.cpu], [undefined, undefined]);
});

test('fewer than 3 usable runs is inconclusive with the plain ratio', () => {
  let failed = 0;
  const m = decide(windows((role, round) => {
    const w = window(P50[role]);
    if (role === 'candidate' && failed < 5) Object.assign(w.routes.list, { ok: 0, failed: ++failed });
    return w;
  }), speed);
  assert.deepEqual([m.verdict, m.reason, m.extend, m.noise], ['inconclusive', 'fewer than 3 usable runs', false, null]);
  assert.deepEqual([m.groups.candidate.length, Object.keys(m.ratio)], [2, ['point']]);
  const none = decide(windows(() => ({ routes: {}, resources: null })), speed);
  assert.deepEqual([none.ratio, none.verdict], [{ point: null }, 'inconclusive']);
});

test('a zero candidate reading is inconclusive, never infinitely faster', () => {
  const m = decide(windows((role) => window(role === 'candidate' ? 0 : 41)), speed);
  assert.deepEqual([m.verdict, m.reason, m.ratio, m.noise, m.extend], ['inconclusive', 'a reading was 0', { point: null }, null, false]);
});

test('a close speed result asks to extend', () => {
  const close = { base: [40, 41, 42, 41, 40, 42, 41], candidate: [39, 39, 42, 37, 39, 43, 38], control: [40, 41, 42, 41, 40, 42, 41] };
  const m = decide(windows((role, round) => window(close[role][round - 1])), speed);
  assert.deepEqual([m.verdict, m.extend], ['inconclusive', true]);
});

test('a resource goal may not slow speed by more than 5 %', () => {
  const memory = { base: 1000, candidate: 500, control: 1000 };
  const slow = { base: 41, candidate: 45.1, control: 41 };
  const m = decide(windows((role) => window(slow[role], memory[role])), { ...speed, goal: 'memory' });
  assert.deepEqual([m.verdict, m.reason, m.extend], ['inconclusive', 'slower by more than 5 %', false]);
  assert.equal(m.speed.verdict, 'slower');
  const fine = decide(windows((role) => window(P50[role], memory[role])), { ...speed, goal: 'memory' });
  assert.deepEqual([fine.verdict, fine.speed.verdict, fine.groups.base[0]], ['lower', 'faster', 1000]);
});

test('a resource goal with no usable speed reading cannot pass', () => {
  const m = decide(windows((role) => window(role === 'candidate' ? null : 41, role === 'candidate' ? 500 : 1000)),
    { ...speed, goal: 'memory' });
  assert.deepEqual([m.verdict, m.reason], ['inconclusive', 'fewer than 3 usable runs']);
});

test('a CPU ceiling adds the cpu-per-request reduction in percent', () => {
  const m = decide(windows(), { ...speed, cpu: true });
  assert.equal(m.cpu.verdict, 'lower');
  assert.equal(m.cpu.pct[1], (1 - 1 / m.cpu.ratio.point) * 100);
  assert.ok(m.cpu.pct[0] <= m.cpu.pct[1] && m.cpu.pct[1] <= m.cpu.pct[2]);
  const tiny = windows((role) => {
    const w = window(P50[role]);
    w.resources.cpuMs = 49;
    return w;
  });
  const under = decide(tiny, { ...speed, cpu: true }).cpu;
  assert.deepEqual([under.verdict, under.reason, under.pct], ['inconclusive', 'fewer than 3 usable runs', null]);
});

test('the goal comes from the proposal dimension; leak and size have no trials yet', () => {
  const goal = (dimension) => () => goalOf({ dimension });
  assert.deepEqual(['speed', 'latency', 'database', 'memory', 'io'].map((d) => goal(d)()), ['speed', 'speed', 'speed', 'memory', 'io']);
  const later = { message: 'trials for leak and size proposals come in a later version' };
  assert.throws(goal('leak'), later);
  assert.throws(goal('size'), later);
});

test('each goal reads its own number, null when it was not measured', () => {
  const w = window(41);
  w.resources.readPerRequest = 3;
  w.resources.writePerRequest = 4;
  assert.deepEqual([metricOf('speed', 'list')(w), metricOf('memory')(w), metricOf('io')(w), metricOf('cpu')(w)], [41, 1000, 7, 4.1]);
  assert.equal(metricOf('speed', 'gone')(w), null);
  const failing = window(5);
  failing.routes.list.failRate = 0.6;
  assert.equal(metricOf('speed', 'list')(failing), null);
  w.resources.writePerRequest = null;
  assert.equal(metricOf('io')(w), null);
  const script = (exitCode) => ({ script: { exitCode, seconds: 0.5 }, resources: null });
  assert.deepEqual([metricOf('speed', 'script')(script(0)), metricOf('speed', 'script')(script(1))], [0.5, null]);
  assert.equal(metricOf('memory')(script(0)), null);
});
