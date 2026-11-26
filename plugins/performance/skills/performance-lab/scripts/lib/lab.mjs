import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { canon, checkRunId, readJson, within, writeInside } from './paths.mjs';

export { insideDir, writeInside, checkRunId, checkScale } from './paths.mjs';

const labRoot = () => process.env.PERFORMANCE_LAB_HOME || join(homedir(), '.performance-lab');

export const projectHash = (project) =>
  createHash('sha1').update(resolve(project)).digest('hex').slice(0, 8);

export const labDir = (project) =>
  join(labRoot(), `${basename(resolve(project))}-${projectHash(project)}`);

function assertOutside(lab, project) {
  if (within(canon(project), canon(lab))) throw new Error('the lab folder is inside the project; set PERFORMANCE_LAB_HOME elsewhere');
}

function mkdirNew(dir) {
  try {
    mkdirSync(dir);
    return true;
  } catch (e) {
    if (e.code === 'EEXIST') return false;
    throw e;
  }
}

// Same-second runs get -2, -3, ...; mkdir without recursive is the atomic claim.
function claimRunDir(lab) {
  const base = new Date().toISOString().replace(/\.\d+Z$/, '').replace(/[-:]/g, '').replace('T', '-');
  mkdirSync(join(lab, 'runs'), { recursive: true });
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    if (mkdirNew(join(lab, 'runs', id))) return { id, dir: join(lab, 'runs', id) };
  }
}

function baseScenario(lab, opts) {
  const fresh = { scope: opts.scope ?? null, sandbox: null, workload: null, scales: [1, 10, 100] };
  if (!opts.from) return fresh;
  const old = readJson(join(lab, 'runs', checkRunId(opts.from), 'scenario.json'));
  return opts.scope === undefined ? old : { ...old, scope: opts.scope };
}

export function newRun(lab, opts) {
  assertOutside(lab, opts.project);
  const scenario = baseScenario(lab, opts);
  const { id, dir } = claimRunDir(lab);
  const run = { id, project: canon(opts.project), projectHash: projectHash(opts.project) };
  if (opts.from) run.from = opts.from;
  if (opts.from && opts.scope !== undefined) run.scopeOverride = opts.scope;
  writeInside(dir, 'run.json', { ...run, startedAt: new Date().toISOString() });
  writeInside(dir, 'scenario.json', scenario);
  return { id, dir };
}

export function openRun(runDir) {
  const dir = existsSync(runDir) ? realpathSync(runDir) : runDir;
  const lab = dirname(dirname(dir));
  const file = join(dir, 'run.json');
  const ok = basename(dirname(dir)) === 'runs' && existsSync(file) && dirname(lab) === canon(labRoot());
  if (!ok || readJson(file).id !== checkRunId(basename(dir))) throw new Error(`not a run folder: ${runDir}`);
  const run = readJson(file);
  assertOutside(lab, run.project);
  return { run, scenario: readJson(join(dir, 'scenario.json')), lab };
}

// Merges patch into run.json.
export function record(runDir, patch) {
  writeInside(runDir, 'run.json', { ...openRun(runDir).run, ...patch });
}
