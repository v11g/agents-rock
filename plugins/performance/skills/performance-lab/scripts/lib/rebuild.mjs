import { existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { gitState } from './git.mjs';
import { writeInside } from './lab.mjs';
import { renderReport } from './report-html.mjs';
import { reportContext } from './report-run.mjs';
import { renderTrial } from './trial-html.mjs';

// Written to a temp name, then renamed: an open page never reads half a file.
function put(dir, name, text) {
  writeInside(dir, `${name}.tmp`, text);
  renameSync(join(dir, `${name}.tmp`), join(dir, name));
}

function diffs(dir, t) {
  const file = (k) => join(dir, 'applied', String(t.trial.n), `v${k}.diff`);
  return Object.fromEntries(t.revs.filter((r) => existsSync(file(r.rev))).map((r) => [r.rev, readFileSync(file(r.rev), 'utf8')]));
}

// The project's HEAD now; null when it cannot be read (folder gone): then no HEAD-moved note.
function headOf(project) {
  try {
    return gitState(project)?.head ?? null;
  } catch {
    return null;
  }
}

// The bridge's only HTML writer: report.html (throws unless check is clean) and one trial-<n>.html per trial.
export function rebuild(runDir) {
  const c = reportContext(runDir);
  put(c.dir, 'report.html', renderReport(c));
  const head = c.run.git ? headOf(c.run.project) : null;
  for (const t of c.trials) {
    const proposal = c.data.proposals.find((p) => p.id === t.trial.proposal) ?? { id: t.trial.proposal, title: '(proposal no longer in data.json)' };
    put(c.dir, `trial-${t.trial.n}.html`, renderTrial({ ...t, run: c.run, head, proposal, findings: c.findings, diffs: diffs(c.dir, t) }));
  }
}
