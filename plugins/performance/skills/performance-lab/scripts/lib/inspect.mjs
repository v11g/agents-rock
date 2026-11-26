import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { DEADLINES, docker, inspectionArgs } from './docker.mjs';

// shortcut: the dist name comes from pyproject.toml [project] name only; setup.py-only projects get no
// packageRoots, read setup.cfg/setup.py if that bites.
function distName(src) {
  const file = join(src, 'pyproject.toml');
  if (!existsSync(file)) return null;
  const section = /^\[project\][ \t]*\n((?:(?!\[)[^\n]*(?:\n|$))*)/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
  return /^\s*name\s*=\s*["']([^"']+)["']/m.exec(section)?.[1] ?? null;
}

async function inspectWith(ctx, argv) {
  const name = `perf-${ctx.run.projectHash}-${ctx.run.id}-inspect`;
  const r = await docker(inspectionArgs({ ...ctx, name }, argv), { deadline: DEADLINES.inspect });
  if (r.timedOut) await docker(['kill', name]);
  if (r.timedOut || r.code !== 0) throw new Error(`${argv.join(' ')} failed in the image: ${r.err.trim() || 'deadline passed'}`);
  return JSON.parse(r.out);
}

// Where the project's files live in the image, which files the image holds there and,
// for packaged Python projects, the files their own dist installed (merged as pkg_files.py prints them).
export async function recordFiles(dir, { image, sandbox, staged }) {
  const { run, scenario } = openRun(dir);
  const py = sandbox.runtime === 'python';
  const ctx = { run, dir, image: image.name, runtimeBin: sandbox.runtimeBin ?? (py ? 'python' : 'node') };
  const imageRoot = image.workdir || sandbox.appDir || '/';
  // -I: no PYTHONPATH, PYTHONSTARTUP or user site from the image runs in the helper.
  const isolated = py ? ['-I'] : [];
  const imageFiles = await inspectWith(ctx, [...isolated, `/perf-lib/list-files.${py ? 'py' : 'cjs'}`, imageRoot]);
  const dist = py && distName(join(dir, 'src'));
  const pkg = dist ? await inspectWith(ctx, ['-I', '/perf-lib/pkg_files.py', dist]) : {};
  writeInside(dir, 'scenario.json', { ...scenario, projectFiles: staged, imageRoot, imageFiles, ...pkg });
}
