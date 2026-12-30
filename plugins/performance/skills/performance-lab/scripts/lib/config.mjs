import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { checkRequirements, pythonLaunch } from './launch.mjs';
import { checkPackages } from './npm-deps.mjs';

const str = (v) => typeof v === 'string' && v !== '';
const num = (v) => Number.isFinite(v);
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v, ok) => Array.isArray(v) && v.every(ok);
const strs = (v) => list(v, str);
const oneOf = (...xs) => (v) => xs.includes(v);

// field -> [validator, required]
function check(o, spec, where) {
  if (!obj(o)) throw new Error(`${where} must be an object`);
  for (const [key, [ok, required]] of Object.entries(spec)) {
    const bad = o[key] === undefined ? required : !ok(o[key]);
    if (bad) throw new Error(`${where}.${key} is missing or invalid`);
  }
  return o;
}

const SERVICE = { name: [str, true], image: [str, true], env: [obj, false] };
const SANDBOX = {
  runtime: [oneOf('node', 'python'), true], kind: [oneOf('server', 'script'), true],
  command: [(v) => strs(v) && v.length > 0, true], env: [obj, true],
  services: [(v) => list(v, (s) => check(s, SERVICE, 'services') && true), true],
  port: [(v) => Number.isInteger(v) && v > 0 && v < 65536, false], readyPath: [str, false],
  dockerfile: [str, false], buildArgs: [obj, false], bootstrap: [strs, false],
  exclude: [strs, false], runtimeBin: [str, false], python: [obj, false],
  postgres: [(v) => obj(v) && Object.values(v).every(str), false],
  volumes: [(v) => list(v, (x) => str(x.name) && str(x.path)), false],
};
const REQUEST = {
  name: [str, true], method: [str, true], path: [str, true], weight: [(v) => num(v) && v > 0, true],
  body: [() => true, false], headers: [obj, false], expect: [(v) => list(v, num), false],
};
const LIMITS = ['maxMemory', 'maxCpu', 'maxRead', 'maxWrite'];
const WORKLOAD = {
  target: [str, true], seconds: [(v) => num(v) && v > 0, true], clients: [(v) => num(v) && v > 0, true],
  requests: [(v) => Array.isArray(v) && v.length > 0 && list(v, (r) => check(r, REQUEST, 'requests') && true), true],
  // An unknown key is refused: a misspelt limit would silently never be checked.
  limits: [(v) => obj(v) && Object.entries(v).every(([k, x]) => LIMITS.includes(k) && num(x) && x > 0), false],
};

export function validateSandbox(o) {
  check(o, SANDBOX, 'sandbox');
  if (o.kind === 'server') check(o, { port: [num, true], readyPath: [str, true] }, 'sandbox');
  return o;
}

export const validateWorkload = (o) => check(o, WORKLOAD, 'workload');

export function applyConfig(runDir) {
  const { run, scenario, lab } = openRun(runDir);
  const dir = join(lab, 'runs', run.id);
  const [sandbox, workload] = ['sandbox.json', 'workload.json']
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
  validateSandbox(sandbox);
  validateWorkload(workload);
  const python = sandbox.runtime === 'python' ? { python: pythonLaunch(sandbox) } : {};
  if (sandbox.runtime === 'python') checkRequirements(run.project);
  if (sandbox.runtime === 'node' && !sandbox.dockerfile) checkPackages(run.project);
  writeInside(dir, 'scenario.json', { ...scenario, sandbox: { ...sandbox, ...python }, workload,
    limits: workload.limits });
}
