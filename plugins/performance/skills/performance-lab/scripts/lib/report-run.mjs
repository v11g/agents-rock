import { renameSync } from 'node:fs';
import { join } from 'node:path';
import { writeInside } from './lab.mjs';
import { buildModel } from './report-model.mjs';
import { renderPage } from './report-page.mjs';
import { renderSummary } from './summary-md.mjs';

// Written to a temp name, then renamed: an open page never reads half a file.
function put(dir, name, text) {
  writeInside(dir, `${name}.tmp`, text);
  renameSync(join(dir, `${name}.tmp`), join(dir, name));
}

// report.json and report.html from one model; throws unless check is clean.
export function writeReport(runDir) {
  const model = buildModel(runDir);
  const text = JSON.stringify(model, null, 2) + '\n';
  put(runDir, 'report.json', text);
  put(runDir, 'report.html', renderPage(JSON.parse(text)));
  return model;
}

// lab.mjs report <runDir> [--json]: also writes summary.md; answers the file paths, or the model with json.
export function reportRun(runDir, { json } = {}) {
  const model = writeReport(runDir);
  put(runDir, 'summary.md', renderSummary(model));
  if (json) return model;
  return { report: join(runDir, 'report.html'), json: join(runDir, 'report.json'), summary: join(runDir, 'summary.md') };
}
