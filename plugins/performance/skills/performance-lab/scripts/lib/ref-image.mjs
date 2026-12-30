// The image of the unchanged code, beside the candidate's in the same sandbox: base and control windows run on it.
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { withDocker } from './docker.mjs';
import { buildBase, buildPerf } from './build.mjs';
import { stageProject } from './stage.mjs';

export const REF_OVERRIDE = 'compose-ref.json';

const REF = { src: 'src-ref', prefix: 'ref-' };
const override = (image) => ({ services: { app: { image } } });

// The same network rule as the candidate's build, or the verdict would measure the Dockerfile difference.
async function build(dir, sandbox) {
  const opts = { ...REF, allowBuildNetwork: openRun(dir).run.allowBuildNetwork };
  const { name } = await buildPerf(dir, await buildBase(dir, sandbox, opts), REF);
  writeInside(dir, REF_OVERRIDE, override(name));
  return name;
}

// refDir is the base worktree's root; the project may be a folder inside it (run.git.rel).
export async function buildRefImage(child, refDir) {
  const { run, scenario } = openRun(child.dir);
  const { sandbox } = scenario;
  const dest = join(child.dir, REF.src);
  rmSync(dest, { recursive: true, force: true });
  await stageProject(join(refDir, run.git?.rel ?? ''), dest, sandbox.exclude);
  const { signal, onSpawn } = child.opts;
  return withDocker({ signal, onSpawn }, () => build(child.dir, sandbox));
}
