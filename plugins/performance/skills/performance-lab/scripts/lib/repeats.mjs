import { join } from 'node:path';
import { openRun, writeInside } from './lab.mjs';
import { measured, writeFindings } from './findings.mjs';
import { frameContext } from './frames.mjs';

export function checkRuns(runs) {
  if (!Number.isInteger(runs) || runs < 1 || runs > 5) throw new Error('runs must be 1 to 5');
  return runs;
}

// Every profiled function's CPU share in percent by <file>:<name>, unranked (rank() hides under 2%): the share the
// phase 1 ceiling uses. Node only (undefined for Python); null when the window has no usable profile.
function cpuOf(dir, w) {
  const { scenario } = openRun(dir);
  if (scenario.sandbox.runtime === 'python') return undefined;
  const { m } = measured(false, join(w.raw, 'perf'), frameContext(scenario));
  if (w.profileMissing || !(m?.cpuSeconds > 0)) return null;
  const cpu = {};
  for (const r of m.rows) cpu[`${r.file}:${r.name}`] = (cpu[`${r.file}:${r.name}`] ?? 0) + (r.total / m.cpuSeconds) * 100;
  return cpu;
}

function writeRepeat(dir, w, i) {
  const cpu = cpuOf(dir, w);
  const out = { endpoints: w.endpoints, ...(w.extra?.script && { script: w.extra.script }), ...(cpu !== undefined && { cpu }) };
  writeInside(dir, `repeats/${w.scale}/${i}.json`, out);
  return out;
}

// runs windows one after another; open(rawKey) measures one. findings/<scale>.json comes from window 1 only.
export async function repeat(dir, open, { scale, runs }) {
  const out = [];
  for (let i = 1; i <= runs; i++) {
    const w = await open(i === 1 ? scale : `${scale}-${i}`);
    if (i === 1) writeFindings(dir, w);
    out.push(writeRepeat(dir, w, i));
  }
  return { scale, runs: out };
}
