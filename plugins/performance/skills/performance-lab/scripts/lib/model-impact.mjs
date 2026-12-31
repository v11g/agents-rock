// Pure: "Why this matters" for one proposal, decided by script rules over its refs.
import { resolveRef } from './refs.mjs';
import { fact } from './model-facts.mjs';

// In priority order: the first one any ref fired sets the label.
const RULES = [
  ['slow', 'big', 'A route\'s slowest 1 in 20 requests takes at least 1 second at the largest data size.'],
  ['steep', 'big', 'A route slows down faster than the data grows.'],
  ['repeat', 'medium', 'One query runs 3 or more times per request.'],
  ['limit', 'medium', 'A memory or disk limit was passed.'],
];
const SMALL = 'None of the big or medium rules fired on what was measured for this fix.';
const UNMEASURED = 'Not enough was measured to rate it higher.';
const UNKNOWN = 'not known from the measurements';

// One entry per evidence item; fact is null when the ref does not resolve.
export const facts = (p, ctx) => (p.evidence ?? []).map(({ ref, note }) => {
  const r = resolveRef(ref, ctx);
  return { ref, note: note ?? '', fact: r.error ? null : fact(r, ctx) };
});

// Growth needs two data sizes, and a route a reading at both ends.
const unjudged = (known, { timing = {} }) => !known.length || Object.keys(timing).length < 2 || known.some((f) => f.unjudged);

// list: facts(p, ctx), when the caller already has it.
export function impact(p, ctx, list = facts(p, ctx)) {
  const known = list.map((e) => e.fact).filter(Boolean);
  const [id, label = 'small', rule] = RULES.find(([r]) => known.some((f) => f.fired === r)) ?? [];
  const cause = (id && known.find((f) => f.fired === id)) || known[0];
  return { who: known[0]?.who ?? UNKNOWN, what: cause?.what ?? 'What happens could not be measured.',
    math: [...new Set(known.flatMap((f) => f.math))], label, rule: rule ?? (unjudged(known, ctx) ? UNMEASURED : SMALL) };
}
