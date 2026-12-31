import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checked, checkData } from '../lib/check.mjs';
import { resolveRef } from '../lib/refs.mjs';
import { cli, readJson, setup } from './helpers.mjs';

const FN = { file: 'src/a.js', line: 10, name: 'hot', share: 0.4 };
const LIST = { failRate: 0 };
const FINDINGS = {
  1: { scale: 1, timeKind: 'cpu', functions: [FN, { file: 'src/b.js', line: 3, name: 'cold', share: 0.1 }],
    endpoints: { list: LIST, pay: { failRate: 0.6 } }, queries: [{ query: 'SELECT * FROM items', share: 0.2 }] },
  10: { scale: 10, timeKind: 'cpu', functions: [], endpoints: { list: LIST, pay: { failRate: 0.1 } }, queries: [] },
  100: { scale: 100, timeKind: 'cpu-sampled', functions: [{ file: 'app.py', line: 3, name: 'f', share: 0.5 }],
    endpoints: { list: LIST }, queries: [] },
};
const route = { count: 100, ok: 100, failed: 0, failRate: 0, rps: 60, p50: 5, p95: 41, p99: 80 };
const res = (memoryPeak, cpuMsPerRequest) => ({ resources: { memoryPeak, cpuMsPerRequest, readPerRequest: 0, writePerRequest: null } });
const timed = (excluded, routes = { list: route }) => ({ windows: [res(100, 2), res(300, 4), res(200, 3)], summary: { routes, excluded } });
const TIMING = { 1: timed(['pay']), 10: timed([], { list: route, pay: route }), 100: timed([]) };
const EV = { findings: FINDINGS, timing: TIMING };
const FN_REF = 'fn:1:src/a.js:10';
const proposal = (o = {}) => ({ id: 'p1', dimension: 'speed', title: 'Cache the list result', change: { kind: 'cache' }, where: [{ file: 'src/a.js' }],
  evidence: [{ ref: FN_REF, note: 'hot' }, { ref: 'endpoint:1:list', note: 'slow' }], ceiling: { ref: FN_REF },
  expectedPct: [10, 30], effort: { lines: 20, risk: 'low', note: 'small' }, check: 'rerun', ...o });
const data = (...ps) => ({ stack: ['node', 'express'], verdict: { text: 'x', doFirst: 'p1' }, proposals: ps, ruledOut: [], suspected: [], notMeasured: [] });
const ev = (...refs) => proposal({ evidence: refs.map((ref) => ({ ref, note: '' })) });
const run = (...ps) => checkData(data(...ps), EV);
const has = (ps, re) => ps.some((p) => re.test(p));

test('clean data has no problems and measured label', () => {
  const r = run(proposal());
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.labels, { p1: 'measured' });
});

test('evidence from an excluded route is a problem, also through a ladder ref', () => {
  for (const ref of ['route:1:pay', 'endpoint:1:pay', 'ladder:pay']) {
    assert.ok(has(run(ev(FN_REF, ref)).problems, /route failed in the sandbox/), ref);
  }
});

test('a ceiling ref outside the evidence is a problem', () => {
  const r = run(proposal({ evidence: [{ ref: 'endpoint:1:list', note: '' }] }));
  assert.ok(has(r.problems, /ceiling ref must also be in evidence/));
});

test('reversed, negative or null expected ranges are problems', () => {
  for (const pct of [[30, 10], [-1, 10], null, [1, NaN]]) {
    assert.ok(has(run(proposal({ expectedPct: pct })).problems, /expectedPct/), JSON.stringify(pct));
  }
});

test('a database-only proposal needs ceiling null', () => {
  const db = { change: { kind: 'index' }, evidence: [{ ref: 'query:1:0', note: 'src/a.js issues it' }, { ref: 'endpoint:1:list', note: '' }] };
  assert.ok(has(run(proposal({ ...db, ceiling: null })).problems, /expectedPct/));
  assert.deepEqual(run(proposal({ ...db, ceiling: null, expectedPct: undefined })).problems, []);
});

test('an unresolved ref is a problem', () => {
  for (const ref of ['fn:1:src/a.js:99', 'query:1:5', 'endpoint:1:nope', 'route:5:list', 'ladder:nope', 'res:5:cpu', 'res:1:disk', 'io:1:cpu', 'junk']) {
    assert.ok(has(run(ev(ref)).problems, /unresolved ref/), ref);
  }
});

test('no evidence is a problem and labels guess', () => {
  const r = run(proposal({ evidence: [], ceiling: null, expectedPct: undefined }));
  assert.ok(has(r.problems, /no evidence: move it to suspected/));
  assert.equal(r.labels.p1, 'guess');
});

test('ceiling must be a function ref', () => {
  assert.ok(has(run(proposal({ ceiling: { ref: 'endpoint:1:list' } })).problems, /ceiling must be a function ref/));
});

test('a python function ref cannot be a ceiling', () => {
  const py = proposal({ where: [{ file: 'app.py' }], evidence: [{ ref: 'fn:100:app.py:3', note: '' }], ceiling: { ref: 'fn:100:app.py:3' } });
  assert.ok(has(run(py).problems, /Python/));
  assert.deepEqual(run({ ...py, ceiling: null, expectedPct: undefined }).problems, []);
});

test('expected above ceiling is a problem', () => {
  assert.ok(has(run(proposal({ expectedPct: [10, 41] })).problems, /above the ceiling/));
  assert.deepEqual(run(proposal({ expectedPct: [10, 40] })).problems, []);
});

test('a ceiling function outside where is a problem', () => {
  assert.ok(has(run(proposal({ where: [{ file: 'src/other.js' }] })).problems, /not in where/));
});

test('a proposal id may not clash with a page address', () => {
  const r = run(...['summary', 'speed', 'history', 't3', 'p1', 'tea'].map((id) => proposal({ id })));
  const clash = r.problems.filter((p) => /id clashes with a page address; use p1, p2/.test(p)).map((p) => p.split(':')[0]);
  assert.deepEqual(clash, ['summary', 'speed', 'history', 't3']);
});

test('effort and change kind are checked', () => {
  const r = run(proposal({ effort: { lines: 0, risk: 'wild' }, change: { kind: 'rewrite' } }));
  assert.ok(has(r.problems, /effort.lines/) && has(r.problems, /effort.risk/) && has(r.problems, /change.kind/));
});

test('two refs about the same file label measured', () => {
  const r = run(proposal({ ceiling: null, expectedPct: undefined, evidence: [{ ref: FN_REF, note: '' }, { ref: 'query:1:0', note: 'issued from src/a.js' }] }));
  assert.equal(r.labels.p1, 'measured');
});

test('two unrelated refs label measured-one-source', () => {
  const r = run(proposal({ ceiling: null, expectedPct: undefined, title: 'Tune it',
    evidence: [{ ref: 'fn:1:src/b.js:3', note: '' }, { ref: 'endpoint:1:list', note: '' }] }));
  assert.equal(r.labels.p1, 'measured-one-source');
});

test('replace Express with Fastify is a problem', () => {
  assert.ok(has(run(proposal({ title: 'Replace Express with Fastify' })).problems, /changes the stack/));
});

test('rewrite the service using Rust is a problem', () => {
  assert.ok(has(run(proposal({ effort: { lines: 5, risk: 'low', note: 'rewrite the service using Rust' } })).problems, /changes the stack/));
});

test('the project own runtime and framework are not stack changes', () => {
  assert.deepEqual(run(proposal({ title: 'Move the cache in Express middleware' })).problems, []);
});

test('ruledOut refs must resolve', () => {
  const d = { ...data(), ruledOut: [{ title: 't', why: 'w', dimension: 'speed', evidence: ev('fn:1:nope.js:1').evidence }] };
  assert.ok(has(checkData(d, EV).problems, /unresolved ref/));
});

test('clean data prints data clean, problems exit 1', () => {
  const { project } = setup();
  const { runDir } = JSON.parse(cli('init', project).out);
  mkdirSync(join(runDir, 'findings'));
  writeFileSync(join(runDir, 'findings', '1.json'), JSON.stringify(FINDINGS[1]));
  mkdirSync(join(runDir, 'timing'));
  writeFileSync(join(runDir, 'timing', '1.json'), JSON.stringify(TIMING[1]));
  writeFileSync(join(runDir, 'data.json'), JSON.stringify(data(proposal())));
  assert.deepEqual([cli('check', runDir).status, cli('check', runDir).out.trim()], [0, 'data clean']);
  writeFileSync(join(runDir, 'data.json'), JSON.stringify(data(proposal({ evidence: [] }))));
  const bad = cli('check', runDir);
  assert.equal(bad.status, 1);
  assert.match(bad.err, /p1: no evidence/);
});

test('route and endpoint refs resolve from the timing windows, not the findings', () => {
  for (const ref of ['route:1:list', 'endpoint:1:list']) {
    const r = resolveRef(ref, EV);
    assert.deepEqual([r.kind, r.item.p95, r.scale, r.name], ['route', 41, 1, 'list'], ref);
  }
  assert.equal(resolveRef('ladder:list', EV).item.p95, 41);
});

test('resource refs resolve to the window median, and null is not measured', () => {
  assert.deepEqual([resolveRef('res:1:memory', EV).item, resolveRef('res:1:cpu', EV).item, resolveRef('io:1:read', EV).item], [200, 3, 0]);
  assert.equal(resolveRef('io:1:write', EV).error, 'io:1:write: not measured (unavailable)');
  const windows = [{ resources: null }];
  const script = { findings: FINDINGS, timing: [null, { windows }] };
  assert.equal(resolveRef('res:1:memory', script).error, 'res:1:memory: not measured (unavailable)');
});

test('an app-wide reading is not a second source about one place', () => {
  const r = run(proposal({ title: 'Cut memory', ceiling: null, expectedPct: undefined,
    evidence: [{ ref: 'res:1:memory', note: 'memory peak' }, { ref: 'fn:1:src/b.js:3', note: '' }] }));
  assert.deepEqual([r.problems, r.labels.p1], [[], 'measured-one-source']);
});

test('every proposal and ruled-out item needs a dimension', () => {
  const list = 'dimension must be one of speed, latency, memory, leak, io, database, size';
  assert.deepEqual(run(proposal({ dimension: undefined })).problems, [`p1: ${list}`]);
  const d = { ...data(), ruledOut: [{ title: 't', why: 'w', dimension: 'fast', evidence: [] }] };
  assert.deepEqual(checkData(d, EV).problems, [`ruled out "t": ${list}`]);
});

test('only speed and latency proposals have a ceiling', () => {
  assert.deepEqual(run(proposal({ dimension: 'latency' })).problems, []);
  assert.deepEqual(run(proposal({ dimension: 'memory' })).problems, ['p1: a memory proposal has no ceiling: set ceiling null']);
  assert.deepEqual(run(proposal({ dimension: 'io' })).problems, ['p1: an io proposal has no ceiling: set ceiling null']);
});

test('a run made by 0.1 is refused', () => {
  const { project } = setup();
  const { runDir } = JSON.parse(cli('init', project).out);
  const { labVersion, ...old } = readJson(join(runDir, 'run.json'));
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(old));
  assert.throws(() => checked(runDir), { message: 'made by performance-lab 0.1 — start a new run' });
});

test('a verdict without text is a problem', () => {
  for (const verdict of [undefined, { doFirst: 'p1' }, { text: '  ' }]) {
    const r = checkData({ ...data(proposal()), verdict }, EV);
    assert.deepEqual(r.problems, ['verdict.text is missing: write the answer sentence of the report']);
  }
});
