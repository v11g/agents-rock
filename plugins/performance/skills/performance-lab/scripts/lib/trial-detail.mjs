import { esc } from './report-order.mjs';
import { ms } from './report-fmt.mjs';
import { compare, side } from './trial-numbers.mjs';
import { cpuOf } from './trial-view.mjs';

const pct = (x) => (x === null ? '–' : `${Math.round(x * 10) / 10}%`);

function cells(cmp) {
  if (cmp.invalid) return `<td colspan="3" class="mut">not compared (${esc(cmp.invalid)})</td>`;
  const d = cmp.noise ? 'noise' : `${cmp.changePct > 0 ? '+' : '−'}${Math.abs(cmp.changePct).toFixed(0)}%`;
  return `<td class="n">${ms(cmp.baseMs)}</td><td class="n">${ms(cmp.revMs)}</td><td class="n${cmp.noise ? ' mut' : ''}">${d}</td>`;
}

// The target first, then every endpoint of the baseline; only the target's stored result when the windows are missing.
function speed(t, rev) {
  const target = t.trial.target;
  const names = [target, ...Object.keys(t.base?.runs[0]?.endpoints ?? {}).filter((e) => e !== target)];
  const all = t.base && rev.runs ? names.map((e) => [e, compare(side(t.base.runs, e), side(rev.runs, e))]) : [[target, rev.measure]];
  const body = all.filter(([, m]) => m).map(([e, m]) => `<tr><td><code>${esc(e)}</code></td>${cells(m)}</tr>`).join('');
  if (!body) return '<p class="hint">Not measured yet.</p>';
  return `<table><thead><tr><th>Endpoint (p95, 3 windows)</th><th class="n">Baseline</th><th class="n">v${rev.rev}</th><th class="n">Change</th></tr></thead>`
    + `<tbody>${body}</tbody></table>`;
}

function cpu(t, rev) {
  const c = cpuOf(t, rev);
  if (!c.fn) return `<h3>CPU</h3><p class="hint">${esc(c.insight)}</p>`;
  const [lo, hi] = t.proposal.expectedPct;
  return `<h3>CPU of <code>${esc(c.fn.name)}</code> <small>${esc(c.fn.file)}</small></h3>`
    + `<p>Share of CPU: <b>${pct(c.before)} → ${pct(c.after)}</b> · ceiling −${(c.fn.share * 100).toFixed(0)}% · expected −${esc(lo)} to −${esc(hi)} points</p>`
    + `<p class="hint">${esc(c.insight)}</p>`;
}

const json = (x) => esc(JSON.stringify(x));

function responses(r) {
  if (!r) return '';
  if (r.status === 'same') return '<p class="good">Responses match the baseline.</p>';
  if (r.status === 'unchecked') return `<p class="hint">Responses not compared: ${esc(r.note)}</p>`;
  const rows = (r.diffs ?? []).map((d) => `<tr><td>${esc(d.request)}</td><td><code>${esc(d.path)}</code></td><td>${json(d.base)}</td><td>${json(d.rev)}</td></tr>`);
  return `<div class="fails"><b>Responses differ from the baseline</b><table><tr><th>Request</th><th>Path</th><th>Baseline</th><th>This revision</th></tr>${rows.join('')}</table></div>`;
}

const LINE = [[/^(diff --git|\+\+\+ |--- |index )/, 'f'], [/^\+/, 'a'], [/^-/, 'd']];
const diffLine = (l) => {
  const cls = LINE.find(([re]) => re.test(l))?.[1];
  return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
};

function keep(t, r) {
  if (t.trial.kept === r.rev) return `<p class="good">Kept. Nothing is merged for you: run <code>git merge ${esc(r.branch)}</code> in the project.</p>`;
  return r.status === 'done' && !t.trial.closed ? `<button class="btn" data-keep="${r.rev}">Keep v${r.rev}</button>` : '';
}

// The selected revision's panels: speed, CPU, responses, diff. Hidden unless selected (the page script switches).
export function detail(t, r, sel) {
  const diff = t.diffs?.[r.rev];
  return `<div class="detail" data-detail="${r.rev}"${r.rev === sel ? '' : ' hidden'}><div class="detail-head"><h2>v${r.rev} <small>from ${esc(r.from)}</small></h2>`
    + `<span class="mut">branch <code>${esc(r.branch)}</code></span>${keep(t, r)}</div>${r.error ? `<div class="fails">${esc(r.error)}</div>` : ''}`
    + `<h3>Speed</h3>${speed(t, r)}${cpu(t, r)}<h3>Responses</h3>${responses(r.responses) || '<p class="hint">Not compared yet.</p>'}`
    + (diff ? `<h3>Diff</h3><pre class="diff">${diff.split('\n').map(diffLine).join('\n')}</pre>` : '') + '</div>';
}
