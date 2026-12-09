import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { openRun, record } from './lab.mjs';
import { compose, docker } from './docker.mjs';

const composed = (dir) => existsSync(join(dir, 'compose.json'));

// Removes the sandbox and the images this run built; service images (postgres, node, busybox) stay.
// Steps that fail are reported as leftovers; the run still ends.
export async function down(runDir) {
  const { run, lab } = openRun(runDir);
  const dir = join(lab, 'runs', run.id);
  const steps = [];
  if (composed(dir)) steps.push(['compose down', await compose(dir, ['down', '-v', '--remove-orphans'])]);
  const images = [...(run.images ?? [])].reverse();
  if (images.length) steps.push([`image rm ${images.join(' ')}`, await docker(['image', 'rm', ...images])]);
  record(dir, { endedAt: new Date().toISOString() });
  const leftovers = steps.filter(([, r]) => r.code !== 0).map(([what, r]) => `${what}: ${`${r.err}${r.out}`.trim()}`);
  if (leftovers.length) process.stderr.write(`down could not remove:\n${leftovers.join('\n')}\n`);
  return { runDir: dir, down: leftovers.length === 0, leftovers };
}

async function appLogs(dir) {
  if (!composed(dir)) return;
  const r = await compose(dir, ['logs', '--no-color', '--tail', '30', 'app']);
  process.stderr.write(`last app log lines:\n${r.out}${r.err}\n`);
}

// Failure cleanup for every command after up: app logs, then down unless --keep; the error goes on.
export async function guard(runDir, opts, work) {
  try {
    return await work();
  } catch (e) {
    // Cleanup problems are reported, never allowed to replace the error that got us here.
    await appLogs(runDir).catch((err) => process.stderr.write(`could not read app logs: ${err.message}\n`));
    if (!opts.keep) await down(runDir).catch((err) => process.stderr.write(`down failed: ${err.message}\n`));
    throw e;
  }
}
