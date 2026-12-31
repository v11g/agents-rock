import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { findChrome } from '../../../../../presales/skills/analyze-requirements/scripts/lib/chrome.mjs';
import { openPage } from '../../../../../presales/skills/analyze-requirements/scripts/lib/cdp.mjs';
import { writeInside } from '../lib/lab.mjs';
import { buildModel } from '../lib/report-model.mjs';
import { renderPage } from '../lib/report-page.mjs';
import { newRevision, newTrial, updateRev } from '../lib/trial-store.mjs';
import { fixture, profiled } from './report-helpers.mjs';

const skip = { skip: !findChrome() && 'no chrome on PATH' };
const ROUTE = 'route </script><b>x';
const measure = { goal: 'speed', target: 'GET /items', runs: 7, groups: { base: [100], candidate: [60], control: [100] },
  ratio: { low: 1.6, point: 1.67, high: 1.7 }, noise: 0.01, verdict: 'faster', extend: false };
const rounds = [1, 2, 3].flatMap((round) => [['base', 100], ['candidate', 60], ['control', 101]]
  .map(([role, p50]) => ({ round, role, p50, memoryPeak: null, cpuMsPerRequest: null })));

// The report fixture with a nasty title, a general suspicion, trial 1 (a measured try and a failed one) and trial 2.
function page() {
  const c = fixture();
  c.data.proposals.find((x) => x.id === 'p2').title = ROUTE;
  c.data.proposals.push({ ...c.data.proposals.find((x) => x.id === 'p2'), id: 'p3', title: 'Index the sort' });
  const { dir } = profiled(c);
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: '# Cache the item list\n' });
  updateRev(dir, { n, k: 1 }, { status: 'done', measure, rounds, responses: { status: 'same', diffs: [] } });
  writeInside(dir, `applied/${n}/v1.diff`, '--- a/src/items.js\n+++ b/src/items.js\n-old <b>\n+new\n');
  newRevision(dir, n, { from: 'v1', brief: '# Cache the item list\n\n## From the human\nAlso cache the ids\n' });
  updateRev(dir, { n, k: 2 }, { status: 'failed', error: 'the worker changed no file' });
  ioTrial(dir);
  const file = join(dir, 'report.html');
  writeFileSync(file, renderPage(buildModel(dir)));
  return pathToFileURL(file).href;
}

// Trial 2, on p3, with a disk goal: its rounds chart plots bytes read and written per request.
function ioTrial(dir) {
  const { n } = newTrial(dir, 'p3');
  newRevision(dir, n, { from: 'baseline', brief: '# Index the sort\n' });
  const io = rounds.map((r) => ({ ...r, io: r.p50 * 1024 }));
  updateRev(dir, { n, k: 1 }, { status: 'done', measure: { ...measure, goal: 'io' }, rounds: io, responses: { status: 'same', diffs: [] } });
}

// Polls a page expression until it is truthy; the page renders on hashchange.
async function until(p, expr) {
  for (let i = 0; i < 50; i += 1) {
    if (await p.eval(expr)) return;
    await sleep(100);
  }
  assert.fail(`never true: ${expr}`);
}

const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`;
const visit = async (p, id) => {
  await p.eval(`location.hash = ${JSON.stringify(id)}`);
  await until(p, `location.hash === '#${id}' && document.querySelector('#pane').textContent.length > 0`);
};

async function summary(p) {
  // Reload with the protocol listening, so errors thrown while the page starts are caught too.
  await p.eval('location.reload()');
  await until(p, `document.readyState === 'complete' && ${text('#pane h1')}.length > 0`);
  assert.equal(await p.eval(text('#pane h1')), 'The API loads every item.');
  const all = await p.eval(text('#pane'));
  for (const s of ['Read with care', 'Bulk import was rejected', 'Missing index', ROUTE]) assert.ok(all.includes(s), s);
}

async function trial(p) {
  await visit(p, 't1');
  assert.match(await p.eval(text('#pane .revs')), /Try 1: recommended[\s\S]*Try 2/);
  assert.match(await p.eval(text('#pane')), /Every workload request answered the same as your code/);
  assert.match(await p.eval(text('#pane pre.diff')), /-old <b>/);
  await p.eval(`document.querySelector('[data-rev="2"]').click()`);
  assert.match(await p.eval(text('#pane')), /This try failed: the worker changed no file/);
  await visit(p, 't2');
  await visit(p, 't1');
  assert.match(await p.eval(text('#pane [data-rev][aria-pressed="true"]')), /^Try 1/, 'the picked try belongs to one trial');
  await visit(p, 't2');
  assert.match(await p.eval(text('#s-speed svg')), / KB[\s\S]*Disk read and written per request/);
}

async function issueAndArea(p) {
  await visit(p, 'p2');
  assert.equal(await p.eval(text('#pane h2')), ROUTE);
  assert.equal(await p.eval(`[...document.querySelectorAll('b')].some((b) => b.textContent === 'x')`), false);
  assert.equal(await p.eval(`document.querySelector('#s-try .try').disabled`), true);
  assert.match(await p.eval(text('#s-try')), /git repository/);
  await visit(p, 'latency');
  assert.match(await p.eval(text('#pane')), /Ruled out[\s\S]*Raise the pool/);
}

test('the report page renders every view from the model, text as text', skip, async () => {
  const p = await openPage(page());
  try {
    await summary(p);
    await trial(p);
    await issueAndArea(p);
    assert.deepEqual(p.errors, []);
  } finally { p.close(); }
});

// Trial 3, none ready: try 1 unchecked and no faster, try 2 faster with different answers.
function mixedTrial(dir) {
  const { n } = newTrial(dir, 'p3');
  const flat = { ...measure, verdict: 'inconclusive' };
  const tries = [[flat, { status: 'unchecked', diffs: [] }], [measure, { status: 'different', diffs: [] }]];
  tries.forEach(([m, responses], i) => {
    newRevision(dir, n, { from: i ? 'v1' : 'baseline', brief: '# Sort\n' });
    updateRev(dir, { n, k: i + 1 }, { status: 'done', measure: m, rounds, responses });
  });
}

// Trial 1: a winning try whose answers were not compared. Trial 2: a try still queued.
function unsurePage() {
  const c = fixture();
  c.data.proposals.push({ ...c.data.proposals.find((x) => x.id === 'p2'), id: 'p3', title: 'Index the sort' });
  const { dir } = profiled(c);
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: '# Cache\n' });
  updateRev(dir, { n, k: 1 }, { status: 'done', measure, rounds, responses: { status: 'unchecked', diffs: [], reason: 'the workload changes data' } });
  const next = newTrial(dir, 'p2');
  newRevision(dir, next.n, { from: 'baseline', brief: '# Index\n' });
  mixedTrial(dir);
  const file = join(dir, 'report.html');
  writeFileSync(file, renderPage(buildModel(dir)));
  return pathToFileURL(file).href;
}

test('unchecked answers are never called the same; a queued try reads as waiting', skip, async () => {
  const p = await openPage(unsurePage());
  try {
    await until(p, `${text('#pane h1')}.length > 0`);
    await visit(p, 't1');
    const one = await p.eval(text('#pane'));
    assert.doesNotMatch(one, /same answers/);
    for (const sel of ['#pane .banner', '#s-decide']) {
      assert.match(await p.eval(text(sel)), /nswers were not compared: check the behaviour yourself before merging/, sel);
    }
    await visit(p, 't2');
    assert.match(await p.eval(text('#pane .banner')), /Waiting to run/);
    assert.doesNotMatch(await p.eval(text('#pane .banner')), /No try is ready/);
    await visit(p, 'p2');
    assert.match(await p.eval(text('#pane')), /Waiting to run/);
    assert.deepEqual(p.errors, []);
  } finally { p.close(); }
});

test('a mixed trial with no winner keeps the accurate wording', skip, async () => {
  const p = await openPage(unsurePage());
  try {
    await until(p, `${text('#pane h1')}.length > 0`);
    await visit(p, 't3');
    const said = await p.eval(`[${text('#pane .banner')}, ${text('#s-decide')}].join('|')`);
    assert.match(said, /wobble with the same answers[^|]*\|[\s\S]*wobble with the same answers/);
    assert.doesNotMatch(said, /were not compared/);
  } finally { p.close(); }
});
