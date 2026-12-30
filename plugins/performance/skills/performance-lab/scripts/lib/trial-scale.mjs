import { esc } from './report-order.mjs';
import { ms } from './report-fmt.mjs';
import { stepOf } from './trial-view.mjs';
import { legacy } from './trial-numbers.mjs';

const drawn = (r) => r.measure && !r.measure.reason;
const revMs = (r) => legacy(r.measure).revMs;

// v: {bs (baseline side of the target, or null), best, sel}. The ms axis: baseline and its noise zone (median ± spread), one marker per measured
// revision (hollow when responses differ, ★ best), the running revision. No ceiling mark (CPU is shown apart).
export function axis(t, v) {
  const top = Math.max(v.bs ? v.bs.medianMs + v.bs.spreadMs : 0, ...t.revs.filter(drawn).map(revMs)) * 1.1 || 1;
  const x = (n) => ((Math.max(0, n) / top) * 100).toFixed(1);
  const lo = Math.max(0, (v.bs?.medianMs ?? 0) - (v.bs?.spreadMs ?? 0));
  const base = v.bs ? `<div class="band" style="left:${x(lo)}%;width:${(((v.bs.medianMs + v.bs.spreadMs - lo) / top) * 100).toFixed(1)}%"></div>`
    + `<div class="base" style="left:${x(v.bs.medianMs)}%"><span>baseline ${ms(v.bs.medianMs)}</span></div>` : '';
  const mark = (r) => `<button class="mk${r.responses?.status === 'different' ? ' fail' : ''}${r.rev === v.sel ? ' sel' : ''}" style="left:${x(revMs(r))}%" `
    + `data-v="${r.rev}" aria-label="v${r.rev}, ${ms(revMs(r))}"><b>v${r.rev}${r.rev === v.best ? ' ★' : ''} ${ms(revMs(r))}</b><i></i></button>`;
  const now = t.revs.find((r) => r.status === 'running');
  const live = now ? `<span class="mk running" style="left:${v.bs ? x(v.bs.medianMs) : 50}%"><b>v${now.rev} running…</b><i></i></span>` : '';
  return `<div class="track"></div>${base}<span class="tick" style="left:0">0 ms</span>${t.revs.filter(drawn).map(mark).join('')}${live}`;
}

function change(measure) {
  const m = legacy(measure);
  if (!m) return '<td class="n mut">–</td><td class="n mut">–</td>';
  if (m.invalid) return `<td class="n mut">–</td><td class="n mut">not compared</td>`;
  const cls = m.noise ? 'mut' : m.changePct < 0 ? 'good' : 'badt';
  return `<td class="n">${ms(m.revMs)}</td><td class="n ${cls}">${m.noise ? 'noise' : `${m.changePct > 0 ? '+' : '−'}${Math.abs(m.changePct).toFixed(0)}%`}</td>`;
}

const RESP = { same: ['good', 'same'], different: ['badt', 'differ'], unchecked: ['mut', 'not compared'] };

function status(r) {
  if (r.status !== 'running') return esc(r.status);
  const s = stepOf(r);
  return `running: step ${s.i + 1} of 5, ${esc(s.name)}`;
}

// One row per revision; clicking selects it.
export function rows(t, v) {
  const row = (r) => {
    const [cls, text] = RESP[r.responses?.status] ?? ['mut', '–'];
    return `<tr tabindex="0" data-v="${r.rev}"${r.rev === v.sel ? ' class="sel"' : ''}><td><span class="v">v${r.rev}</span>${r.rev === v.best ? ' <span class="star" title="best">★</span>' : ''}</td>`
      + `<td class="mut">${esc(r.from)}</td>${change(r.measure)}<td class="${cls}">${text}</td><td>${status(r)}</td></tr>`;
  };
  return t.revs.map(row).join('') || '<tr><td colspan="6" class="mut">No revisions yet.</td></tr>';
}
