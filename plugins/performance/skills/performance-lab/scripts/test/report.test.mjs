import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderReport } from '../lib/report-html.mjs';
import { renderSummary } from '../lib/summary-md.mjs';
import { fixture, python } from './report-helpers.mjs';

const html = (c = fixture()) => renderReport(c);
const section = (h, id) => h.split(`id="${id}"`)[1]?.split('<section')[0] ?? '';

test('method discloses the guessed mix and machine-specific numbers', () => {
  const m = section(html(), 'method');
  assert.match(m, /8 clients/);
  assert.match(m, /guessed from routes/);
  assert.match(m, /this machine only/);
  assert.match(m, /generic Dockerfile/);
  assert.match(m, /550 items/);
});

test('method names the project Dockerfile, build args and build network', () => {
  const build = { dockerfile: 'Dockerfile', buildArgsApplied: true };
  const c = fixture({ run: { build, allowBuildNetwork: true } });
  c.scenario.sandbox.buildArgs = { NODE_ENV: 'production' };
  const m = section(html(c), 'method');
  assert.match(m, /your Dockerfile/);
  assert.match(m, /NODE_ENV/);
  assert.match(m, /build steps had network access; staged files passed the credential audit/);
});

test('python runs label functions as sampled CPU share', () => {
  const h = html(python());
  assert.match(h, /share of CPU time \(sampled, ~10 ms\)/);
  assert.doesNotMatch(h, /ceiling −/);
});

test('sections appear in spec order', () => {
  const h = html();
  const ids = ['verdict', 'method', 'findings', 'proposals', 'ruled-out', 'suspected', 'not-measured'];
  const at = ids.map((id) => h.indexOf(`<section${id === 'verdict' ? ' class="verdict"' : ''} id="${id}"`));
  assert.ok(at.every((i) => i > 0), String(at));
  assert.deepEqual([...at].sort((a, b) => a - b), at);
  assert.doesNotMatch(h, /id="trials"|MOCKUP/);
});

test('report states when no project function passes 2%', () => {
  const c = fixture();
  c.findings[1].functions = [];
  assert.match(section(html(c), 'findings'), /No project function passes 2%/);
});

test('failing endpoints appear under Not measured', () => {
  const h = html();
  assert.doesNotMatch(section(h, 'findings'), /POST \/pay/);
  assert.match(section(h, 'not-measured'), /POST \/pay.*failed in the sandbox \(cause unknown; outside calls are blocked\)/);
  assert.match(section(h, 'not-measured'), /Bulk import was rejected/);
});

test('a missing profile and a generic Dockerfile go to Not measured', () => {
  const build = { dockerfile: 'generic', buildArgsApplied: false, fallback: 'your Dockerfile failed' };
  const c = fixture({ run: { build } });
  c.findings[10].profileMissing = 'app exited (code 1) during the window';
  const n = section(html(c), 'not-measured');
  assert.match(n, /app exited \(code 1\)/);
  assert.match(n, /Generic Dockerfile/);
  assert.match(n, /your Dockerfile failed/);
});

test('proposal shows ceiling and expected range', () => {
  const p = section(html(), 'proposals');
  assert.match(p, /ceiling −40%/);
  assert.match(p, /expected −10 to −30%/);
  assert.match(p, /MEASURED/);
  assert.match(p, /rerun the same scenario/);
});

test('mixed CPU and database proposals are ordered without errors', () => {
  const p = section(html(), 'proposals');
  assert.ok(p.indexOf('Cache the item list') < p.indexOf('Add an index on items'));
  assert.match(p, /no CPU ceiling/);
});

test('a skipped 100× scale shows its reason', () => {
  const m = section(html(), 'method');
  assert.match(m, /100×.*skipped/);
  assert.match(m, /seeding 10x took 3 min/);
  assert.match(m, /--scale 100/);
});

test('report discloses built rows, emulation and weakened isolation', () => {
  const run = { emulated: 'arm64', isolation: 'weakened', hostReach: ['172.18.0.1:5432'] };
  const c = fixture({ run });
  c.findings[1].unmapped = true;
  const h = html(c);
  assert.match(h, /emulated: numbers are much slower than native/);
  assert.match(h, /rows point at built files \(no source maps\)/);
  assert.match(h, /isolation weakened/);
  assert.match(h, /172\.18\.0\.1:5432/);
  assert.match(h, /shop-abc12345/);
});

test('text is escaped', () => {
  const verdict = { text: '<script>alert(1)</script>', doFirst: 'p1' };
  const c = fixture({ data: { verdict, notMeasured: ['<img src=x onerror=1>'] } });
  c.data.proposals[1].title = 'A "quoted" <b>title</b>';
  const h = html(c);
  assert.doesNotMatch(h, /<script>alert|<img src=x|<b>title/);
  assert.match(h, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('summary lists do-first and proposals', () => {
  const md = renderSummary(fixture());
  assert.match(md, /The API loads every item\./);
  assert.match(md, /Do first.*Cache the item list/);
  assert.ok(md.indexOf('Cache the item list') < md.indexOf('Add an index on items'));
  assert.match(md, /measured/);
});

test('agent-supplied where.line and effort numbers are escaped in the report', () => {
  const c = fixture();
  c.data.proposals[1].where = [{ file: 'src/items.js', line: '<script>alert(1)</script>' }];
  c.data.proposals[1].effort.lines = '<img src=x onerror=alert(1)>';
  c.data.proposals[1].expectedPct = ['<u>', 30];
  const h = html(c);
  assert.doesNotMatch(h, /<script>alert|<img src=x|<u>/);
});

test('summary lists failed endpoints and missing profiles under Not measured, without undefined labels', () => {
  const c = fixture({ run: { project: '/work/shop/' } });
  c.findings[10].profileMissing = 'the agent never wrote';
  c.labels = {};
  const md = renderSummary(c);
  const nm = md.split('## Not measured')[1] ?? '';
  assert.match(nm, /POST \/pay.* at 1× failed in the sandbox/);
  assert.match(nm, /Profile at 10×.*the agent never wrote/);
  assert.match(md, /^# shop performance summary/);
  assert.doesNotMatch(md, /undefined/);
});

const GIT = { head: 'a'.repeat(40), dirty: false, root: '/work/shop', rel: '' };
const trialOf = (n, proposal, revs = []) => ({ trial: { n, proposal, slug: 'x', scale: 1, target: 'GET /items' }, revs, chat: { messages: [] } });
const act = (h, id) => h.split(`data-act="${id}"`)[1]?.split('</div>')[0] ?? '';

test('report hides Try without git', () => {
  const none = html();
  assert.match(act(none, 'p1'), /<button[^>]*disabled[^>]*>Try this fix/);
  assert.match(act(none, 'p1'), /trials need a git repository with at least one commit/);
  const git = html(fixture({ run: { git: GIT } }));
  assert.match(act(git, 'p1'), /<button class="trybtn" data-proposal="p1" data-request="Try proposal p1 of run [^"]+ with performance-lab">Try this fix/);
});

test('report links an existing trial instead of Try', () => {
  const c = fixture({ run: { git: GIT } });
  c.trials = [trialOf(3, 'p1')];
  const a = act(html(c), 'p1');
  assert.match(a, /data-trial="3"[^>]*>Open trial #3/);
  assert.doesNotMatch(a, /data-proposal/);
  assert.match(act(html(c), 'p2'), /data-proposal="p2"/);
});

test('report shows the conflict line', () => {
  const c = fixture({ run: { git: GIT } });
  c.trials = [trialOf(4, 'p2', [{ rev: 1, status: 'done', diff: { files: ['src/items.js'] } }])];
  assert.match(act(html(c), 'p1'), /touches files #4 changed: merge #4 first/);
  assert.doesNotMatch(act(html(c), 'p2'), /touches files/);
});

test('trials section states trials are measured alone', () => {
  const c = fixture({ run: { git: GIT } });
  const measure = { goal: 'speed', target: 'GET /items', groups: { base: [100, 100, 100], candidate: [60, 60, 60], control: [100, 100, 100] },
    ratio: { low: 1.6, point: 1.67, high: 1.7 }, noise: 0.01, verdict: 'faster' };
  c.trials = [trialOf(3, 'p1', [{ rev: 1, status: 'done', measure, responses: { status: 'same' }, steps: [] }])];
  const t = section(html(c), 'trials');
  assert.match(t, /Each trial is measured alone; their combined effect is unknown until they are merged and profiled again\./);
  assert.match(t, /#3/);
  assert.match(t, /v1/);
  assert.match(t, /p50 GET \/items: 100 → 60 ms \(−40%\)/);
  assert.match(html(c), /<a href="#trials">Trials · 1<\/a>/);
});

test('evidence names where a timing or resource ref came from', () => {
  const c = fixture();
  c.timing[1].windows = [{ resources: { memoryPeak: 900, readPerRequest: 0 } }];
  c.data.ruledOut[0].evidence = [{ ref: 'route:1:GET /items', note: 'a' }, { ref: 'res:1:memory', note: 'b' }, { ref: 'io:1:read', note: 'c' }];
  assert.match(section(html(c), 'ruled-out'), /a<span class="src">load test<\/span>.*b<span class="src">container<\/span>.*c<span class="src">container</s);
});
