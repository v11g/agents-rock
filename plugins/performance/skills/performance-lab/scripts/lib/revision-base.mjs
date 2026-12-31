import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { open } from './trial-paths.mjs';
import { addWorktree } from './worktree.mjs';

// The run's detached worktree at the profiled commit; kept across bridge restarts.
export async function baseWorktree(runDir) {
  const { run, lab } = open(runDir);
  const name = `${run.id}-baseline`;
  const path = join(lab, 'wt', name);
  return existsSync(path) ? path : addWorktree(runDir, { name, start: run.git?.head });
}
