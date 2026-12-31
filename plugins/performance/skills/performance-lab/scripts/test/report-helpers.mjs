import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkData } from '../lib/check.mjs';
import { newRun, record, writeInside } from '../lib/lab.mjs';
import { setup } from './helpers.mjs';
import { limits } from './model-helpers.mjs';

let last;

const ep = (p95, failRate = 0) => ({ count: 100, ok: 100, failed: 0, cancelled: 0, failRate, rps: 60, p50: p95 / 2, p95, p99: p95 * 2 });
const fn = (name, [file, line], share) => ({ name, file, line, share, selfShare: share / 2, self: 1, total: 2 });
const at = (scale, p95, extra) => ({ scale, cpuSeconds: 10, timeKind: 'cpu', hidden: 3, unmapped: false,
  functions: [fn('loadAll', ['src/items.js', 42], 0.4), fn('sortIds', ['src/sort.js', 7], 0.1)],
  endpoints: { 'GET /items': ep(p95), 'POST /pay': ep(0, 0.8) }, queries: [{ query: 'SELECT * FROM items', share: 0.2 }], ...extra });

const timed = (p95) => ({ windows: [{ resources: null }], limits: limits(), summary: { routes: { 'GET /items': ep(p95) }, excluded: ['POST /pay'] } });

const cpu = { id: 'p1', dimension: 'latency', title: 'Cache the item list', change: { kind: 'cache' }, where: [{ file: 'src/items.js', line: 42 }],
  evidence: [{ ref: 'fn:1:src/items.js:42', note: 'loadAll takes 40% of CPU' }, { ref: 'route:1:GET /items', note: 'GET /items is slow' }],
  ceiling: { ref: 'fn:1:src/items.js:42' }, expectedPct: [10, 30], effort: { lines: 20, risk: 'low', note: 'small change' }, check: 'rerun the same scenario' };
const db = { id: 'p2', dimension: 'database', title: 'Add an index on items', change: { kind: 'index' }, where: [{ file: 'src/sort.js', line: 7 }],
  evidence: [{ ref: 'query:1:0', note: 'src/sort.js issues it' }, { ref: 'ladder:GET /items', note: 'p95 grows with data' }],
  ceiling: null, effort: { lines: 2, risk: 'low', note: 'one statement' }, check: 'query time drops' };

const base = () => structuredClone({
  data: { stack: ['node'], verdict: { text: 'The API loads every item.', doFirst: 'p1' }, proposals: [db, cpu], ruledOut:
    [{ title: 'Raise the pool', why: 'common cause', dimension: 'latency', evidence: [{ ref: 'endpoint:1:GET /items', note: 'pool idle' }] }],
    suspected: [{ title: 'Missing index', why: 'no index in schema', how: 'read the query log at 100x' }], notMeasured: ['Bulk import was rejected'] },
  findings: { 1: at(1, 41), 10: at(10, 200) },
  timing: { 1: timed(41), 10: timed(200) },
  scales: { 1: { scale: 1, items: 550, seedSeconds: 3 }, 10: { scale: 10, items: 5500, seedSeconds: 30 },
    100: { scale: 100, items: null, seedSeconds: null, skipped: 'seeding 10x took 3 min' } },
  run: { id: '20261125-140200', project: '/work/shop', projectHash: 'abc12345', startedAt: '2026-11-25T14:02:00.000Z',
    isolation: 'enforced', build: { dockerfile: 'generic', buildArgsApplied: false } },
  scenario: { scope: null, scales: [1, 10, 100], sandbox: { runtime: 'node', kind: 'server', command: ['node', 'x.js'], env: {}, services: [], port: 3000, readyPath: '/' },
    workload: { target: 'http://app:3000', seconds: 30, clients: 8, requests: [{ name: 'GET /items', method: 'GET', path: '/items', weight: 85 }, { name: 'POST /pay', method: 'POST', path: '/pay', weight: 15 }] } },
  lab: '/home/u/.performance-lab/shop-abc12345',
  dir: '/home/u/.performance-lab/shop-abc12345/runs/20261125-140200',
});

// over: top-level overrides; data and run merge one level so a test names only what it changes.
export function fixture(over = {}) {
  const c = { ...base(), ...over };
  c.data = { ...base().data, ...over.data };
  c.run = { ...base().run, ...over.run };
  c.labels = checkData(c.data, c).labels;
  return c;
}

export function python() {
  const findings = { 1: at(1, 41, { timeKind: 'cpu-sampled' }), 10: at(10, 200, { timeKind: 'cpu-sampled' }) };
  const proposals = [{ ...cpu, ceiling: null, expectedPct: undefined }];
  const scenario = base().scenario;
  scenario.sandbox.runtime = 'python';
  return fixture({ findings, scenario, data: { proposals } });
}

export function writeRun(dir, c) {
  writeInside(dir, 'scenario.json', c.scenario);
  writeInside(dir, 'data.json', c.data);
  mkdirSync(join(dir, 'findings'), { recursive: true });
  for (const [s, f] of Object.entries(c.findings)) writeInside(dir, `findings/${s}.json`, f);
  for (const [s, t] of Object.entries(c.timing)) writeInside(dir, `timing/${s}.json`, t);
  for (const [s, r] of Object.entries(c.scales)) writeInside(dir, `scales/${s}.json`, r);
}

// The fixture written as a real run folder in a fresh lab; over: extra run.json fields. A `from` run joins the same lab.
export function profiled(c, over = {}) {
  const { project, lab } = over.from ? last : (last = setup());
  const { id, dir } = newRun(lab, { project, from: over.from });
  const { emulated, isolation, hostReach, allowBuildNetwork, build } = c.run;
  record(dir, { emulated, isolation, hostReach, allowBuildNetwork, build });
  writeRun(dir, c);
  return { id, dir, lab };
}
