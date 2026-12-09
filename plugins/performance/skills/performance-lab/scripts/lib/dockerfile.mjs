import { readFileSync } from 'node:fs';

// The pinned frontend lives in the generic Dockerfile asset's first line.
export const PINNED_SYNTAX = readFileSync(new URL('../../assets/docker/node.Dockerfile', import.meta.url), 'utf8').split('\n')[0];
const ALLOWED_SYNTAX = ['docker/dockerfile:1', 'docker.io/docker/dockerfile:1'];
const DIRECTIVE = /^#\s*(\w+)\s*=\s*(.*?)\s*$/;
const REMOTE = /^(https?:\/\/|git@|git:\/\/|ssh:\/\/)/i;

const refuse = (why) => {
  throw new Error(`your Dockerfile cannot be built safely: ${why}; fix it, or drop sandbox.dockerfile to use the generic one`);
};

// Instructions as [{op, args, start}] with continuation lines joined (default \\ escape only).
function instructions(text) {
  const out = [];
  let cur = null;
  text.split('\n').forEach((line, i) => {
    if (/^\s*(#|$)/.test(line)) return;
    const part = line.replace(/\\\s*$/, '');
    cur = cur ? { ...cur, text: `${cur.text} ${part}` } : { text: part, start: i };
    if (part !== line) return;
    const [op, ...args] = cur.text.trim().split(/\s+/);
    out.push({ op: op.toUpperCase(), args, start: cur.start });
    cur = null;
  });
  return out;
}

function checkDirectives(text) {
  for (const line of text.split('\n')) {
    const m = DIRECTIVE.exec(line);
    if (!m) return;
    const key = m[1].toLowerCase();
    if (key === 'syntax' && !ALLOWED_SYNTAX.includes(m[2])) refuse(`custom syntax frontend ${m[2]}`);
    if (key === 'escape' && m[2] !== '\\') refuse('a custom escape directive');
  }
}

const expand = (s, vars) => s.replace(/\$\{(\w+)(?::-([^}]*))?\}|\$(\w+)/g, (m, ...g) => vars[g[0] ?? g[2]] ?? g[1] ?? m);

function checkStep(step) {
  const flags = step.args.filter((a) => a.startsWith('--'));
  if (step.op === 'RUN' && flags.some((f) => /^--network=/.test(f) && f !== '--network=none')) refuse('RUN with network access');
  if (step.op === 'RUN' && flags.includes('--security=insecure')) refuse('RUN --security=insecure');
  if (step.op !== 'ADD') return;
  const rest = step.args.filter((a) => !a.startsWith('--')).join(' ');
  const parts = rest.startsWith('[') ? JSON.parse(rest) : rest.split(' ');
  if (parts.slice(0, -1).some((s) => REMOTE.test(s) || s.includes('$'))) refuse(`ADD from a remote or variable source: ${rest}`);
}

function fromOf(step, vars, stages) {
  const [raw, as, name] = step.args.filter((a) => !a.startsWith('--'));
  const image = expand(raw, vars);
  if (image.includes('$')) refuse(`unresolved FROM variable in ${raw}`);
  const external = image.toLowerCase() !== 'scratch' && !stages.includes(image.toLowerCase());
  if (as?.toUpperCase() === 'AS') stages.push(name.toLowerCase());
  return { raw, image, external };
}

// Pure scan: throws on anything unusable; returns every FROM as {raw, image, external}.
export function scanDockerfile(text, buildArgs = {}) {
  if ('BUILDKIT_SYNTAX' in buildArgs) refuse('a BUILDKIT_SYNTAX build arg');
  checkDirectives(text);
  const steps = instructions(text);
  const first = steps.findIndex((s) => s.op === 'FROM');
  const globals = steps.slice(0, first).filter((s) => s.op === 'ARG').flatMap((s) => s.args).map((a) => a.split('='));
  const vars = { ...Object.fromEntries(globals.map(([k, ...v]) => [k, v.join('=').replace(/^["']|["']$/g, '')])), ...buildArgs };
  const stages = [];
  return steps.flatMap((s) => (s.op === 'FROM' ? [fromOf(s, vars, stages)] : (checkStep(s), [])));
}

// pins: raw FROM operand -> image@digest. Replaces any syntax directive with the pinned one.
export function pinDockerfile(text, pins) {
  const body = text.split('\n').filter((l) => !/^#\s*syntax\s*=/i.test(l));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pinned = body.map((l) => {
    if (!/^\s*FROM\s/i.test(l)) return l;
    const hit = [...pins].find(([raw]) => new RegExp(`\\s${esc(raw)}(\\s|$)`).test(l));
    return hit ? l.replace(new RegExp(`(\\s)${esc(hit[0])}(?=\\s|$)`), (m, sp) => sp + hit[1]) : l;
  });
  return [PINNED_SYNTAX, ...pinned].join('\n');
}
