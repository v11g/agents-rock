import { failed, resolveRef } from './refs.mjs';

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
export const LABEL = { measured: '◐ MEASURED', 'measured-one-source': '◐ MEASURED, ONE SOURCE', guess: '? GUESS' };
const TIE = { measured: 0, 'measured-one-source': 1 };

// The CPU ceiling of a proposal in percent, or null (database change, Python profile).
export function ceilingPct(p, findings) {
  const r = p.ceiling ? resolveRef(p.ceiling.ref, findings) : {};
  return r.item ? r.item.share * 100 : null;
}

// Endpoints that failed per scale: [{endpoint, scale}].
export function failedEndpoints(findings) {
  return Object.entries(findings).flatMap(([scale, f]) => Object.entries(f.endpoints ?? {})
    .filter(([, e]) => failed(e)).map(([endpoint]) => ({ endpoint, scale })));
}

function key(p, c) {
  const refs = (p.evidence ?? []).filter((e) => !resolveRef(e.ref, c.findings).error).length;
  const gain = (p.expectedPct?.[1] ?? 0) / Math.max(p.effort?.lines ?? 0, 1);
  return { p, cpu: ceilingPct(p, c.findings) !== null, gain, refs, lines: p.effort?.lines ?? 0, tie: TIE[c.labels?.[p.id]] ?? 2 };
}

// CPU-ceiling proposals first by expected gain per line; then database-only ones by resolving refs, then fewer lines. Ties: two sources first.
export function ordered(c) {
  const by = (a, b) => (b.cpu - a.cpu) || (a.cpu ? b.gain - a.gain : (b.refs - a.refs) || (a.lines - b.lines)) || (a.tie - b.tie);
  return (c.data.proposals ?? []).map((p) => key(p, c)).sort(by).map((k) => k.p);
}
