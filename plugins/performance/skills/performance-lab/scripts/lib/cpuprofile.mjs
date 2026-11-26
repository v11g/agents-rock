import { fileURLToPath } from 'node:url';
import { classify } from './frames.mjs';
import { mapFrame } from './sourcemap.mjs';

const toPath = (u) => (u.startsWith('file:') ? fileURLToPath(u) : u);

// Mapped first, then classified, so scope and project lists see source paths.
function frameOf(callFrame, maps, ctx) {
  const { url, lineNumber, columnNumber, functionName } = callFrame;
  const m = mapFrame({ file: url, line: lineNumber + 1, column: columnNumber }, maps[url]);
  const c = classify(toPath(m.file), ctx);
  if (!c.keep) return null;
  const name = functionName || '(anonymous)';
  return { key: `${c.file}:${m.line}:${name}`, file: c.file, line: m.line, name, built: c.built };
}

function tree(profile, maps, ctx) {
  const byId = new Map(profile.nodes.map((n) => [n.id, { node: n, frame: frameOf(n.callFrame, maps, ctx) }]));
  for (const n of profile.nodes) for (const c of n.children ?? []) byId.get(c).parent = n.id;
  return byId;
}

function stackOf(leaf, byId) {
  const stack = [];
  for (let e = leaf; e; e = byId.get(e.parent)) stack.push(e);
  return stack;
}

// One sample: self to the innermost frame if kept, total once per function on the stack.
function addSample(rows, stack, seconds) {
  const seen = new Set();
  for (const e of stack) {
    if (!e.frame || seen.has(e.frame.key)) continue;
    seen.add(e.frame.key);
    if (!rows.has(e.frame.key)) rows.set(e.frame.key, { ...e.frame, self: 0, total: 0 });
    const row = rows.get(e.frame.key);
    row.total += seconds;
    if (e === stack[0]) row.self += seconds;
  }
}

// profiles: V8 .cpuprofile objects; opts: {ctx (frameContext), maps?: {[generatedUrl]: {mapUrl, map}}}.
// cpuSeconds (the share denominator) sums every sample except (idle), which is not CPU time.
export function aggregate(profiles, opts) {
  const rows = new Map();
  let cpuSeconds = 0;
  for (const p of profiles) {
    const byId = tree(p, opts.maps ?? {}, opts.ctx);
    p.samples.forEach((id, i) => {
      const leaf = byId.get(id);
      if (leaf.node.callFrame.functionName === '(idle)') return;
      const seconds = Math.max(0, p.timeDeltas[i]) / 1e6;
      cpuSeconds += seconds;
      addSample(rows, stackOf(leaf, byId), seconds);
    });
  }
  const list = [...rows.values()].map(({ key, ...row }) => row);
  return { cpuSeconds, unmapped: list.some((r) => r.built), rows: list };
}
