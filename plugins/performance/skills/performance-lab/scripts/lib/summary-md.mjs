const line = (s) => String(s ?? '').replace(/\s+/g, ' ');

function item(i) {
  const gain = i.ceiling ? `ceiling −${i.ceiling.pct.toFixed(0)}% of CPU, expected −${i.expectedPct[0]} to −${i.expectedPct[1]}%` : 'no CPU ceiling';
  const where = i.where.map((w) => `${w.file}${w.line ? `:${w.line}` : ''}`).join(', ');
  return `${i.rank}. **${line(i.title)}** (${i.id}, ${i.confidence.words}): ${gain}; ~${i.try.effort.lines} lines, ${i.try.effort.risk} risk; ${where}. Check: ${line(i.try.check)}`;
}

const section = (title, items) => (items.length ? ['', `## ${title}`, '', ...items] : []);

const change = (r) => (r.failing ? `- ${r.endpoint}: p95 ${Math.round(r.p95Before)} ms before, failing now`
  : `- ${r.endpoint}: p95 ${Math.round(r.p95Before)} ms to ${Math.round(r.p95After)} ms (${r.changePct.toFixed(1)}%${r.noise ? ', noise' : ''})`);

// m: the report model.
export function renderSummary(m) {
  const first = m.issues.find((i) => i.id === m.doFirst);
  const out = [`# ${line(m.run.project)} performance summary`, '', line(m.answer), '',
    `**Do first:** ${first ? `${first.id} ${line(first.title)}` : 'nothing has measured evidence'}`,
    ...section('Proposals', m.issues.map(item)),
    ...section('Read with care', m.notes.map((n) => `- ${line(n)}`)),
    ...section('Not measured', m.notMeasured.map((n) => `- ${line(n)}`)),
    ...(m.compare ? section(`Compared with ${m.compare.from}`, m.compare.rows.map(change)) : [])];
  return out.join('\n') + '\n';
}
