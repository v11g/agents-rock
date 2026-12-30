import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildModel } from '../lib/report-model.mjs';
import { renderPage } from '../lib/report-page.mjs';
import { rebuild } from '../lib/rebuild.mjs';
import { renderSummary } from '../lib/summary-md.mjs';
import { fixture, profiled } from './report-helpers.mjs';
import { cli, readJson } from './helpers.mjs';

const embedded = (html) => JSON.parse(/<script id="model" type="application\/json">([\s\S]*?)<\/script>/.exec(html)[1]);
const VERDICT = { text: 'Costs $& and $1 </title><b>', doFirst: 'p1' };
const nasty = () => {
  const c = fixture({ data: { verdict: VERDICT, notMeasured: ['<!-- note'] } });
  c.data.proposals[1].title = 'route </script><b>x';
  c.data.proposals[1].evidence[0].note = 'see <!-- here';
  return c;
};

test('the page holds the model without closing its script tag', () => {
  const m = buildModel(profiled(nasty()).dir);
  const html = renderPage(m);
  assert.doesNotMatch(html, /<\/script><b>|<!-- |<b>x/);
  assert.deepEqual(embedded(html), m);
  assert.match(html, /@font-face\{font-family:'IBM Plex Sans';[^}]*font-weight:500;[^}]*base64,/);
  assert.equal(html.match(/@font-face/g).length, 5);
  assert.doesNotMatch(html, /\{\{(title|fonts|model)\}\}/);
});

test('report writes report.json, report.html and summary.md that agree', () => {
  const { dir } = profiled(nasty());
  const r = cli('report', dir);
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), { report: join(dir, 'report.html'), json: join(dir, 'report.json'), summary: join(dir, 'summary.md') });
  const json = readJson(join(dir, 'report.json'));
  assert.deepEqual(embedded(readFileSync(join(dir, 'report.html'), 'utf8')), json);
  assert.match(readFileSync(join(dir, 'summary.md'), 'utf8'), /route <\/script><b>x/);
  assert.deepEqual(readdirSync(dir).filter((f) => f.includes('.tmp')), []);
});

test('report --json prints the model', () => {
  const { dir } = profiled(fixture());
  const r = cli('report', dir, '--json');
  assert.equal(r.status, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), readJson(join(dir, 'report.json')));
});

test('rebuild writes only report.json and report.html', () => {
  const { dir } = profiled(fixture());
  rebuild(dir);
  assert.deepEqual(readdirSync(dir).filter((f) => /\.(html|md)$|report|tmp/.test(f)).sort(), ['report.html', 'report.json']);
});

test('summary lists do-first, ranked proposals and what was not measured', () => {
  const c = fixture({ run: { project: '/work/shop' } });
  c.findings[10].profileMissing = 'the agent never wrote';
  const m = buildModel(profiled(c).dir);
  const md = renderSummary(m);
  assert.match(md, /^# proj performance summary/);
  assert.match(md, /The API loads every item\./);
  assert.match(md, /\*\*Do first:\*\* p1 Cache the item list/);
  const at = m.issues.map((i) => md.indexOf(`${i.rank}. **${i.title}** (${i.id}, ${i.confidence.words})`));
  assert.ok(at[0] > 0 && at[1] > at[0], String(at));
  assert.match(md, /ceiling −40% of CPU, expected −10 to −30%; ~20 lines, low risk; src\/items\.js:42\. Check: rerun/);
  assert.match(md, /no CPU ceiling/);
  const gaps = md.split('## Not measured')[1] ?? '';
  assert.match(gaps, /POST \/pay.* at 1× failed in the sandbox/);
  assert.match(gaps, /Profile at 10×.*the agent never wrote/);
  assert.doesNotMatch(md, /undefined/);
});

test('summary shows the comparison', () => {
  const before = profiled(fixture());
  const md = renderSummary(buildModel(profiled(fixture(), { from: before.id }).dir));
  assert.match(md, new RegExp(`## Compared with ${before.id}\\n\\n- GET /items: p95 41 ms to 41 ms \\(0\\.0%, noise\\)`));
});
