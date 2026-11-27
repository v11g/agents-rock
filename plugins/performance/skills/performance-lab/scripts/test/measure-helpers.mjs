import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeCompose } from '../lib/compose.mjs';
import { readJson } from './helpers.mjs';
import { upRun, SANDBOX } from './up-helpers.mjs';

export const PROFILE = readJson(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'node', 'two.cpuprofile'));
export const WORKLOAD = { target: 'http://app:3000', seconds: 5, clients: 2,
  requests: [{ name: 'list', method: 'GET', path: '/items', weight: 1 }] };
export const LOAD_OUT = JSON.stringify({ seconds: 5, endpoints: { list: { count: 10, ok: 10, failed: 0, cancelled: 0,
  failRate: 0, rps: 2, p50: 5, p95: 9, p99: 9, latencySumMs: 50 } } });
export const PG_OUT = JSON.stringify([{ query: 'SELECT * FROM items', calls: 20, total_exec_time: 10, mean_exec_time: 0.5, rows: 200 }]);
export const state = (s, code = 0) => JSON.stringify({ Service: 'app', ID: 'c0ffee', State: s, ExitCode: code }) + '\n';

// Fake docker hook: writes files into <dest>/perf, as docker cp of /perf does; only when dest matches only (a regex source).
export const writePerf = (files, only = '') => `if (new RegExp(${JSON.stringify(only)}).test(args.at(-1))) {
  const fs = await import('node:fs'); const d = args.at(-1) + '/perf'; fs.mkdirSync(d, { recursive: true });
  for (const [f, c] of Object.entries(${JSON.stringify(files)})) fs.writeFileSync(d + '/' + f, c); }`;
// Fake docker hook body run with n = how many times this hook ran (counted in file), e.g. to vary windows.
export const nth = (file, body) => `const n = await (async () => { const fs = await import('node:fs'); const f = ${JSON.stringify(file)};
  const k = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1; fs.writeFileSync(f, String(k)); return k; })();
${body}`;
export const NODE_PERF = { '1-0.cpuprofile': JSON.stringify(PROFILE), '1-0.maps.json': '{}' };
export const WINDOW = [
  ['ps -a --format json app', 0, state('running')],
  ['/workload\\.mjs /workload\\.json', 0, LOAD_OUT],
  ['-At -c SELECT coalesce', 0, PG_OUT],
  ['cp app:/perf', 0, '', writePerf(NODE_PERF)],
];
export const SCRIPT = { ...SANDBOX, kind: 'script', services: [], bootstrap: undefined, postgres: undefined };

// A run that is already up (compose.json written), with a configured workload and frame context: responses first.
export function measureRun(responses = [], sandbox = SANDBOX) {
  const r = upRun([...responses, ...WINDOW], sandbox);
  const scenario = readJson(join(r.dir, 'scenario.json'));
  writeFileSync(join(r.dir, 'scenario.json'), JSON.stringify({ ...scenario, workload: WORKLOAD, imageRoot: '/app',
    projectFiles: ['src/a.js', 'src/b.js'], imageFiles: [] }));
  writeCompose(r.dir, { name: `perf-${r.run.projectHash}-${r.run.id}` });
  return r;
}

// A build/run that hangs until SIGINT, then notes its exit 200 ms later.
export const HANG = "await new Promise(() => { process.on('SIGINT', () => setTimeout(() => { note({ exited: true }); process.exit(130); }, 200)); setTimeout(() => {}, 60000); })";
