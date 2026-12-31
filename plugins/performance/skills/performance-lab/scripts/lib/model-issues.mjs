// Pure: each proposal of the checked run as a report issue, ranked by measured impact.
import { facts, impact } from './model-impact.mjs';
import { ceilingPct, ordered } from './report-order.mjs';

const AREA = { leak: 'leaks' };
const areaOf = (dimension) => AREA[dimension] ?? dimension ?? null;
const RANK = { big: 0, medium: 1, small: 2 };
const WORDS = {
  measured: 'Confirmed by 2 kinds of measurement',
  'measured-one-source': 'Seen by 1 kind of measurement',
  guess: 'A guess, not measured',
};

function proofs(list) {
  const figures = list.map((e) => e.fact?.figure).filter(Boolean);
  return [...new Map(figures.map((f) => [`${f.label} ${f.value}`, f])).values()];
}

function issue(p, ctx) {
  const list = facts(p, ctx);
  const sure = ctx.labels?.[p.id] ?? 'guess';
  const pct = ceilingPct(p, ctx.findings);
  return { id: p.id, title: p.title, dimension: p.dimension, area: areaOf(p.dimension),
    impact: impact(p, ctx, list), confidence: { label: sure, words: WORDS[sure] }, where: p.where ?? [],
    try: { kind: p.change?.kind, check: p.check, effort: p.effort }, ceiling: pct === null ? null : { pct },
    expectedPct: p.expectedPct ?? null,
    refs: list.map((e) => ({ ref: e.ref, note: e.note, figure: e.fact?.figure?.value ?? null })),
    proof: proofs(list) };
}

// ctx: {findings, timing, scenario, data, labels} of checked(). Returns Issue[]; the sort is stable over ordered().
export function issues(ctx) {
  return ordered(ctx).map((p) => issue(p, ctx))
    .sort((a, b) => RANK[a.impact.label] - RANK[b.impact.label])
    .map(({ id, ...rest }, i) => ({ id, rank: i + 1, ...rest }));
}

export const ruledOut = (data) => (data.ruledOut ?? []).map((r) => ({ area: areaOf(r.dimension), title: r.title, why: r.why,
  evidence: (r.evidence ?? []).map(({ ref, note }) => ({ ref, note: note ?? '' })) }));

export const suspected = (data) => (data.suspected ?? []).map((s) => ({ area: areaOf(s.dimension), title: s.title, why: s.why, how: s.how }));
