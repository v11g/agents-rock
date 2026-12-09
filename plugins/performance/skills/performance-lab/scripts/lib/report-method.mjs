import { esc } from './report-order.mjs';

const kv = (title, body) => `<div><b>${esc(title)}</b><span>${body}</span></div>`;

function mix(w) {
  const total = w.requests.reduce((n, q) => n + q.weight, 0);
  return w.requests.map((q) => `${esc(q.name)} ${Math.round((q.weight / total) * 100)}%`).join(' · ');
}

function dockerfile(c) {
  const b = c.run.build ?? {};
  if (b.dockerfile === 'generic') return 'generic Dockerfile (yours was not used)';
  const args = b.buildArgsApplied ? `<br>build args applied: ${esc(Object.keys(c.scenario.sandbox.buildArgs ?? {}).join(', '))}` : '';
  return `your Dockerfile <code>${esc(b.dockerfile)}</code>${args}`;
}

function network(run) {
  if (run.allowBuildNetwork) return "your Dockerfile's build steps had network access; staged files passed the credential audit";
  return 'build steps ran without network; the runtime network is closed too';
}

function scaleLine(c, s) {
  const r = c.scales[s];
  if (r?.skipped) {
    const cmd = `lab.mjs init "${c.run.project}" --from ${c.run.id}`;
    return `${s}×: skipped, ${esc(r.skipped)}. To run it later: <code>${esc(cmd)}</code>, seed that size, then <code>lab.mjs profile &lt;runDir&gt; --scale ${s}</code>`;
  }
  return r ? `${s}×: ${r.items} items (seeded in ${r.seedSeconds} s)` : `${s}×: not recorded`;
}

function load(c) {
  const w = c.scenario.workload;
  if (!w?.clients) return kv('Workload', 'the script ran to completion; no load test');
  return kv(`${w.clients} clients · ${w.seconds} s per scale`, `${mix(w)}<br>mix guessed from routes, <i>not from real logs</i>`);
}

export function method(c) {
  const sb = c.scenario.sandbox ?? {};
  const scales = (c.scenario.scales ?? []).map((s) => scaleLine(c, s)).join('<br>');
  return `<div class="kv">${[kv(`${sb.runtime} ${sb.kind}`, dockerfile(c)), kv('Scope', esc(c.scenario.scope ?? 'whole project')),
    kv('Items per scale', scales), load(c), kv('Build network', esc(network(c.run))),
    kv('Absolute numbers', 'hold on this machine only; use them to compare before and after, not to size production')].join('')}</div>`;
}

// Lines under the header title: what changes how far the numbers can be trusted.
export function notes(c) {
  const out = [];
  if (c.run.emulated) out.push(`emulated: numbers are much slower than native (${c.run.emulated} image)`);
  if (Object.values(c.findings).some((f) => f.unmapped)) out.push('rows point at built files (no source maps)');
  if (c.run.isolation === 'weakened') out.push(`isolation weakened: the sandbox could reach this machine${c.run.hostReach ? ` (${c.run.hostReach.join(', ')})` : ''}`);
  return out.map((n) => `<p class="note">${esc(n)}</p>`).join('');
}
