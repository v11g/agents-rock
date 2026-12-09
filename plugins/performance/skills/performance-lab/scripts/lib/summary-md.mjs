import { basename } from 'node:path';
import { LABEL, ceilingPct, failedEndpoints, ordered } from './report-order.mjs';

const line = (s) => String(s ?? '').replace(/\s+/g, ' ');

function item(p, c, n) {
  const pct = ceilingPct(p, c.findings);
  const gain = pct === null ? 'no CPU ceiling' : `ceiling −${pct.toFixed(0)}% of CPU, expected −${p.expectedPct[0]} to −${p.expectedPct[1]}%`;
  const where = (p.where ?? []).map((w) => `${w.file}${w.line ? `:${w.line}` : ''}`).join(', ');
  const tag = [p.id, LABEL[c.labels?.[p.id]]].filter(Boolean).join(', ');
  return `${n}. **${line(p.title)}** (${tag}): ${gain}; ~${p.effort.lines} lines, ${p.effort.risk} risk; ${where}. Check: ${line(p.check)}`;
}

// The agent's own items, then what the lab could not measure (as report-findings notMeasured lists them).
function notMeasured(c) {
  const items = [...(c.data.notMeasured ?? [])];
  for (const { endpoint, scale } of failedEndpoints(c.findings)) items.push(`${endpoint} at ${scale}× failed in the sandbox (cause unknown; outside calls are blocked)`);
  for (const [s, f] of Object.entries(c.findings)) if (f.profileMissing) items.push(`Profile at ${s}× is missing: ${f.profileMissing}`);
  return items.map((n) => `- ${line(n)}`);
}

// c: the same object renderReport takes.
export function renderSummary(c) {
  const v = c.data.verdict ?? {};
  const first = (c.data.proposals ?? []).find((p) => p.id === v.doFirst);
  const out = [`# ${line(basename(c.run.project))} performance summary`, '', line(v.text), '',
    `**Do first:** ${first ? `${first.id} ${line(first.title)}` : 'nothing has measured evidence'}`, '', '## Proposals', '',
    ...ordered(c).map((p, i) => item(p, c, i + 1))];
  const gaps = notMeasured(c);
  if (gaps.length) out.push('', '## Not measured', '', ...gaps);
  if (c.compare) out.push('', `## Compared with ${c.compare.from}`, '', ...c.compare.rows.map((r) => `- ${r.endpoint}: p95 ${Math.round(r.p95Before)} ms to ${Math.round(r.p95After)} ms (${r.changePct.toFixed(1)}%${r.noise ? ', noise' : ''})`));
  return out.join('\n') + '\n';
}
