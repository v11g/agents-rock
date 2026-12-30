// The one model of a checked run: report.json is it, and report.html is rendered from it alone.
import { existsSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { checked } from './check.mjs';
import { compareRuns } from './compare.mjs';
import { checkRunId } from './lab.mjs';
import { areas } from './model-areas.mjs';
import { SCHEMA, validateModel } from './model-check.mjs';
import { issues, ruledOut, suspected } from './model-issues.mjs';
import { notes, notMeasured } from './model-notes.mjs';
import { trials } from './model-trials.mjs';
import { readJson } from './paths.mjs';

// {<name>: parsed <dir>/<name>.json}, empty when the folder is missing.
function jsonIn(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  return Object.fromEntries(files.map((f) => [f.replace('.json', ''), readJson(join(dir, f))]));
}

function comparison({ run, lab, findings }) {
  if (!run.from) return undefined;
  const before = jsonIn(join(lab, 'runs', checkRunId(run.from), 'findings'));
  return { from: run.from, rows: compareRuns(before, findings) };
}

// scales: the item count at each profiled scale, null where none was recorded.
function facts({ run, scenario, lab, findings }, seeded) {
  const sandbox = scenario.sandbox ?? {};
  return { id: run.id, project: basename(run.project), scope: scenario.scope ?? null,
    windowSeconds: sandbox.kind === 'script' ? null : scenario.workload?.seconds ?? null, measuredAt: run.startedAt ?? null,
    scales: Object.keys(findings).map((s) => seeded[s]?.items ?? null), runtime: sandbox.runtime ?? null,
    kind: sandbox.kind ?? null, lab, git: Boolean(run.git) };
}

// Throws unless check is clean and the model is sound.
export function buildModel(runDir) {
  const c = checked(runDir);
  const seeded = jsonIn(join(c.dir, 'scales'));
  const ranked = issues(c);
  const first = ranked.find((i) => i.id === c.data.verdict?.doFirst);
  const compare = comparison(c);
  const model = { schema: SCHEMA, run: facts(c, seeded), answer: c.data.verdict?.text, doFirst: first?.id ?? null,
    issues: ranked, areas: areas({ ...c, compare }), trials: trials(c), ruledOut: ruledOut(c.data), suspected: suspected(c.data), compare,
    notes: notes(c), notMeasured: notMeasured({ ...c, scales: seeded }) };
  const problems = validateModel(model);
  if (problems.length) throw new Error(problems.join('\n'));
  // Through JSON once: what is returned is exactly what gets written.
  return JSON.parse(JSON.stringify(model));
}
