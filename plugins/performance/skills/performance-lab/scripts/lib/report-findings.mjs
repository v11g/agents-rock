import { esc, failedEndpoints } from './report-order.mjs';
import { OK, bar, lbl, ms } from './report-fmt.mjs';

const lowest = (c) => Math.min(...Object.keys(c.findings).map(Number));

function endpointRow(name, e, max) {
  const slow = e.p95 === max ? ' warn' : '';
  return `<tr><td><code>${esc(name)}</code></td><td class="n">${e.rps.toFixed(0)}</td><td class="n">${(e.failRate * 100).toFixed(0)}%</td>`
    + `<td class="n">${ms(e.p50)}</td><td class="n${slow}">${ms(e.p95)}</td><td class="n">${ms(e.p99)}</td><td>${bar(((e.p95 ?? 0) / max) * 100, slow && 'self')}</td></tr>`;
}

function endpoints(f, scale) {
  const rows = Object.entries(f.endpoints ?? {}).filter(([, e]) => OK(e));
  if (!rows.length) return `${lbl(`Endpoints · latency at ${scale}×`)}<p class="hint">No endpoint was measured at this scale.</p>`;
  const max = Math.max(...rows.map(([, e]) => e.p95 ?? 0), 1);
  return `${lbl(`Endpoints · latency at ${scale}×`)}<table><tr><th>Endpoint</th><th class="n">req/s</th><th class="n">errors</th><th class="n">p50</th>`
    + `<th class="n">p95</th><th class="n">p99</th><th style="width:28%">p95</th></tr>${rows.map(([n, e]) => endpointRow(n, e, max)).join('')}</table>`
    + '<p class="hint">p95 = 95% of requests were faster than this. Red: the slowest endpoint.</p>';
}

function fnRow(r) {
  const built = r.built ? ' · built file' : '';
  return `<tr><td><code>${esc(r.name)}</code><br><span class="hint">${esc(r.file)}:${esc(r.line)}${built}</span></td>`
    + `<td class="n">${(r.share * 100).toFixed(1)}%</td><td>${bar(r.share * 100)}</td></tr>`;
}

function functions(f) {
  const sampled = f.timeKind === 'cpu-sampled';
  const title = `Functions · share of CPU time${sampled ? ' (sampled, ~10 ms)' : ''}`;
  if (f.profileMissing) return `${lbl(title)}<p class="hint">No profile at this scale (see Not measured).</p>`;
  if (!f.functions.length) return `${lbl(title)}<p class="hint">No project function passes 2% of the measured CPU time.</p>`;
  return `${lbl(title)}<table><tr><th>Function</th><th class="n">% of CPU</th><th style="width:40%"></th></tr>${f.functions.map(fnRow).join('')}</table>`
    + `<p class="hint">% includes the functions it calls. ${Number(f.hidden)} functions under 2% (or past the top 20) hidden.</p>`;
}

function ladder(c) {
  const scales = Object.keys(c.findings).map(Number).sort((a, b) => a - b);
  const names = [...new Set(scales.flatMap((s) => Object.entries(c.findings[s].endpoints ?? {}).filter(([, e]) => OK(e)).map(([n]) => n)))];
  if (scales.length < 2) return '';
  const cell = (n, s) => { const e = c.findings[s].endpoints?.[n]; return `<td class="n">${e && OK(e) ? ms(e.p95) : '–'}</td>`; };
  const rows = names.map((n) => `<tr><td><code>${esc(n)}</code></td>${scales.map((s) => cell(n, s)).join('')}</tr>`);
  return `${lbl('Data ladder · p95 per scale')}<table><tr><th>Endpoint</th>${scales.map((s) => `<th class="n">${s}×</th>`).join('')}</tr>${rows.join('')}</table>`;
}

export function findings(c) {
  if (!Object.keys(c.findings).length) return '<p class="hint">No findings: nothing was profiled.</p>';
  const s = lowest(c);
  return `${endpoints(c.findings[s], s)}<div class="two"><div>${functions(c.findings[s])}</div></div>${ladder(c)}`;
}

// The Not measured list: the agent's own items, then what the lab found it could not measure.
export function notMeasured(c) {
  const b = c.run.build ?? {};
  const items = [...(c.data.notMeasured ?? []).map(esc)];
  for (const { endpoint, scale } of failedEndpoints(c.findings)) items.push(`<b>${esc(endpoint)}</b> at ${scale}× failed in the sandbox (cause unknown; outside calls are blocked)`);
  for (const [s, f] of Object.entries(c.findings)) if (f.profileMissing) items.push(`<b>Profile at ${s}×</b> is missing: ${esc(f.profileMissing)}`);
  if (b.dockerfile === 'generic') items.push('<b>Generic Dockerfile</b> was used, not the project\'s: its OS packages and build steps were not part of the run');
  if (b.fallback) items.push(`<b>Your Dockerfile</b> did not build: ${esc(b.fallback)}`);
  return `<ul class="plain">${items.map((i) => `<li>${i}</li>`).join('')}</ul>`;
}
