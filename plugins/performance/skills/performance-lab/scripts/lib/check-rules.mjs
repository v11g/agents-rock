import { resolveRef } from './refs.mjs';

const KINDS = ['code', 'query', 'index', 'config', 'cache', 'schema'];
const RISKS = ['low', 'medium', 'high'];
const SWAP = /\b(?:rewrite|re-write|port|migrate|move|switch|replace)\b[^.]{0,40}\b(?:to|in|into|with|using)\b[^.]{0,20}\b(rust|go|golang|c\+\+|java|kotlin|python|node|deno|bun|fastify|express|nestjs|django|flask|fastapi|rails|spring)\b/gi;
const finite = Number.isFinite;

function expected(pct, max, say) {
  const [lo, hi] = Array.isArray(pct) ? pct : [];
  if (!(finite(lo) && finite(hi) && lo >= 0 && lo <= hi)) return say('expectedPct must be [lo, hi] with 0 <= lo <= hi');
  if (hi > max + 1e-9) say(`expectedPct ${hi} is above the ceiling ${max.toFixed(1)}`);
}

function ceilingFn(c) {
  const { p, findings, ok, say } = c;
  const r = resolveRef(p.ceiling.ref, findings);
  if (r.error) return say(`ceiling ${r.error}`);
  if (r.kind !== 'fn') return say('ceiling must be a function ref');
  if (findings[r.scale].timeKind !== 'cpu') return say('a Python (sampled) function cannot be a ceiling: set ceiling null');
  if (!ok.some((e) => e.ref === r.ref)) return say('ceiling ref must also be in evidence');
  if (!p.where?.some((w) => w.file === r.item.file)) return say('ceiling function file is not in where');
  return r;
}

// c: {p, findings, ok (resolved evidence), say}.
export function ceiling(c) {
  if (!c.p.ceiling) return c.p.expectedPct == null ? undefined : c.say('ceiling is null, so expectedPct must be absent');
  const fn = ceilingFn(c);
  if (fn) expected(c.p.expectedPct, fn.item.share * 100, c.say);
}

export function effort(p, say) {
  const e = p.effort ?? {};
  if (!Number.isInteger(e.lines) || e.lines < 1) say('effort.lines must be a positive integer');
  if (!RISKS.includes(e.risk)) say(`effort.risk must be one of ${RISKS.join(', ')}`);
}

// words: lower-case names of the project's own runtime and framework.
export function stack(p, words, say) {
  if (!KINDS.includes(p.change?.kind)) say(`change.kind must be one of ${KINDS.join(', ')}`);
  const text = [p.title, p.effort?.note, ...(p.evidence ?? []).map((e) => e.note)].filter(Boolean).join('. ');
  for (const m of text.matchAll(SWAP)) if (!words.has(m[1].toLowerCase())) say(`changes the stack: "${m[0]}"`);
}
