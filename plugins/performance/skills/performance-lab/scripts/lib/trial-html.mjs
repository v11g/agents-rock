import { readFileSync } from 'node:fs';
import { esc } from './report-order.mjs';
import { best, legacy, speedLine } from './trial-numbers.mjs';
import { chatHtml } from './fragments.mjs';
import { axis, rows } from './trial-scale.mjs';
import { detail } from './trial-detail.mjs';
import { stepOf } from './trial-view.mjs';

const TEMPLATE = readFileSync(new URL('../../assets/trial.html', import.meta.url), 'utf8');

// Deviations 5 and 6 of the phase 3 plan: what trials do not cover.
function notes(t) {
  const g = t.run.git;
  const out = ['project tests were not run; check behaviour before merging',
    'responses are compared only for the requests in workload.json; endpoints the workload never calls are not checked'];
  if (g && t.head && t.head !== g.head) out.push(`the project moved on since this profile; trials start from ${g.head.slice(0, 7)}`);
  if (g?.dirty) out.push('your uncommitted changes are not in trials');
  return `<ul class="notes">${out.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
}

function result(t, v) {
  const k = t.trial.kept;
  if (k) return `You kept v${k}. Nothing is merged for you: run <code>git merge ${esc(t.revs.find((r) => r.rev === k)?.branch)}</code> in the project.`;
  const b = t.revs.find((r) => r.rev === v.best);
  const hollow = b && t.revs.some((r) => r.responses?.status === 'different' && r.measure?.groups && legacy(r.measure).revMs < legacy(b.measure).revMs);
  if (b) return `v${b.rev} is the best so far: ${esc(speedLine(v.target, b.measure))}.${hollow ? ' A faster revision exists but its responses differ.' : ''}`;
  if (t.revs.some((r) => r.status === 'done')) return 'No revision is faster than the baseline beyond noise yet.';
  return t.revs.some((r) => ['queued', 'running'].includes(r.status)) ? 'The first result lands here when a revision finishes.' : 'No revision has a result: see the log.';
}

function main(t, v) {
  const keep = v.best && !t.trial.kept && !t.trial.closed ? `<button class="btn primary" data-keep="${v.best}">Keep v${v.best}</button>` : '';
  const sub = `Measured at ${t.trial.scale}×, each revision in rounds beside the unchanged code.`;
  return `<a class="back" href="report.html">← Back to the report</a><h1>Trial #${t.trial.n}: ${esc(t.proposal.title)}</h1>`
    + `<p class="sub">${sub} Every revision runs the same scenario on its own branch, so they compare directly.</p>${notes(t)}`
    + `<div class="result"><p>${result(t, v)}</p>${keep}</div>`
    + `<section class="scale"><h2>Where each revision lands</h2><p class="hint">p50 of <code>${esc(v.target)}</code>, median of the candidate rounds. Further left is faster. `
    + `Hollow means its responses differ from the baseline. Click a revision to see it.</p><div class="axis" id="axis">${axis(t, v)}</div></section>`
    + `<section class="card"><h2>Revisions</h2><table><thead><tr><th>Revision</th><th>From</th><th class="n">p50</th><th class="n">vs baseline</th><th>Responses</th><th>Status</th></tr></thead>`
    + `<tbody id="rows">${rows(t, v)}</tbody></table></section><section class="card" id="detail">${t.revs.map((r) => detail(t, r, v.sel)).join('')}</section>`;
}

function progress(t) {
  const now = t.revs.find((r) => r.status === 'running');
  const queued = t.revs.filter((r) => r.status === 'queued').map((r) => `v${r.rev}`);
  const idle = t.trial.closed ? 'Closed' : `Idle. ${t.revs.length} revision${t.revs.length === 1 ? '' : 's'}${queued.length ? `, ${queued.join(', ')} queued` : ''}`;
  const s = now && stepOf(now);
  const segs = [0, 1, 2, 3, 4].map((j) => `<i${!s ? '' : j < s.i ? ' class="done"' : j === s.i ? ' class="now"' : ''}></i>`).join('');
  const text = s ? `Running v${now.rev}, step ${s.i + 1} of 5: ${esc(s.name)}` : idle;
  return `<strong>Agent for this trial</strong><div class="status"><span class="dot${s ? ' running' : ''}"></span><span>${text}</span></div>`
    + `<div class="segs" aria-hidden="true">${segs}</div>`;
}

const options = (t, v) => t.revs.map((r) => `<option value="${r.rev}"${r.rev === v.sel ? ' selected' : ''}>v${r.rev} · ${esc(r.status)}</option>`).join('');

// t: {run, head (the project's HEAD now, or null), proposal, findings, trial, revs, chat, diffs: {k: text}}. No baseline band: each revision has its own base rounds.
export function renderTrial(t) {
  const target = t.trial.target ?? 'the target endpoint';
  const b = best(t.revs);
  const v = { target, bs: null, best: b, sel: b ?? t.revs.at(-1)?.rev ?? null };
  const fill = { title: esc(`Trial #${t.trial.n}: ${t.proposal.title}`), n: String(t.trial.n), main: main(t, v), progress: progress(t),
    chat: chatHtml(t.chat.messages), options: options(t, v) };
  return TEMPLATE.replace(/\{\{(\w+)\}\}/g, (m, k) => fill[k] ?? m);
}
