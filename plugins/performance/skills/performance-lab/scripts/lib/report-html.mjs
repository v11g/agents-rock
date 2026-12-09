import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { ceilingPct, esc } from './report-order.mjs';
import { method, notes } from './report-method.mjs';
import { findings, notMeasured } from './report-findings.mjs';
import { proposals, ruledOut, suspected } from './report-proposals.mjs';
import { trialsSection } from './report-trials.mjs';

const TEMPLATE = readFileSync(new URL('../../assets/report.html', import.meta.url), 'utf8');
const count = (list) => (list?.length ? ` · ${list.length}` : '');

function header(c) {
  const sb = c.scenario.sandbox ?? {};
  const when = (c.run.startedAt ?? '').slice(0, 16).replace('T', ' ');
  const lab = c.lab ? ` · lab folder <code>${esc(c.lab)}</code>` : '';
  return `<header><div class="eyebrow">performance-lab · profile</div><h1>${esc(basename(c.run.project))} — performance report</h1>`
    + `<div class="meta"><b>${esc(when)}</b> · ${esc(sb.runtime)} ${esc(sb.kind)} · Docker sandbox${lab}</div>${notes(c)}</header>`;
}

function verdict(c) {
  const v = c.data.verdict ?? {};
  const p = (c.data.proposals ?? []).find((x) => x.id === v.doFirst);
  const pct = p && ceilingPct(p, c.findings);
  const first = p ? `<b>${esc(p.id)}</b> ${esc(p.title)}${pct ? ` — ceiling <b>−${pct.toFixed(0)}%</b> of CPU` : ''}` : 'no proposal has measured evidence';
  return `<div class="lbl">Verdict</div><p>${esc(v.text)}</p><div class="first"><span class="lbl">Do first</span><span>${first}</span></div>`;
}

function compare(c) {
  if (!c.compare) return '';
  const row = (r) => `<tr><td><code>${esc(r.endpoint)}</code></td><td class="n">${Math.round(r.p95Before)} ms</td><td class="n">${Math.round(r.p95After)} ms</td>`
    + `<td class="n"><span class="delta ${r.changePct < 0 ? 'down' : 'up'}">${r.changePct > 0 ? '+' : ''}${r.changePct.toFixed(1)}%</span>${r.noise ? ' (noise)' : ''}</td></tr>`;
  const rows = c.compare.rows.map(row).join('') || '<tr><td colspan="4">No endpoint appears in both runs.</td></tr>';
  return `<h2>Compared with ${esc(c.compare.from)}</h2><table><tr><th>Endpoint</th><th class="n">p95 before</th><th class="n">p95 after</th><th class="n">change</th></tr>${rows}</table>`
    + '<p class="hint">Scale 1 of each run. A change under 5% counts as noise: the threshold is fixed, not measured, since phase 1 has one run per scale.</p>';
}

function sections(c) {
  const head = (id, title, body) => ({ id, title, html: `<section${id === 'verdict' ? ' class="verdict"' : ''} id="${id}">${body}</section>` });
  const h2 = (t) => `<h2>${t}</h2>`;
  const trials = c.trials?.length ? [head('trials', `Trials${count(c.trials)}`, h2('Trials') + trialsSection(c))] : [];
  return [head('verdict', 'Verdict', verdict(c)), ...trials, head('method', 'Method', h2('Method') + method(c)),
    head('findings', 'Findings', h2('Findings') + findings(c)), ...(c.compare ? [head('compared', 'Compared', compare(c))] : []),
    head('proposals', `Proposals${count(c.data.proposals)}`, h2('Proposals <small>· by gain ÷ effort</small>') + proposals(c)),
    head('ruled-out', `Ruled out${count(c.data.ruledOut)}`, h2('Ruled out') + ruledOut(c)),
    head('suspected', `Suspected${count(c.data.suspected)}`, h2('Suspected <small>· no measurement yet</small>') + suspected(c)),
    head('not-measured', 'Not measured', h2('Not measured') + notMeasured(c))];
}

// c: {data, findings, scales, labels, run, scenario, dir, lab?, compare?: {from, rows}, trials?}. All text is escaped.
export function renderReport(c) {
  const parts = sections(c);
  const nav = `<nav>${parts.map((s) => `<a href="#${s.id}">${esc(s.title)}</a>`).join('')}</nav>`;
  const title = `${basename(c.run.project)} – performance-lab · ${(c.run.startedAt ?? '').slice(0, 10)}`;
  return TEMPLATE.replace('{{title}}', () => esc(title)).replace('{{page}}', () => header(c) + nav + parts.map((s) => s.html).join('\n'));
}
