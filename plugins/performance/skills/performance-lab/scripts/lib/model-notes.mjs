// What limits how far the report can be trusted: run limits, and what could not be measured.
import { failedEndpoints } from './report-order.mjs';

export function notes({ run, findings, scenario }) {
  const out = [];
  if (scenario.workload?.clients) out.push('The request mix is guessed from the routes, not from real logs');
  if (run.emulated) out.push(`Emulated: numbers are much slower than native (${run.emulated} image)`);
  if (run.isolation === 'weakened') out.push(`Sandbox isolation weakened: it could reach this machine${run.hostReach ? ` (${run.hostReach.join(', ')})` : ''}`);
  if (run.allowBuildNetwork) out.push("Your Dockerfile's build steps had network access; staged files passed the credential audit");
  if (Object.values(findings).some((f) => f.unmapped)) out.push('Some rows point at built files (no source maps)');
  return out;
}

// The agent's own items first, then what the lab found it could not measure.
// scales: {<scale>: scales/<scale>.json}.
export function notMeasured({ run, findings, data, scales }) {
  const out = [...(data.notMeasured ?? []).map(String)];
  for (const [s, r] of Object.entries(scales)) if (r.skipped) out.push(`${s}×: skipped, ${r.skipped}`);
  for (const { endpoint, scale } of failedEndpoints(findings)) out.push(`${endpoint} at ${scale}× failed in the sandbox (cause unknown; outside calls are blocked)`);
  for (const [s, f] of Object.entries(findings)) if (f.profileMissing) out.push(`Profile at ${s}× is missing: ${f.profileMissing}`);
  if (run.build?.dockerfile === 'generic') out.push("Generic Dockerfile was used, not the project's: its OS packages and build steps were not part of the run");
  if (run.build?.fallback) out.push(`Your Dockerfile did not build: ${run.build.fallback}`);
  return out;
}
