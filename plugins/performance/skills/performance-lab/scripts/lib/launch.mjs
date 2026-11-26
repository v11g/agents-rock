import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { canon, within } from './paths.mjs';

const HINT = 'run one worker as a module, e.g. python -m uvicorn app:app (the sampler cannot follow forked workers)';
const SERVERS = { uvicorn: 'uvicorn', hypercorn: 'hypercorn', 'waitress-serve': 'waitress' };
const MULTI = /^(--workers|-w|--processes)(=|$)/;
const OP = '(===?|~=|!=|<=?|>=?)\\s*[\\w.*+!-]+';
const REQ = new RegExp(`^[A-Za-z0-9][\\w.-]*(\\[[\\w.,\\s-]*\\])?\\s*(${OP}(\\s*,\\s*${OP})*)?\\s*(;[^@]*)?$`);
const INCLUDE = /^(-r|--requirement|-c|--constraint)(?:\s+|=)(\S+)$/;

function rejectWorkers(cmd, env) {
  const multi = (a, i) => MULTI.test(a) && (a.includes('=') ? a.split('=')[1] : cmd[i + 1]) !== '1';
  const bad = cmd.some((a, i) => /(^|\/)gunicorn(\.|$)/.test(a) || /^--reload(-dir)?(=|$)/.test(a) || multi(a, i));
  const devServer = cmd.includes('runserver') || cmd.includes('run');
  const reloadEnv = /^(1|true)$/i.test(env.UVICORN_RELOAD ?? '') || env.FLASK_DEBUG === '1';
  const debug = devServer && (cmd.includes('--debug') || /^true$/i.test(env.DEBUG ?? ''));
  if (bad || reloadEnv || debug) throw new Error(`${cmd.join(' ')}: ${HINT}`);
}

function declared(p) {
  if (!Array.isArray(p.args)) throw new Error('sandbox.python.args must be a list');
  if (Boolean(p.script) === Boolean(p.module)) throw new Error('sandbox.python needs exactly one of script and module');
  return p;
}

// Python apps run under perf_run.py, so the command is reduced to {script|module, args}.
// shortcut: interpreter flags before the script (python -u app.py) are not parsed; declare sandbox.python then.
export function pythonLaunch(sandbox) {
  rejectWorkers(sandbox.command, sandbox.env ?? {});
  const launch = sandbox.python ? declared(sandbox.python) : derived(sandbox.command);
  // Checked on the effective launch too: a declared sandbox.python may differ from command.
  rejectWorkers([launch.module ?? launch.script, ...launch.args], sandbox.env ?? {});
  return launch;
}

function derived([first, ...rest]) {
  const server = SERVERS[basename(first)];
  if (server) return { module: server, args: rest };
  if (!/^python[\d.]*$/.test(basename(first))) throw new Error(`cannot run ${first} under the sampler; set sandbox.python`);
  return rest[0] === '-m' ? { module: rest[1], args: rest.slice(2) } : { script: rest[0], args: rest.slice(1) };
}

function checkFile(file, project, seen) {
  if (seen.has(file)) return;
  seen.add(file);
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    const include = INCLUDE.exec(line);
    const target = include && resolve(dirname(file), include[2]);
    if (target && within(canon(project), canon(target))) checkFile(target, project, seen);
    else if (line && (include || !REQ.test(line))) throw new Error(`requirements: only plain "name[extras] specifier" lines are allowed: ${raw.trim()}`);
  }
}

// Dependency policy: no local paths, -e, VCS, direct URLs or pip options; -r/-c only to files inside the project.
export function checkRequirements(project) {
  const file = resolve(project, 'requirements.txt');
  if (existsSync(file)) checkFile(file, project, new Set());
}
