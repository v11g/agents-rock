// The image of the unchanged code, beside the candidate's in the same sandbox: base and control windows run on it.
import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { withDocker } from './docker.mjs';
import { buildBase, buildPerf } from './build.mjs';
import { stageProject } from './stage.mjs';

export const REF_OVERRIDE = 'compose-ref.json';

const REF = { src: 'src-ref', prefix: 'ref-' };
const override = (image) => ({ services: { app: { image } } });

async function build(dir, sandbox) {
  const { name } = await buildPerf(dir, await buildBase(dir, sandbox, REF), REF);
  writeInside(dir, REF_OVERRIDE, override(name));
  return name;
}

// refDir is the base worktree's root; the project may be a folder inside it (run.git.rel).
export async function buildRefImage(child, refDir) {
  const { run, scenario } = openRun(child.dir);
  const { sandbox } = scenario;
  await stageProject(join(refDir, run.git?.rel ?? ''), join(child.dir, REF.src), sandbox.exclude);
  const { signal, onSpawn } = child.opts;
  return withDocker({ signal, onSpawn }, () => build(child.dir, sandbox));
}
