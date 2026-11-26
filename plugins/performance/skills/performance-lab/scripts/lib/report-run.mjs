import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { checked } from './check.mjs';
import { checkRunId, writeInside } from './lab.mjs';
import { readJson } from './paths.mjs';
import { compareRuns } from './compare.mjs';
import { renderReport } from './report-html.mjs';
import { renderSummary } from './summary-md.mjs';

// {<name>: parsed <dir>/<name>.json}, empty when the folder is missing.
function jsonIn(dir) {
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')) : [];
  return Object.fromEntries(files.map((f) => [f.replace('.json', ''), readJson(join(dir, f))]));
}

function comparison(c) {
  if (!c.run.from) return undefined;
  const before = jsonIn(join(c.lab, 'runs', checkRunId(c.run.from), 'findings'));
  return { from: c.run.from, rows: compareRuns(before, c.findings) };
}

// lab.mjs report <runDir>: refuses unless check is clean; writes report.html and summary.md.
export function reportRun(runDir) {
  const c = checked(runDir);
  const all = { ...c, scales: jsonIn(join(c.dir, 'scales')), compare: comparison(c) };
  writeInside(c.dir, 'report.html', renderReport(all));
  writeInside(c.dir, 'summary.md', renderSummary(all));
  return { report: join(c.dir, 'report.html'), summary: join(c.dir, 'summary.md') };
}
