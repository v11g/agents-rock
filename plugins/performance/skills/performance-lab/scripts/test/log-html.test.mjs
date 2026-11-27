import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { logGroups, logHtml } from '../lib/log-html.mjs';
import { ansiToHtml } from '../lib/ansi.mjs';
import { chatFragment, logFragment } from '../lib/fragments.mjs';
import { addMessage } from '../lib/trial-inbox.mjs';
import { tdir } from '../lib/trial-paths.mjs';
import { trial, trialRun } from './revision-helpers.mjs';

const STREAM = readFileSync(new URL('./fixtures/trial/edit-stream.jsonl', import.meta.url), 'utf8');
const line = (o) => JSON.stringify(o);
const LOG = [line({ perf: 'step', n: 0, name: 'branch' }), line({ perf: 'out', text: 'on perf/1-x-v1' }),
  line({ perf: 'step', n: 1, name: 'edit' }), STREAM.trim(), line({ perf: 'step', n: 2, name: 'sandbox' }),
  line({ perf: 'out', text: 'building <app>' }), 'not json'].join('\n');
const STEPS = [['branch', 'done', 40], ['edit', 'done', 48000], ['sandbox', 'running', 0], ['measure', 'pending', 0],
  ['record', 'pending', 0]].map(([name, status, ms]) => ({ name, status, ms }));

test('log groups follow steps with commands and output', () => {
  const g = logGroups(LOG, STEPS);
  assert.deepEqual(g.map((x) => [x.n, x.name, x.status, x.ms, x.items.length]),
    [[0, 'branch', 'done', 40, 1], [1, 'edit', 'done', 48000, 5], [2, 'sandbox', 'running', 0, 2], [3, 'measure', 'pending', 0, 0], [4, 'record', 'pending', 0, 0]]);
  assert.deepEqual(g[0].items, [{ out: 'on perf/1-x-v1' }]);
  const edit = g[1].items;
  assert.deepEqual(edit.slice(0, 4).map((i) => i.cmd), ['Read /work/wt/a.js', 'Read /work/secret/id_rsa', 'Bash rm .git', 'Edit /work/wt/a.js']);
  assert.equal(edit[0].out, '1\tconst a = 1;\n2\t');
  assert.match(edit[1].out, /requested permissions to read/);
  assert.match(edit[4].out, /^Results for all 14 steps/);
  assert.deepEqual(g[2].items, [{ out: 'building <app>' }, { out: 'not json' }]);
});

test('running and failed steps are open', () => {
  const steps = STEPS.map((s, i) => (i === 1 ? { ...s, status: 'failed' } : s));
  const html = logHtml(logGroups(LOG, steps));
  const opened = [...html.matchAll(/<details[^>]*\bopen\b[^>]*>.*?<span class="ic (\w+)">(.)/g)].map((m) => [m[1], m[2]]);
  assert.deepEqual(opened, [['fail', '✗'], ['now', '●']]);
  assert.match(html, /✔.*on perf\/1-x-v1/);
  assert.match(html, /○/);
  assert.match(html, /48\.0 s/);
  assert.match(html, /building &lt;app&gt;/);
  assert.equal((logHtml(logGroups(LOG, STEPS), { open: [0] }).match(/ open>/g) ?? []).length, 2, 'a step the page keeps open');
});

test('ansi colours become spans and html is escaped', () => {
  assert.equal(ansiToHtml('\x1b[1;31m<b>\x1b[0m ok'), '<span class="a-1"><span class="a-31">&lt;b&gt;</span></span> ok');
  assert.equal(ansiToHtml('\x1b[92mgreen'), '<span class="a-92">green</span>', 'an open span is closed at the end');
  assert.equal(ansiToHtml('a\x1b[2Kb\x1b]0;title\x07c\x1b[4md\x1b[38;5;1me'), 'abcde', 'other sequences are dropped');
  assert.equal(ansiToHtml('"\'&'), '&quot;&#39;&amp;');
});

test('fragments show a revision log and the chat, escaped', { timeout: 30e3 }, () => {
  const r = trialRun();
  const n = trial(r.dir, 'p1', 'x');
  appendFileSync(join(tdir(r.dir, n), 'v1.log'), `${line({ perf: 'step', n: 0, name: 'branch' })}\n${line({ perf: 'out', text: '<x>' })}\n`);
  assert.match(logFragment(r.dir, n, 1), /<details[\s\S]*&lt;x&gt;/);
  assert.equal(logFragment(r.dir, n, 9), '');
  addMessage(r.dir, n, '<i>hi</i>');
  assert.match(chatFragment(r.dir, n), /class="m you"><small>You, waiting<\/small>&lt;i&gt;hi&lt;\/i&gt;/);
});
