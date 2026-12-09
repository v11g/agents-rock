import { esc } from './report-order.mjs';
import { best, conflicts, speedLine } from './trial-numbers.mjs';
import { cpuOf, trialState } from './trial-view.mjs';

const NO_GIT = 'trials need a git repository with at least one commit';
const ALONE = 'Each trial is measured alone; their combined effect is unknown until they are merged and profiled again.';

// Static links go to trial-<n>.html; served by the bridge, the page script points them at /r/<id>/trial/<n>.
const link = (n, text) => `<a class="agentlink" data-trial="${n}" href="trial-${n}.html">${text}</a>`;

function tryButton(p, c) {
  if (!c.run.git) return `<button class="trybtn" disabled>Try this fix</button><small>${NO_GIT}</small>`;
  const request = `Try proposal ${p.id} of run ${c.dir} with performance-lab`;
  return `<button class="trybtn" data-proposal="${esc(p.id)}" data-request="${esc(request)}">Try this fix</button>`
    + '<small>new branch · same scenario · same responses checked · you merge</small>';
}

// The proposal's action: Try, or its trial; plus a line per other trial that changed a file it names.
export function tryAct(p, c) {
  const trials = c.trials ?? [];
  const own = trials.find((t) => t.trial.proposal === p.id);
  const clash = conflicts(trials.filter((t) => t !== own), p)
    .map((n) => `<small class="warn">touches files #${n} changed: merge #${n} first</small>`).join('');
  const main = own ? link(own.trial.n, `Open trial #${own.trial.n}`) + `<small>${esc(trialState(own.trial, own.revs))}</small>` : tryButton(p, c);
  return `<div class="act" data-act="${esc(p.id)}">${main}${clash}</div>`;
}

function row(t, p, c) {
  const b = t.revs.find((r) => r.rev === best(t.revs));
  const cpu = b && p?.ceiling ? cpuOf({ proposal: p, findings: c.findings, base: t.base }, b) : null;
  const insight = cpu && cpu.before !== null && cpu.after !== null ? esc(cpu.insight) : '';
  return `<tr><td>${link(t.trial.n, `#${t.trial.n}`)}</td><td>${esc(p?.id)} ${esc(p?.title)}</td><td>${esc(trialState(t.trial, t.revs))}</td>`
    + `<td>${b ? `<code>v${b.rev}</code>` : '–'}</td><td>${b ? esc(speedLine(t.trial.target, b.measure)) : '–'}</td><td>${insight}</td></tr>`;
}

// c.trials: readTrial results, each with base (its baseline, or null).
export function trialsSection(c) {
  const byId = Object.fromEntries((c.data.proposals ?? []).map((p) => [p.id, p]));
  const rows = c.trials.map((t) => row(t, byId[t.trial.proposal], c)).join('');
  return `<table><tr><th>Trial</th><th>Proposal</th><th>Status</th><th>Best</th><th>Speed</th><th>CPU</th></tr>${rows}</table>`
    + `<p class="hint">${ALONE}</p>`;
}
