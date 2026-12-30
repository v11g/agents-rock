import { resolveRef } from './refs.mjs';
import { LABEL, ceilingPct, esc, ordered } from './report-order.mjs';
import { tryAct } from './report-trials.mjs';

const SRC = { fn: 'profile', query: 'query log', route: 'load test', ladder: 'data ladder', res: 'container', io: 'container' };

const evidence = (list, c) => (list ?? []).map((e) => {
  const kind = resolveRef(e.ref, c).kind;
  return `${esc(e.note || e.ref)}<span class="src">${SRC[kind] ?? 'ref'}</span>`;
}).join('<br>');

function ceiling(p, c) {
  const pct = ceilingPct(p, c.findings);
  if (pct === null) return 'no CPU ceiling: a database-only change or a sampled Python profile';
  const [lo, hi] = p.expectedPct.map(Number);
  return `<div class="ceil"><div class="cap" style="width:${pct.toFixed(0)}%"></div><div class="exp" style="left:${lo}%;width:${hi - lo}%"></div></div>`
    + `<span class="ceil-l">ceiling −${pct.toFixed(0)}% of CPU · expected −${lo} to −${hi}% (waiting on the database does not shrink)</span>`;
}

function proposal(p, c) {
  const where = (p.where ?? []).map((w) => `<code>${esc(w.file)}${w.line ? `:${esc(w.line)}` : ''}</code>`).join(' · ');
  return `<div class="prop"><h3>${esc(p.id)} ${esc(p.title)} <span class="tag t-ok">${LABEL[c.labels[p.id]] ?? ''}</span></h3><div class="rows">`
    + `<span>Where</span><div>${where}</div><span>Evidence</span><div>${evidence(p.evidence, c)}</div>`
    + `<span>Ceiling</span><div>${ceiling(p, c)}</div>`
    + `<span>Effort</span><div>~${Number(p.effort.lines)} lines · <b>${esc(p.effort.risk)}</b> risk: ${esc(p.effort.note)}</div>`
    + `<span>Check</span><div class="check">${esc(p.check)}</div></div>${tryAct(p, c)}</div>`;
}

export const proposals = (c) => ordered(c).map((p) => proposal(p, c)).join('') || '<p class="hint">No proposal has measured evidence.</p>';

export const ruledOut = (c) => (c.data.ruledOut ?? []).map((r) => `<div class="prop"><h3>${esc(r.title)} <span class="tag t-x">✗ RULED OUT</span></h3>`
  + `<div class="rows"><span>Why considered</span><div>${esc(r.why)}</div><span>Evidence against</span><div>${evidence(r.evidence, c)}</div></div></div>`).join('');

export const suspected = (c) => (c.data.suspected ?? []).map((s) => `<div class="prop"><h3>${esc(s.title)} <span class="tag t-q">? GUESS</span></h3>`
  + `<div class="rows"><span>Why suspected</span><div>${esc(s.why)}</div><span>How to measure</span><div class="check">${esc(s.how)}</div></div></div>`).join('');
