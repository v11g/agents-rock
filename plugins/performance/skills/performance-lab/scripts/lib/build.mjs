import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openRun, insideDir, record, writeInside } from './lab.mjs';
import { DEADLINES, docker, imageInfo, tail } from './docker.mjs';
import { pinDockerfile, scanDockerfile } from './dockerfile.mjs';
import { checkPackages } from './npm-deps.mjs';

const ASSETS = fileURLToPath(new URL('../../assets/', import.meta.url));
const IGNORE = 'node_modules\n.git\n.venv\n__pycache__\n';

// Runs one image build (cwd = run dir, labelled for sweep) and records the image right after.
// Past its deadline the build is cancelled and awaited, so no fallback build can start beside it.
async function build(ctx, kind, argv) {
  const tag = `perf-${ctx.run.projectHash}-${ctx.run.id}-${kind}`;
  const labels = [`project=${ctx.run.projectHash}`, `run=${ctx.run.id}`, `dir=${ctx.dir}`]
    .flatMap((l) => ['--label', `performance-lab.${l}`]);
  const r = await docker(['build', '-t', tag, ...argv.slice(0, -1), ...labels, argv.at(-1)], { cwd: ctx.dir, deadline: DEADLINES.build });
  if (r.aborted) throw new Error(`the ${kind} image build was cancelled`);
  if (r.timedOut) throw new Error(`the ${kind} image build passed its ${DEADLINES.build / 60e3} min deadline and was cancelled`);
  // The ID, not the tag, is what down removes: a tag can be moved, the ID names exactly what this run built.
  const id = r.code === 0 && (await imageInfo(tag)).Id;
  if (id) record(ctx.dir, { images: [...(openRun(ctx.dir).run.images ?? []), id] });
  return { ...r, tag };
}

async function buildGeneric(ctx, fallback) {
  if (ctx.sandbox.runtime === 'node') checkPackages(join(ctx.dir, ctx.src)); // also a fallback from the project's Dockerfile
  copyFileSync(join(ASSETS, 'docker', `${ctx.sandbox.runtime}.Dockerfile`), join(ctx.dir, 'generic.Dockerfile'));
  writeInside(ctx.dir, 'generic.Dockerfile.dockerignore', IGNORE);
  const helpers = ctx.sandbox.runtime === 'python' ? ['--build-context', `helpers=${join(ASSETS, 'docker')}/`] : [];
  const r = await build(ctx, `${ctx.prefix}base`, ['-f', join(ctx.dir, 'generic.Dockerfile'), ...helpers, ctx.src]);
  if (r.code !== 0) throw new Error(`the generic ${ctx.sandbox.runtime} image failed to build:\n${tail(r)}`);
  const outcome = { dockerfile: 'generic', buildArgsApplied: false, ...(fallback && { fallback }) };
  record(ctx.dir, { [ctx.recordAs]: outcome });
  return r.tag;
}

// Scans the staged Dockerfile, inspects every external base (pull first) and pins it to its digest.
async function stagePinned(ctx) {
  const file = insideDir(join(ctx.dir, ctx.src), ctx.sandbox.dockerfile);
  const text = readFileSync(file, 'utf8');
  const pins = new Map();
  for (const from of scanDockerfile(text, ctx.sandbox.buildArgs).filter((f) => f.external)) {
    await docker(['pull', from.image]);
    const info = await imageInfo(from.image);
    if (info.Config?.OnBuild?.length) throw new Error(`base image ${from.image} has ONBUILD steps; it cannot be built safely`);
    // A local-only image (no registry digest) keeps its reference: BuildKit reads FROM sha256:<id> as a repository.
    if (info.RepoDigests?.length) pins.set(from.raw, info.RepoDigests[0]);
  }
  writeInside(join(ctx.dir, ctx.src), ctx.sandbox.dockerfile, pinDockerfile(text, pins));
}

// Base image from <opts.src>/ (tagged <opts.prefix>base): the project's Dockerfile (offline unless allowBuildNetwork; generic on offline failure),
// else the generic one. Returns the image tag.
export async function buildBase(runDir, sandbox, opts = {}) {
  const ctx = { dir: runDir, run: openRun(runDir).run, sandbox, src: opts.src ?? 'src', prefix: opts.prefix ?? '',
    recordAs: opts.prefix ? 'refBuild' : 'build' };
  if (!sandbox.dockerfile) return buildGeneric(ctx);
  await stagePinned(ctx);
  const net = opts.allowBuildNetwork ? [] : ['--network=none'];
  const args = Object.entries(sandbox.buildArgs ?? {}).flatMap(([k, v]) => ['--build-arg', `${k}=${v}`]);
  if (opts.allowBuildNetwork) record(runDir, { allowBuildNetwork: true });
  const r = await build(ctx, `${ctx.prefix}base`, ['-f', `${ctx.src}/${sandbox.dockerfile}`, ...net, ...args, ctx.src]);
  const outcome = { dockerfile: sandbox.dockerfile, network: net.length ? 'none' : 'allowed', buildArgsApplied: args.length > 0 };
  if (r.code === 0) record(runDir, { [ctx.recordAs]: outcome });
  if (r.code === 0) return r.tag;
  if (opts.allowBuildNetwork) throw new Error(`your Dockerfile failed to build:\n${tail(r)}`);
  return buildGeneric(ctx, `your Dockerfile failed to build without network:\n${tail(r)}`);
}

// Perf image on top of the base: adds /perf and /perf-lib, then restores the base's user and workdir.
export async function buildPerf(runDir, base, opts = {}) {
  const ctx = { dir: runDir, run: openRun(runDir).run };
  const info = await imageInfo(base);
  const config = info.Config ?? {};
  const restore = `USER ${config.User || 'root'}\n${config.WorkingDir ? `WORKDIR ${config.WorkingDir}\n` : ''}`;
  writeInside(runDir, 'perf.Dockerfile', readFileSync(join(ASSETS, 'docker', 'perf.Dockerfile'), 'utf8') + restore);
  mkdirSync(join(runDir, 'perf-lib'), { recursive: true });
  if (existsSync(join(ASSETS, 'perf-lib'))) cpSync(join(ASSETS, 'perf-lib'), join(runDir, 'perf-lib'), { recursive: true });
  const r = await build(ctx, `${opts.prefix ?? ''}app`, ['-f', 'perf.Dockerfile', '--build-arg', `BASE=${base}`, '.']);
  if (r.code !== 0) throw new Error(`the perf image failed to build:\n${tail(r)}`);
  return { name: r.tag, user: config.User || 'root', workdir: config.WorkingDir ?? '', env: config.Env ?? [], arch: info.Architecture };
}
