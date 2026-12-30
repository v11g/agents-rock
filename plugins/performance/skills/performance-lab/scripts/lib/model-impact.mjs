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
const SMALL = 'No route it points to takes 1 second or grows faster than the data, no query repeats 3 times and no memory or disk limit is passed.';
const UNKNOWN = 'not known from the measurements';

// One entry per evidence item; fact is null when the ref does not resolve.
export const facts = (p, ctx) => (p.evidence ?? []).map(({ ref, note }) => {
  const r = resolveRef(ref, ctx);
  return { ref, note: note ?? '', fact: r.error ? null : fact(r, ctx) };
});

// list: facts(p, ctx), when the caller already has it.
export function impact(p, ctx, list = facts(p, ctx)) {
  const known = list.map((e) => e.fact).filter(Boolean);
  const [, label = 'small', rule = SMALL] = RULES.find(([id]) => known.some((f) => f.fired === id)) ?? [];
  return { who: known[0]?.who ?? UNKNOWN, what: known[0]?.what ?? 'What happens could not be measured.',
    math: [...new Set(known.flatMap((f) => f.math))], label, rule };
}
