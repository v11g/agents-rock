import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { findChrome } from '../../../../../presales/skills/analyze-requirements/scripts/lib/chrome.mjs';
import { openPage } from '../../../../../presales/skills/analyze-requirements/scripts/lib/cdp.mjs';
import { record } from '../lib/lab.mjs';
import { buildModel } from '../lib/report-model.mjs';
import { renderPage } from '../lib/report-page.mjs';
import { renderSummary } from '../lib/summary-md.mjs';
import { fixture, profiled } from './report-helpers.mjs';

const skip = { skip: !findChrome() && 'no chrome on PATH' };
const COST = '≈ 6 min (up to 17 if the result is close)';

function written(dir) {
  const file = join(dir, 'report.html');
  writeFileSync(file, renderPage(buildModel(dir)));
  return pathToFileURL(file).href;
}

// A second run of the project in which GET /items, fine before, fails.
function failingRun() {
  const first = profiled(fixture());
  const c = fixture();
  Object.assign(c.findings[1].endpoints['GET /items'], { p95: null, failRate: 1 });
  return profiled(c, { from: first.id }).dir;
}

// A git run whose timing windows last \`seconds\`, so Try is offered.
function triable(seconds) {
  const c = fixture();
  c.scenario.workload.seconds = seconds;
  const { dir } = profiled(c);
  record(dir, { git: { head: 'abc' } });
  return written(dir);
}

// Opens the page at #id and returns the text of the first match of sel, once it has one.
async function read(url, id, sel) {
  const p = await openPage(url);
  const expr = `document.querySelector(${JSON.stringify(sel)})?.textContent ?? ''`;
  try {
    await p.eval(`location.hash = '${id}'`);
    for (let i = 0; i < 50 && !(await p.eval(expr)); i += 1) await sleep(100);
    assert.deepEqual(p.errors, []);
    return await p.eval(expr);
  } finally { p.close(); }
}

test('the summary says a route fails now', () => {
  assert.match(renderSummary(buildModel(failingRun())), /GET \/items: p95 41 ms before, failing now/);
});

test('the history page shows the failing route', skip, async () => {
  const said = await read(written(failingRun()), 'history', '#pane');
  assert.match(said, /1 route now fails[\s\S]*GET \/items41 msfailingnow fails/);
  assert.doesNotMatch(said, /NaN|null|undefined/);
});

test('the cost of a try stands next to the Try button, from the window length', skip, async () => {
  assert.equal(await read(triable(15), 'p1', '#s-try .try + .cost'), COST);
  assert.equal(await read(triable(15), 'p1', '#stepbar .try + .cost'), COST);
  assert.equal(await read(triable(30), 'p1', '#s-try .try + .cost'), '≈ 12 min (up to 33 if the result is close)');
});
