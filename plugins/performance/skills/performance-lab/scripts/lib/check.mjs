import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { assertV2, openRun } from './lab.mjs';
import { readJson } from './paths.mjs';
import { resolveRef } from './refs.mjs';
import { ceiling, dimension, effort, pageId, stack } from './check-rules.mjs';

function evidence(items, ev, say) {
  const ok = [];
  for (const e of items ?? []) {
    const r = resolveRef(e.ref, ev);
    if (r.error) say(r.error);
    else ok.push({ ...r, note: e.note ?? '' });
  }
  return ok;
}

// The place a resolved ref is about: a function in where, a query the note says is issued from where, or a route the proposal names.
// A resource or I/O reading is the whole app's, so it is about no place.
function concern(p, r) {
  if (r.kind === 'res' || r.kind === 'io') return false;
  const files = (p.where ?? []).map((w) => w.file);
  if (r.kind === 'fn') return files.includes(r.item.file) && 'fn';
  if (r.kind === 'query') return files.some((f) => r.note.includes(f)) && 'query';
  return `${p.title} ${r.note}`.includes(r.name) && 'route';
}

function label(p, ok) {
  const kinds = new Set(ok.map((r) => concern(p, r)).filter(Boolean));
  return kinds.size >= 2 ? 'measured' : ok.length ? 'measured-one-source' : 'guess';
}

function ruledOut(r, ev, say) {
  dimension(r, say);
  evidence(r.evidence, ev, say);
}

// ev: {findings: {<scale>: findings/<scale>.json}, timing: {<scale>: timing/<scale>.json}}. Returns {problems: string[], labels: {<proposal id>: label}}.
export function checkData(data, ev) {
  const problems = [];
  const labels = {};
  const words = new Set((data.stack ?? []).join(' ').toLowerCase().split(/[^a-z+]+/));
  if (!String(data.verdict?.text ?? '').trim()) problems.push('verdict.text is missing: write the answer sentence of the report');
  for (const p of data.proposals ?? []) {
    const say = (m) => void problems.push(`${p.id}: ${m}`);
    const ok = evidence(p.evidence, ev, say);
    if (!p.evidence?.length) say('no evidence: move it to suspected');
    pageId(p, say);
    dimension(p, say);
    ceiling({ p, ev, ok, say });
    effort(p, say);
    stack(p, words, say);
    labels[p.id] = label(p, ok);
  }
  for (const r of data.ruledOut ?? []) ruledOut(r, ev, (m) => void problems.push(`ruled out "${r.title}": ${m}`));
  return { problems, labels };
}

// lab.mjs check <runDir>: data.json against findings/ and timing/; throws the problems, or answers 'data clean'.
export function checkRun(runDir) {
  checked(runDir);
  return 'data clean';
}

// {<scale>: parsed <dir>/<scale>.json}, empty when the folder is missing.
function byScale(dir) {
  const files = existsSync(dir) ? readdirSync(dir) : [];
  return Object.fromEntries(files.map((f) => [f.replace('.json', ''), readJson(join(dir, f))]));
}

// The run's data, findings and timing once data.json passes the checks (throws the problems otherwise); labels per proposal.
export function checked(runDir) {
  const { run, scenario, lab } = openRun(runDir);
  assertV2(run);
  const dir = join(lab, 'runs', run.id);
  const data = readJson(join(dir, 'data.json'));
  const findings = byScale(join(dir, 'findings'));
  const timing = byScale(join(dir, 'timing'));
  const stackNames = [...(data.stack ?? []), scenario.sandbox?.runtime ?? ''];
  const { problems, labels } = checkData({ ...data, stack: stackNames }, { findings, timing });
  if (problems.length) throw new Error(problems.join('\n'));
  return { run, scenario, lab, dir, data, findings, timing, labels };
}
