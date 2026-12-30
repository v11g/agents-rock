import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertV2, openRun } from './lab.mjs';
import { readJson } from './paths.mjs';
import { resolveRef } from './refs.mjs';
import { ceiling, effort, stack } from './check-rules.mjs';

function evidence(items, findings, say) {
  const ok = [];
  for (const e of items ?? []) {
    const r = resolveRef(e.ref, findings);
    if (r.error) say(r.error);
    else ok.push({ ...r, note: e.note ?? '' });
  }
  return ok;
}

// The place a resolved ref is about: a function in where, a query the note says is issued from where, or an endpoint the proposal names.
function concern(p, r) {
  const files = (p.where ?? []).map((w) => w.file);
  if (r.kind === 'fn') return files.includes(r.item.file) && 'fn';
  if (r.kind === 'query') return files.some((f) => r.note.includes(f)) && 'query';
  return `${p.title} ${r.note}`.includes(r.name) && 'endpoint';
}

function label(p, ok) {
  const kinds = new Set(ok.map((r) => concern(p, r)).filter(Boolean));
  return kinds.size >= 2 ? 'measured' : ok.length ? 'measured-one-source' : 'guess';
}

// findings: {<scale>: findings/<scale>.json}. Returns {problems: string[], labels: {<proposal id>: label}}.
export function checkData(data, findings) {
  const problems = [];
  const labels = {};
  const words = new Set((data.stack ?? []).join(' ').toLowerCase().split(/[^a-z+]+/));
  for (const p of data.proposals ?? []) {
    const say = (m) => void problems.push(`${p.id}: ${m}`);
    const ok = evidence(p.evidence, findings, say);
    if (!p.evidence?.length) say('no evidence: move it to suspected');
    ceiling({ p, findings, ok, say });
    effort(p, say);
    stack(p, words, say);
    labels[p.id] = label(p, ok);
  }
  for (const r of data.ruledOut ?? []) evidence(r.evidence, findings, (m) => void problems.push(`ruled out "${r.title}": ${m}`));
  return { problems, labels };
}

// lab.mjs check <runDir>: data.json against findings/<scale>.json; throws the problems, or answers 'data clean'.
export function checkRun(runDir) {
  checked(runDir);
  return 'data clean';
}

// The run's data and findings once data.json passes the checks (throws the problems otherwise); labels per proposal.
export function checked(runDir) {
  const { run, scenario, lab } = openRun(runDir);
  assertV2(run);
  const dir = join(lab, 'runs', run.id);
  const data = readJson(join(dir, 'data.json'));
  const findings = {};
  for (const f of readdirSync(join(dir, 'findings'))) findings[f.replace('.json', '')] = readJson(join(dir, 'findings', f));
  const stackNames = [...(data.stack ?? []), scenario.sandbox?.runtime ?? ''];
  const { problems, labels } = checkData({ ...data, stack: stackNames }, findings);
  if (problems.length) throw new Error(problems.join('\n'));
  return { run, scenario, lab, dir, data, findings, labels };
}
