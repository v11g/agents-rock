import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { newRun, record, writeInside } from '../lib/lab.mjs';
import { compare, side } from '../lib/trial-numbers.mjs';
import { newRevision, newTrial, updateRev } from '../lib/trial-store.mjs';
import { renderTrial } from '../lib/trial-html.mjs';
import { rebuild } from '../lib/rebuild.mjs';
import { fixture, writeRun } from './report-helpers.mjs';
import { setup } from './helpers.mjs';

const TARGET = 'GET /items';
const ep = (p95) => ({ count: 10, ok: 10, failed: 0, cancelled: 0, failRate: 0, p95 });
const win = (ms, cpu) => ({ endpoints: { [TARGET]: ep(ms), 'GET /other': ep(20) }, cpu: { 'src/items.js:loadAll': cpu } });
// Baseline p95s 100, 110, 105: median 105, spread 10.
const BASE = { scale: 1, status: 'done', runs: [win(100, 40), win(110, 41), win(105, 39)],
  responses: [{ name: TARGET, status: 200, body: {} }], stable: true };
const STEPS = ['branch', 'edit', 'sandbox', 'measure', 'record'];
const steps = (now) => STEPS.map((name, i) => ({ name, status: now === undefined || i < now ? 'done' : i === now ? 'running' : 'pending', ms: 1000 }));

function rev(k, ms, extra = {}) {
  const runs = [win(ms, 20), win(ms, 21), win(ms, 19)];
  return { rev: k, from: 'baseline', branch: `perf/3-cache-v${k}`, status: 'done', steps: steps(), runs,
    measure: compare(side(BASE.runs, TARGET), side(runs, TARGET)), responses: { status: 'same', diffs: [] },
    diff: { files: ['src/items.js'] }, ...extra };
}

const DIFFERENT = { status: 'different', diffs: [{ request: TARGET, path: '$.total', base: 3, rev: 4 }] };
const GIT = { head: 'a'.repeat(40), dirty: false };
const TRIAL = { n: 3, proposal: 'p1', slug: 'cache', scale: 1, target: TARGET };
const DIFFS = { 1: 'src/items.js\n-old\n+new\n' };

function trialCtx(over = {}) {
  const c = fixture();
  const proposal = c.data.proposals.find((p) => p.id === 'p1');
  const revs = [rev(1, 60), rev(2, 40, { responses: DIFFERENT }), { rev: 3, from: 'v1', branch: 'perf/3-cache-v3', status: 'running', steps: steps(2) }];
  return { run: { ...c.run, git: GIT }, head: GIT.head, proposal, findings: c.findings,
    trial: TRIAL, revs, chat: { messages: [] }, base: BASE, diffs: DIFFS, ...over };
}

const detail = (h, k) => h.split(`data-detail="${k}"`)[1]?.split('data-detail=')[0] ?? '';

test('trial page marks best, hollow and running revisions', () => {
  const h = renderTrial(trialCtx());
  const axis = h.split('id="axis"')[1].split('</section>')[0];
  assert.match(axis, /class="mk[^"]*" [^>]*data-v="1"[^>]*>[^<]*<b>v1 ★/);
  assert.match(axis, /class="mk fail[^"]*" [^>]*data-v="2"/);
  assert.match(axis, /class="mk running"[^>]*><b>v3/);
  assert.doesNotMatch(axis, /v2 ★/);
  assert.match(h, /v1 is the best so far/);
  assert.match(h, /data-keep="1"/);
  assert.match(h, /step 3 of 5: sandbox/);
});

test('trial page says tests were not run and warns when HEAD moved', () => {
  const moved = { ...fixture().run, git: { head: 'abcdef0123', dirty: true } };
  const h = renderTrial(trialCtx({ run: moved, head: 'ffff' }));
  assert.match(h, /project tests were not run; check behaviour before merging/);
  assert.match(h, /the project moved on since this profile; trials start from abcdef0/);
  assert.match(h, /your uncommitted changes are not in trials/);
  assert.match(h, /endpoints the workload never calls are not checked/);
  const calm = renderTrial(trialCtx());
  assert.doesNotMatch(calm, /moved on|uncommitted/);
  assert.match(calm, /project tests were not run/);
});

test('baseline mark sits at the right ms and no ceiling mark is drawn', () => {
  const h = renderTrial(trialCtx());
  // The axis runs from 0 to 1.1 × the largest value drawn (baseline 105 + spread 10 = 115).
  const at = ((105 / (115 * 1.1)) * 100).toFixed(1);
  assert.match(h, new RegExp(`class="base" style="left:${at}%"`));
  assert.match(h, /baseline 105 ms/);
  assert.doesNotMatch(h, /class="ceil"|ceiling \d+ ms/);
});

test('cpu panel shows before, after, ceiling and expected range', () => {
  const d = detail(renderTrial(trialCtx()), 1);
  assert.match(d, /loadAll/);
  assert.match(d, /40(\.0)?% → 20(\.0)?%/);
  assert.match(d, /ceiling −40%/);
  assert.match(d, /expected −10 to −30/);
  assert.match(d, /landed in its expected range/);
  assert.match(d, /GET \/other/);
  const p = { ...trialCtx().proposal, ceiling: null, expectedPct: undefined };
  assert.match(detail(renderTrial(trialCtx({ proposal: p })), 1), /no ceiling/);
});

test('diff and chat text are escaped', () => {
  const chat = { messages: [{ id: 'm1', from: 'you', text: '<script>alert(1)</script>', status: 'done' }] };
  const p = { ...trialCtx().proposal, title: '<b>bold</b>' };
  const h = renderTrial(trialCtx({ chat, proposal: p, diffs: { 1: '+<img src=x onerror=alert(1)>\n' } }));
  assert.doesNotMatch(h, /<script>alert|<img src=x|<b>bold/);
  assert.match(h, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(h, /&lt;script&gt;alert/);
  assert.match(detail(h, 2), /\$\.total/);
});

test('rebuild writes every trial page', () => {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  writeRun(dir, fixture());
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: 'do it' });
  updateRev(dir, { n, k: 1 }, { status: 'done', steps: steps(), measure: rev(1, 60).measure, responses: { status: 'same', diffs: [] } });
  writeInside(dir, 'applied/baseline-1.json', BASE);
  rebuild(dir);
  assert.match(readFileSync(join(dir, `trial-${n}.html`), 'utf8'), /v1 is the best so far/);
  assert.match(readFileSync(join(dir, 'report.html'), 'utf8'), /id="trials"/);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.tmp')), []);
});

test('rebuild keeps writing trial pages when a proposal left data.json', () => {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  const c = fixture();
  writeRun(dir, c);
  const gone = newTrial(dir, 'p1').n;
  const kept = newTrial(dir, 'p2').n;
  writeInside(dir, 'data.json', { ...c.data, verdict: { text: 'x', doFirst: 'p2' }, proposals: c.data.proposals.filter((p) => p.id !== 'p1') });
  rebuild(dir);
  assert.match(readFileSync(join(dir, `trial-${gone}.html`), 'utf8'), /proposal no longer in data\.json/);
  assert.match(readFileSync(join(dir, `trial-${kept}.html`), 'utf8'), /Add an index on items/);
});

test('rebuild works when the profiled project folder is gone', () => {
  const { project, lab } = setup();
  const { dir } = newRun(lab, { project });
  record(dir, { git: { head: 'a'.repeat(40), dirty: false, root: project, rel: '' } });
  writeRun(dir, fixture());
  const { n } = newTrial(dir, 'p1');
  rmSync(project, { recursive: true });
  rebuild(dir);
  assert.doesNotMatch(readFileSync(join(dir, `trial-${n}.html`), 'utf8'), /moved on/);
});

test('the noise band is median ± spread, clamped at 0 ms', () => {
  // Baseline p95s 5, 20, 10: median 10, spread 15. The axis top is 1.1 × 60 ms (v1).
  const base = { ...BASE, runs: [win(5, 40), win(20, 40), win(10, 40)] };
  const h = renderTrial(trialCtx({ base }));
  assert.match(h, new RegExp(`class="band" style="left:0\\.0%;width:${((25 / 66) * 100).toFixed(1)}%"`));
  assert.match(h, /noise zone: baseline median ± its spread/);
});
