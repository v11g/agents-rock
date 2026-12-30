import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { findChrome } from '../../../../../presales/skills/analyze-requirements/scripts/lib/chrome.mjs';
import { openPage } from '../../../../../presales/skills/analyze-requirements/scripts/lib/cdp.mjs';
import { serveBridge } from '../lib/bridge-serve.mjs';
import { changed } from '../lib/bridge-jobs.mjs';
import { record } from '../lib/lab.mjs';
import { writeReport } from '../lib/report-run.mjs';
import { newRevision, newTrial, readTrial, updateRev } from '../lib/trial-store.mjs';
import { fixture, profiled } from './report-helpers.mjs';

const skip = { skip: !findChrome() && 'no chrome on PATH' };
const measure = { goal: 'speed', target: 'GET /items', runs: 7, groups: { base: [100], candidate: [60], control: [100] },
  ratio: { low: 1.6, point: 1.67, high: 1.7 }, noise: 0.01, verdict: 'faster', extend: false };
const rounds = [1, 2, 3].flatMap((round) => [['base', 100], ['candidate', 60], ['control', 101]]
  .map(([role, p50]) => ({ round, role, p50, memoryPeak: null, cpuMsPerRequest: null })));

// A git run with trial 1 (p1, one measured try) on the page; p2 gets a trial on disk only, so its Try is refused.
// The bridge rebuilds for real; chat delivery is a no-op, so no agent runs.
async function live() {
  const { dir, lab } = profiled(fixture());
  record(dir, { git: { head: 'abc' } });
  const { n } = newTrial(dir, 'p1');
  newRevision(dir, n, { from: 'baseline', brief: '# Cache the item list\n' });
  updateRev(dir, { n, k: 1 }, { status: 'done', measure, rounds, responses: { status: 'same', diffs: [] } });
  writeReport(dir);
  const b = await serveBridge(lab, { deliver: () => {} });
  newTrial(dir, 'p2'); // after the bridge's start-up rebuild, so the page still offers Try on p2
  return { b, dir, url: `http://127.0.0.1:${b.port}/r/${basename(dir)}/?t=${b.token}#p2` };
}

async function until(p, expr) {
  for (let i = 0; i < 50; i += 1) {
    if (await p.eval(expr)) return;
    await sleep(100);
  }
  assert.fail(`never true: ${expr} -- ${await p.eval('document.querySelector("#flash").textContent + " " + location.href')}`);
}

const text = (sel) => `(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`;

async function refusedTry(p) {
  await until(p, `document.querySelector('#s-try .try')?.disabled === false`);
  await p.eval(`document.querySelector('#s-try .try').click()`);
  await until(p, `${text('#flash')} === 'This proposal already has a trial.'`);
  assert.equal(await p.eval('location.hash'), '#p2');
}

// Keep posts; the bridge rebuilds and sends update; the page redraws on t1 with the chat draft intact.
async function keepAndUpdate(p, dir) {
  await p.eval(`location.hash = '#t1'`);
  await until(p, `!!document.querySelector('[data-decide="keep"]')`);
  await p.eval(`document.querySelector('[data-openchat]').click(); document.querySelector('#chatcol input').value = 'half a thought'`);
  await p.eval(`document.querySelector('[data-decide="keep"]').click()`);
  await until(p, `${text('[data-decide="keep"]')} === 'Marked as kept'`);
  assert.equal(readTrial(dir, 1).trial.kept, 1);
  assert.equal(await p.eval('location.hash'), '#t1');
  assert.equal(await p.eval(`document.querySelector('#chatcol input').value`), 'half a thought');
}

async function send(p, dir) {
  await p.eval(`document.querySelector('#chatcol input').value = 'why the cache?'; document.querySelector('#chatcol button:not(.x)').click()`);
  await until(p, `${text('#chatcol .msgs')}.includes('why the cache?')`);
  assert.equal(readTrial(dir, 1).chat.messages[0].text, 'why the cache?');
  assert.match(await p.eval(text('#chatcol .msgs .m.u small')), /^Waiting$/, 'an unanswered message says so');
}

// An open "Numbers behind this" stays open across an update.
async function detailsKept(p, b, dir) {
  await p.eval(`location.hash = '#p1'`);
  await until(p, `!!document.querySelector('#pane details')`);
  await p.eval(`document.querySelector('#pane details').open = true; document.querySelector('#pane > *').dataset.stale = '1'`);
  await changed(b.work, dir);
  await until(p, `!document.querySelector('[data-stale]')`);
  assert.equal(await p.eval(`document.querySelector('#pane details').open`), true);
}

test('live page: Try, Keep and Send go through the bridge and update redraws in place', { ...skip, timeout: 60e3 }, async () => {
  const { b, dir, url } = await live();
  const p = await openPage(url);
  try {
    await refusedTry(p);
    await keepAndUpdate(p, dir);
    await send(p, dir);
    await detailsKept(p, b, dir);
    assert.deepEqual(p.errors, []);
  } finally {
    p.close();
    await b.shutdown();
  }
});
