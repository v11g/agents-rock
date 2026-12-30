import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRun, record } from './lab.mjs';
import { DEADLINES, compose, docker, tail } from './docker.mjs';
import { buildBase, buildPerf } from './build.mjs';
import { buildCompose, writeCompose } from './compose.mjs';
import { stageProject } from './stage.mjs';
import { checkLocalDaemon, emulated, engineMajor } from './host.mjs';
import { verifyIsolation } from './isolation.mjs';
import { recordFiles } from './inspect.mjs';
import { guard } from './teardown.mjs';
import { sweep } from './sweep.mjs';

const SCRIPTS = fileURLToPath(new URL('../', import.meta.url));

export async function must(pending, what) {
  const r = await pending;
  if (r.aborted) throw new Error(`${what} was cancelled`);
  if (r.timedOut) throw new Error(`${what} passed its deadline and was stopped`);
  if (r.code !== 0) throw new Error(`${what} failed:\n${tail(r)}`);
  return r;
}

// A remote daemon or an engine without isolated gateways stops the run before any build.
async function preflight(dir, opts) {
  const major = await engineMajor();
  if (major < 28 && !opts.allowHostReach) {
    throw new Error(`Docker Engine ${major} cannot cut the sandbox off from this machine (needs 28+); upgrade Docker, or pass --allow-host-reach`);
  }
  record(dir, { engine: major, isolation: major >= 28 ? 'enforced' : 'weakened', ...(opts.allowHostReach && { allowHostReach: true }) });
  return major;
}

async function images(dir, sandbox, opts) {
  const { staged } = await stageProject(openRun(dir).run.project, join(dir, 'src'), sandbox.exclude);
  const image = await buildPerf(dir, await buildBase(dir, sandbox, { allowBuildNetwork: opts.allowBuildNetwork }));
  if (emulated(image.arch)) record(dir, { emulated: image.arch });
  await recordFiles(dir, { image, sandbox, staged });
  return image;
}

// Only loader runs while the host is probed: no service image has run its entrypoint yet.
async function isolate(dir, name, opts) {
  await must(compose(dir, ['up', '-d', '--no-deps', 'loader']), 'starting loader');
  const reached = await verifyIsolation(dir, name);
  if (!reached.length) return;
  if (!opts.allowHostReach) throw new Error(`the sandbox can reach this machine's services (${reached.join(', ')}); ask the human`);
  record(dir, { hostReach: reached, isolation: 'weakened' });
}

async function services(dir, sandbox) {
  const names = sandbox.services.map((s) => s.name);
  if (names.length) await must(compose(dir, ['up', '-d', '--wait', ...names]), 'starting services');
  for (const f of ['probe.mjs', 'workload.mjs']) await must(compose(dir, ['cp', join(SCRIPTS, f), `loader:/${f}`]), `copying ${f}`);
}

async function bootstrap(dir, sandbox, name) {
  if (!sandbox.bootstrap?.length) return;
  const [bin, ...args] = sandbox.bootstrap;
  const container = `${name}-bootstrap`;
  const argv = ['run', '--rm', '--no-deps', '--name', container, '--entrypoint', bin, 'app', ...args];
  const r = await compose(dir, argv, { deadline: DEADLINES.bootstrap });
  if (r.timedOut) await docker(['kill', container]);
  await must(r, 'bootstrap');
  const pg = sandbox.postgres;
  const sql = 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements';
  if (pg) await must(compose(dir, ['exec', '-T', pg.service, 'psql', '-U', pg.user, '-d', pg.db, '-c', sql]), 'creating pg_stat_statements');
}

// flags: e.g. --force-recreate, so a profile window starts with a fresh /perf.
export async function startApp(dir, sandbox, { flags = [], override } = {}) {
  if (sandbox.kind !== 'server') return;
  await must(compose(dir, ['up', '-d', '--no-deps', ...flags, 'app'], { override }), 'starting the app');
  const url = `http://app:${sandbox.port}${sandbox.readyPath}`;
  const r = await compose(dir, ['exec', '-T', 'loader', 'node', '/probe.mjs', url, '180'], { deadline: DEADLINES.probe });
  if (r.code !== 0) throw new Error(`the app never answered at ${url} within 180 s`);
}

// lab.mjs up: sweep, stage, build, compose, isolation check, services, bootstrap, app. Any failure tears down.
export async function up(runDir, opts = {}) {
  const { run, scenario, lab } = openRun(runDir);
  if (run.endedAt) throw new Error(`run ${run.id} has already ended; start again with lab.mjs init "${run.project}" --from ${run.id}`);
  await checkLocalDaemon();
  await sweep();
  const { sandbox } = scenario;
  if (!sandbox) throw new Error('no sandbox in scenario.json; run lab.mjs config first');
  const dir = join(lab, 'runs', run.id);
  const engineMajor = await preflight(dir, opts);
  return guard(dir, opts, async () => {
    const image = await images(dir, sandbox, opts);
    const file = buildCompose(sandbox, { ...run, dir }, { image, engineMajor, allowHostReach: opts.allowHostReach });
    writeCompose(dir, file);
    await isolate(dir, file.name, opts);
    await services(dir, sandbox);
    await bootstrap(dir, sandbox, file.name);
    await startApp(dir, sandbox);
    return { runDir: dir, up: true };
  });
}
