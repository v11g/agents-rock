import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { docker } from './docker.mjs';

const FILTER = ['--filter', 'label=performance-lab.project', '--filter', 'label=performance-lab.run'];
const HOUR = 3600e3;
// Removal order: containers first, so their networks and volumes are free when their turn comes.
const KINDS = [
  { ls: ['ps', '-a', '-q', '--no-trunc'], inspect: ['container', 'inspect'], rm: ['rm', '-f'], labels: (o) => o.Config?.Labels },
  { ls: ['network', 'ls', '-q', '--no-trunc'], inspect: ['network', 'inspect'], rm: ['network', 'rm'], labels: (o) => o.Labels },
  { ls: ['volume', 'ls', '-q'], inspect: ['volume', 'inspect'], rm: ['volume', 'rm'], labels: (o) => o.Labels },
  { ls: ['image', 'ls', '-q', '--no-trunc'], inspect: ['image', 'inspect'], rm: ['image', 'rm'], labels: (o) => o.Config?.Labels },
];
const keyOf = (o) => [o.labels['performance-lab.project'], o.labels['performance-lab.run']];

async function found(kind) {
  const ids = [...new Set((await docker([...kind.ls, ...FILTER])).out.split('\n').filter(Boolean))];
  if (!ids.length) return [];
  // Inspect exits 1 when an object vanished meanwhile, but still prints the others.
  const r = await docker([...kind.inspect, ...ids]);
  const objects = JSON.parse(r.out.trim() || '[]').map((o) => ({ kind, id: o.Id ?? o.Name, labels: kind.labels(o) ?? {},
    created: Date.parse(o.Created ?? o.CreatedAt) }));
  return objects.filter((o) => keyOf(o).every(Boolean));
}

// run.json from the labelled dir, only when it is that run's own record.
function runRecord(group) {
  const [project, run] = keyOf(group[0]);
  const dir = group.map((o) => o.labels['performance-lab.dir']).find(Boolean);
  const file = dir && join(dir, 'run.json');
  if (!file || !existsSync(file)) return null;
  try {
    const rec = JSON.parse(readFileSync(file, 'utf8'));
    return rec.id === run && rec.projectHash === project ? rec : null;
  } catch {
    return null;
  }
}

function stale(group, now) {
  const rec = runRecord(group);
  if (rec) return Boolean(rec.endedAt) || now - Date.parse(rec.startedAt) > 6 * HOUR;
  return now - Math.max(...group.map((o) => o.created)) > HOUR;
}

// Removes the objects of finished, abandoned (> 6 h) or orphaned (run folder gone, > 1 h) runs,
// by inspected ID only; the labelled folder is never executed from. Returns the removed IDs.
export async function sweep(now = Date.now()) {
  const groups = new Map();
  for (const o of (await Promise.all(KINDS.map(found))).flat()) {
    const key = keyOf(o).join('\0');
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const doomed = [...groups.values()].filter((g) => stale(g, now)).flat();
  for (const kind of KINDS) {
    const ids = doomed.filter((o) => o.kind === kind).map((o) => o.id);
    if (ids.length) await docker([...kind.rm, ...ids]);
  }
  return doomed.map((o) => o.id);
}
