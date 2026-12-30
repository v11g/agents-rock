import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { newRun, record, writeInside } from '../lib/lab.mjs';
import { newRevision, newTrial, updateRev } from '../lib/trial-store.mjs';
import { renderTrial } from '../lib/trial-html.mjs';
import { rebuild } from '../lib/rebuild.mjs';
import { fixture, writeRun } from './report-helpers.mjs';
import { setup } from './helpers.mjs';

const TARGET = 'GET /items';
// Base rounds at 105 ms; CPU per request 50 % lower.
const CPU = { ratio: { low: 1.8, point: 2, high: 2.2 }, verdict: 'lower', pct: [44, 50, 55] };
const measure = (ms) => ({ goal: 'speed', target: TARGET, runs: 3, groups: { base: [105, 105, 105], candidate: [ms, ms, ms], control: [105, 105, 105] },
  ratio: { low: 105 / ms - 0.05, point: 105 / ms, high: 105 / ms + 0.05 }, noise: 0.01, verdict: 'faster', extend: false, cpu: CPU });
const STEPS = ['branch', 'edit', 'sandbox', 'measure', 'record'];
const steps = (now) => STEPS.map((name, i) => ({ name, status: now === undefined || i < now ? 'done' : i === now ? 'running' : 'pending', ms: 1000 }));

function rev(k, ms, extra = {}) {
  return { rev: k, from: 'baseline', branch: `perf/3-cache-v${k}`, status: 'done', steps: steps(),
    measure: measure(ms), responses: { status: 'same', diffs: [] },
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
    trial: TRIAL, revs, chat: { messages: [] }, diffs: DIFFS, ...over };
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

test('no baseline band and no ceiling mark are drawn: each revision has its own base rounds', () => {
  const h = renderTrial(trialCtx());
  assert.doesNotMatch(h, /class="base"|class="band"|class="ceil"|ceiling \d+ ms/);
  assert.match(h, /v1 is the best so far: p50 GET \/items: 105 → 60 ms \(−43%\)/);
});

test('cpu panel shows the ceiling and the CPU per request verdict', () => {
  const d = detail(renderTrial(trialCtx()), 1);
  assert.match(d, /loadAll/);
  assert.match(d, /ceiling −40%/);
  assert.match(d, /CPU per request lower by 50%/);
  assert.match(d, /GET \/items/);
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
