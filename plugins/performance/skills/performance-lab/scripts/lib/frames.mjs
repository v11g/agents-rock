import { posix } from 'node:path';

// Never project code, whatever the file lists say: the lab's own agent, dependencies, Python's standard library.
const ALWAYS_DROP = /^\/perf-lib\/|\/node_modules\/|\/lib\/python3[\d.]*\/|\/(site|dist)-packages\//;
const DROP = { keep: false, file: null, built: false };
const INSTALLED = /\/(?:site|dist)-packages\/(.+)$/;

const scoped = (file, built, ctx) => (ctx.scope && file !== ctx.scope && !file.startsWith(ctx.scope + '/') ? DROP : { keep: true, file, built });

// path: absolute path in the image. Project frames are files the project staged (projectFiles) or files
// found under imageRoot in the built image (imageFiles: build output, so built: true).
// Exception: files the project's own dist installed (ctx.packageFiles) map back to their staged source first.
export function classify(path, ctx) {
  const own = ctx.packageFiles?.get(INSTALLED.exec(path)?.[1]);
  if (own) return scoped(own, false, ctx);
  if (!path.startsWith('/') || ALWAYS_DROP.test(path)) return DROP;
  const file = posix.relative(ctx.imageRoot, path);
  if (file === '' || file === '..' || file.startsWith('../')) return DROP;
  const built = !ctx.projectFiles.has(file);
  if (built && !ctx.imageFiles.has(file)) return DROP;
  return scoped(file, built, ctx);
}

// Installed file (e.g. shop/cart.py) -> the staged file with the same path suffix (src/shop/cart.py).
// shortcut: several staged files with that suffix -> the shortest path wins; ask for packageRoots per file if that bites.
function ownFiles(installed, projectFiles) {
  const byLength = [...projectFiles].sort((a, b) => a.length - b.length);
  const pairs = installed.map((f) => [f, byLength.find((p) => p === f || p.endsWith('/' + f))]);
  return new Map(pairs.filter(([, p]) => p));
}

export function frameContext(scenario) {
  return {
    imageRoot: scenario.imageRoot ?? '/',
    projectFiles: new Set(scenario.projectFiles ?? []),
    imageFiles: new Set(scenario.imageFiles ?? []),
    packageFiles: ownFiles(scenario.packageRoots ?? [], scenario.projectFiles ?? []),
    scope: scenario.scope ? scenario.scope.replace(/^\.\/|\/+$/g, '') : null,
  };
}
